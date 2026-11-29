/**
 * The loop an effect under test can play through (websim's ws_loop_input, in the lead track's place): zoon's own
 * two-bar groove at the lab tempo (kick, snare, hats, a bass line and chord stabs over Am F C G) or a sound file.
 * Pure and deterministic: every sound is a function of the sample position, so two loops started together play the
 * same bits, and at 120 BPM (22,050 samples a beat) the groove repeats exactly every two bars. No DOM, no audio API.
 */

const RATE = 44100;
const BEATS = 8;
/** Q31 full scale. */
const FULL = 2147483647;
/** The groove's level: about −7 dBFS peak, −25 dBFS RMS, an external input's level with room for the effects. */
const GROOVE_GAIN = 0.3;

/** The chords, two beats each: roots and triads as MIDI notes. */
const CHORDS: readonly (readonly number[])[] = [
  [57, 60, 64], // Am
  [53, 57, 60], // F
  [48, 52, 55], // C
  [55, 59, 62], // G
];
/** The bass, eighth notes: an offset from the chord's root an octave or two down. */
const BASS: readonly number[] = [0, 0, 12, 0, 0, 7, 12, 7];

const hz = (note: number) => 440 * 2 ** ((note - 69) / 12);

/** A deterministic noise sample from a position (an integer hash, -1..1). */
function noise(n: number): number {
  let x = (n * 0x9e3779b1) | 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return x / 2147483648;
}

/** The loop's gain trim, in dB: down to the level a mix sits at inside the OP-Z, or up to push an effect harder. */
export const LOOP_GAIN_MIN = -24;
export const LOOP_GAIN_MAX = 6;

/** A gain in dB as a factor. */
export const dbGain = (db: number) => 10 ** (db / 20);

/** The groove's peak at 120 BPM and gain 1, in dBFS (measured over its two bars). */
export const GROOVE_PEAK_DB = -6.65;

/** The gain that puts the groove's peak at `db` dBFS (the app's player: −6, a source on the OP-Z). */
export function grooveGain(db: number): number {
  return dbGain(db - GROOVE_PEAK_DB);
}

export interface LoopSource {
  /** One block of interleaved stereo Q31 into `out` (128 values for 64 frames), times `gain` and clipped at full
   * scale. */
  fill(out: Int32Array, gain?: number): void;
  /** Back to the loop's start. */
  rewind(): void;
}

/** zoon's groove at a tempo (change it with `tempo`: it keeps its place in the bar). */
export class GrooveLoop implements LoopSource {
  #bpm: number;
  /** Beats into the loop when the tempo was last set, and samples since. */
  #beat0 = 0;
  #n = 0;

  constructor(bpm = 120) {
    this.#bpm = bpm;
  }

  set tempo(bpm: number) {
    if (bpm === this.#bpm) return;
    this.#beat0 = this.#beatAt(this.#n);
    this.#n = 0;
    this.#bpm = bpm;
  }

  rewind(): void {
    this.#beat0 = 0;
    this.#n = 0;
  }

  #beatAt(n: number): number {
    return (this.#beat0 + (n * this.#bpm) / (60 * RATE)) % BEATS;
  }

  /** One stereo frame at a beat position (0..8). */
  frame(beat: number): [number, number] {
    const spb = (60 * RATE) / this.#bpm; // samples per beat
    const b = Math.floor(beat);
    const inBeat = (beat - b) * spb; // samples since the beat
    const eighth = Math.floor(beat * 2);
    const inEighth = (beat * 2 - eighth) * (spb / 2);
    const chord = CHORDS[Math.floor(beat / 2) % CHORDS.length]!;
    const t = inBeat / RATE;

    // kick on every beat: a sine falling from 150 to 50 Hz
    const kPhase = 2 * Math.PI * (50 * t + (100 * (1 - Math.exp(-t * 30))) / 30);
    const kick = Math.sin(kPhase) * Math.exp(-t * 9) * 0.55;
    // snare on 2 and 4: a 185 Hz body and noise
    const snare =
      b % 2 === 1
        ? (Math.sin(2 * Math.PI * 185 * t) * 0.35 + noise(Math.floor(inBeat) + b * 7919) * 0.5) * Math.exp(-t * 18)
        : 0;
    // hats on the off-beats: differentiated noise
    const te = inEighth / RATE;
    const hatOn = eighth % 2 === 1;
    const k = Math.floor(inEighth) + eighth * 104729;
    const hat = hatOn ? (noise(k) - noise(k + 1)) * 0.18 * Math.exp(-te * 70) : 0;
    // bass: eighths on the chord's root, a warm square
    const bassNote = chord[0]! - 24 + BASS[eighth % BASS.length]!;
    const bPhase = 2 * Math.PI * hz(bassNote) * te;
    const bass = Math.tanh(Math.sin(bPhase) * 2.5) * 0.22 * Math.exp(-te * 6);
    // chord stabs on the "and" of every beat
    let stab = 0;
    if (hatOn) for (const note of chord) stab += Math.sin(2 * Math.PI * hz(note + 12) * te);
    stab *= 0.07 * Math.exp(-te * 10);

    const mid = kick + snare + bass;
    return [(mid + hat * 0.6 + stab * 1.2) * GROOVE_GAIN, (mid + hat * 1.2 + stab * 0.8) * GROOVE_GAIN];
  }

  fill(out: Int32Array, gain = 1): void {
    for (let i = 0; i < out.length / 2; i++) {
      const [l, r] = this.frame(this.#beatAt(this.#n));
      this.#n++;
      out[2 * i] = Math.round(Math.max(-1, Math.min(1, l * gain)) * FULL);
      out[2 * i + 1] = Math.round(Math.max(-1, Math.min(1, r * gain)) * FULL);
    }
  }
}

/** A sound file at 44.1 kHz, looped (mono files play on both sides). */
export class FileLoop implements LoopSource {
  #left: Float32Array;
  #right: Float32Array;
  #pos = 0;

  constructor(left: Float32Array, right: Float32Array = left) {
    this.#left = left;
    this.#right = right.length === left.length ? right : left;
  }

  get frames(): number {
    return this.#left.length;
  }

  rewind(): void {
    this.#pos = 0;
  }

  fill(out: Int32Array, gain = 1): void {
    const n = this.#left.length;
    for (let i = 0; i < out.length / 2; i++) {
      if (!n) {
        out[2 * i] = out[2 * i + 1] = 0;
        continue;
      }
      out[2 * i] = Math.round(Math.max(-1, Math.min(1, this.#left[this.#pos]! * gain)) * FULL);
      out[2 * i + 1] = Math.round(Math.max(-1, Math.min(1, this.#right[this.#pos]! * gain)) * FULL);
      this.#pos = (this.#pos + 1) % n;
    }
  }
}
