/**
 * Hearing a sample as the OP-Z plays it, with Web Audio: a drum key's region at its pitch and gain, reversed, held
 * (gate), played through (trigger) or looped while held (loop); a synth sample at the note's pitch against its root,
 * looping between loop in and out while the key is held, then on to its end. The track's own pages (P1, P2, the
 * envelope) aren't modelled. One AudioContext, made on the first press.
 */

import { baseFreqNote, OPZ_SAMPLE_RATE, PITCH_PER_SEMITONE, type PlayMode, VOLUME_UNITY } from "@zoon/core";

/** Playback rate of a drum pitch (512 a semitone). */
export function drumRate(pitch: number): number {
  return 2 ** (pitch / PITCH_PER_SEMITONE / 12);
}

/** Playback rate of a MIDI note on a synth sample rooted at `baseFreq`. */
export function synthRate(note: number, baseFreq: number): number {
  return 2 ** ((note - baseFreqNote(baseFreq)) / 12);
}

/** The OP-Z's gain factor: (v/8192)². */
export function sampleGain(volume: number): number {
  return (volume / VOLUME_UNITY) ** 2;
}

/** Where a rendered stretch sits in its sound: buffer frame f is the sound's `origin + f × scale`. */
export interface SoundMap {
  origin: number;
  scale: number;
}

export interface DrumSound {
  pcm: Int16Array;
  start: number;
  end: number;
  map?: SoundMap;
  pitch: number;
  volume: number;
  playmode: PlayMode;
  reverse: boolean;
}

export interface SynthSound {
  pcm: Int16Array;
  start: number;
  end: number;
  map?: SoundMap;
  loopIn: number;
  loopOut: number;
  volume: number;
  reverse: boolean;
  baseFreq: number;
}

interface Voice {
  src: AudioBufferSourceNode;
  gain: GainNode;
  /** Frames of `pcm` the buffer holds, first and last + 1. */
  start: number;
  end: number;
  /** Where they sit in the sound the page shows (the playhead's frames). */
  map: SoundMap;
  reverse: boolean;
  rate: number;
  /** Context time when `offset` (frames into the buffer) was played. */
  t0: number;
  offset: number;
  /** Buffer frames looped while held, or null. */
  loop: [number, number] | null;
  /** What letting the key go does: nothing (trigger), a quick fade (gate, loop) or the synth's release. */
  release: "none" | "fade" | "synth";
}

/** A gate's fade, and the synth track's default release (as the OP-Z's fallback envelope, roughly). */
const FADE = 0.012;
const SYNTH_RELEASE = 0.12;

/** Plays samples as the OP-Z would. Fires `play` each time a voice starts, wherever it was started from. */
export class SampleAudition extends EventTarget {
  #ctx: AudioContext | null = null;
  #voices = new Map<string, Voice>();

  #context(): AudioContext {
    this.#ctx ??= new AudioContext({ latencyHint: "interactive" });
    if (this.#ctx.state === "suspended") void this.#ctx.resume();
    return this.#ctx;
  }

  #buffer(ctx: AudioContext, pcm: Int16Array, start: number, end: number, reverse: boolean): AudioBuffer {
    const n = Math.max(1, end - start);
    const buffer = ctx.createBuffer(1, n, OPZ_SAMPLE_RATE);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < n; i++) data[i] = (pcm[reverse ? end - 1 - i : start + i] ?? 0) / 32768;
    return buffer;
  }

  #start(id: string, v: Omit<Voice, "t0" | "offset" | "src" | "gain">, buffer: AudioBuffer, volume: number): void {
    this.stop(id);
    const ctx = this.#context();
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = v.rate;
    if (v.loop) {
      src.loop = true;
      src.loopStart = v.loop[0] / OPZ_SAMPLE_RATE;
      src.loopEnd = v.loop[1] / OPZ_SAMPLE_RATE;
    }
    const gain = ctx.createGain();
    gain.gain.value = sampleGain(volume);
    src.connect(gain).connect(ctx.destination);
    const voice: Voice = { ...v, src, gain, t0: ctx.currentTime, offset: 0 };
    src.onended = () => {
      if (this.#voices.get(id) === voice) this.#voices.delete(id);
    };
    this.#voices.set(id, voice);
    src.start();
    this.dispatchEvent(new Event("play"));
  }

  /** Play a drum key under `id` (a second press restarts it). */
  playDrum(id: string, s: DrumSound): void {
    const ctx = this.#context();
    const length = s.end - s.start;
    this.#start(
      id,
      {
        start: s.start,
        end: s.end,
        map: s.map ?? { origin: s.start, scale: 1 },
        reverse: s.reverse,
        rate: drumRate(s.pitch),
        loop: s.playmode === "loop" ? [0, length] : null,
        release: s.playmode === "trigger" ? "none" : "fade",
      },
      this.#buffer(ctx, s.pcm, s.start, s.end, s.reverse),
      s.volume,
    );
  }

  /** Play a synth sample at a MIDI note under `id`. */
  playSynth(id: string, s: SynthSound, note: number): void {
    const ctx = this.#context();
    const looping = s.loopIn < s.loopOut && s.loopOut < s.end;
    const at = (frame: number) => (s.reverse ? s.end - frame : frame - s.start);
    const loop: [number, number] | null = looping
      ? s.reverse
        ? [at(s.loopOut), at(s.loopIn)]
        : [at(s.loopIn), at(s.loopOut)]
      : null;
    this.#start(
      id,
      {
        start: s.start,
        end: s.end,
        map: s.map ?? { origin: s.start, scale: 1 },
        reverse: s.reverse,
        rate: synthRate(note, s.baseFreq),
        loop,
        release: "synth",
      },
      this.#buffer(ctx, s.pcm, s.start, s.end, s.reverse),
      s.volume,
    );
  }

  /** The key is let go: a gate or a drum loop fades out, a synth sample leaves its loop and fades as the track releases. */
  release(id: string): void {
    const v = this.#voices.get(id);
    if (!v || !this.#ctx || v.release === "none") return;
    const now = this.#ctx.currentTime;
    if (v.release === "synth" && v.loop) {
      // the playhead carries on from where the loop let go
      v.offset = this.#frames(v, now);
      v.t0 = now;
      v.loop = null;
      v.src.loop = false;
    }
    const tail = v.release === "synth" ? SYNTH_RELEASE : FADE;
    v.gain.gain.setTargetAtTime(0, now, tail / 3);
    v.src.stop(now + tail * 2);
  }

  stop(id: string): void {
    const v = this.#voices.get(id);
    if (!v) return;
    this.#voices.delete(id);
    try {
      v.src.stop();
    } catch {
      // already stopped
    }
  }

  stopAll(): void {
    for (const id of [...this.#voices.keys()]) this.stop(id);
  }

  #frames(v: Voice, now: number): number {
    let f = v.offset + (now - v.t0) * v.rate * OPZ_SAMPLE_RATE;
    if (v.loop && f >= v.loop[1] && v.loop[1] > v.loop[0]) {
      f = v.loop[0] + ((f - v.loop[0]) % (v.loop[1] - v.loop[0]));
    }
    return f;
  }

  /** Where a voice plays now, in its source's frames, or null when it is silent. */
  position(id: string): number | null {
    const v = this.#voices.get(id);
    if (!v || !this.#ctx) return null;
    const f = this.#frames(v, this.#ctx.currentTime);
    if (f >= v.end - v.start) return null;
    const at = v.reverse ? v.end - v.start - 1 - f : f;
    return v.map.origin + at * v.map.scale;
  }

  /**
   * Where the latest voice of a key or sample plays now, in its source's frames, or null. `of` is a voice id or what
   * its ids start with before a `:` (a synth sample's `synth:<id>`, whatever note).
   */
  positionOf(of: string): number | null {
    const ids = [...this.#voices.keys()];
    for (let i = ids.length - 1; i >= 0; i--) {
      const id = ids[i]!;
      if (id !== of && !id.startsWith(`${of}:`)) continue;
      const at = this.position(id);
      if (at !== null) return at;
    }
    return null;
  }

  /** The voices sounding now. */
  get playing(): string[] {
    return [...this.#voices.keys()];
  }
}

export const audition = new SampleAudition();
