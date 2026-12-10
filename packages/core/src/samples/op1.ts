/**
 * The `op-1` JSON of an OP-Z sample pack: a drum kit (`"type":"drum"`, 24 regions) or a synth sample
 * (`"type":"sampler"`, 8 knobs). Read as the OP-Z reads it (its defaults and edge rules), written as the OP-Z writes
 * it, with every encoding: positions, pitch, gain, play mode, direction. Facts and evidence: dev/docs/content.md
 * § Samples. Pure.
 */

/** Drum keys, one region each. */
export const DRUM_KEY_COUNT = 24;
/** Frames a drum kit may hold (12 s): also the scale of its positions. */
export const DRUM_MAX_FRAMES = 529_200;
/** The scale of a synth sample's positions (6 s): frames past it are never played. */
export const SYNTH_SCALE_FRAMES = 264_600;
/** The longest synth sample whose end the `end` knob reaches (knob 32,767). */
export const SYNTH_MAX_FRAMES = 264_591;
/** The shortest region the OP-Z's own sampler makes. */
export const MIN_REGION_FRAMES = 64;
/** A synth sample's root when the pack doesn't say: C4. */
export const DEFAULT_BASE_FREQ = 261.62558;
/** The root frequencies the OP-Z can play a synth sample at. */
export const BASE_FREQ_MIN = 16.352;
export const BASE_FREQ_MAX = 4186;
/** Pitch units per semitone (drum `pitch`). */
export const PITCH_PER_SEMITONE = 512;
/** ±48 semitones. */
export const PITCH_MAX = 24_576;
/** Gain: 8192 is unity, the factor (v/8192)². */
export const VOLUME_UNITY = 8192;
export const VOLUME_MAX = 32_767;

export type PlayMode = "gate" | "trigger" | "loop";

const Q31 = 2 ** 31;
const INT32_MAX = Q31 - 1;

/** ceil(n / d) for integers below 2⁵³, exact. */
function ceilDiv(n: number, d: number): number {
  let q = Math.floor(n / d);
  while (q * d < n) q++;
  while (q > 0 && (q - 1) * d >= n) q--;
  return q;
}

/** floor(n / d) for integers below 2⁵³, exact. */
function floorDiv(n: number, d: number): number {
  let q = Math.floor(n / d);
  while (q * d > n) q--;
  while ((q + 1) * d <= n) q++;
  return q;
}

// -- positions ---------------------------------------------------------------------------------------------------

/** A drum position (Q31 of 529,200 frames) to its frame, as the OP-Z reads it. */
export function drumFrame(pos: number): number {
  return floorDiv(pos * DRUM_MAX_FRAMES, Q31);
}

/**
 * A drum region `[start, end)` in frames to its `start` and `end` values, frame-exact when read back (the OP-Z
 * reads the length from the difference). A region ending on the 12 s limit may lose its last frame to the int32 cap.
 */
export function drumRegion(start: number, end: number): { start: number; end: number } {
  const s = ceilDiv(start * Q31, DRUM_MAX_FRAMES);
  const e = s + ceilDiv((end - start) * Q31, DRUM_MAX_FRAMES);
  return { start: Math.min(s, INT32_MAX), end: Math.min(e, INT32_MAX) };
}

/** A drum region's `start`/`end` values to frames, as the OP-Z reads them. */
export function drumRegionFrames(start: number, end: number): { start: number; end: number } {
  const s = drumFrame(start);
  return { start: s, end: s + floorDiv(Math.max(0, end - start) * DRUM_MAX_FRAMES, Q31) };
}

/** The 31-bit fraction of 6 s the synth knobs encode, to its frame. */
function synthFrame(q: number): number {
  return floorDiv(q * SYNTH_SCALE_FRAMES, Q31);
}

/** A synth start or end frame to its knob (steps of ≈ 8.07 frames, rounded up). */
export function synthCoarseKnob(frame: number): number {
  return Math.min(32_767, ceilDiv(frame * 32_768, SYNTH_SCALE_FRAMES));
}

/** A synth loop point to its coarse and fine knobs, frame-exact. */
export function synthLoopKnobs(frame: number): { coarse: number; fine: number } {
  const q = Math.min(INT32_MAX - 1, 2 * ceilDiv(frame * 2 ** 30, SYNTH_SCALE_FRAMES));
  return { coarse: Math.floor(q / 65_536), fine: Math.floor(q / 2) % 32_768 };
}

/** A start or end knob back to its frame. */
export function synthCoarseFrame(knob: number): number {
  return synthFrame(knob * 65_536);
}

/** Loop knobs back to their frame. */
export function synthLoopFrame(coarse: number, fine: number): number {
  return synthFrame(coarse * 65_536 + fine * 2);
}

// -- per-key values ----------------------------------------------------------------------------------------------

/** The byte the OP-Z takes from a play mode or direction value. */
function modeByte(value: number): number {
  return (value & 0x7f80) >> 7;
}

export function playModeOf(value: number): PlayMode {
  const third = (3 * modeByte(value)) >> 8;
  return third === 0 ? "gate" : third === 1 ? "trigger" : "loop";
}

/** The value written for a play mode: the middle of its range, as the OP-Z's own (it defaults to trigger). */
export function playModeValue(mode: PlayMode): number {
  return mode === "gate" ? 8192 : mode === "trigger" ? 16_384 : 24_576;
}

export function isReversed(value: number): boolean {
  return (value & 0x4000) !== 0;
}

export function reverseValue(reverse: boolean): number {
  return reverse ? 24_576 : 8192;
}

/** A gain value's level in dB (−Infinity at 0): the OP-Z's factor is (v/8192)². */
export function volumeDb(volume: number): number {
  return volume <= 0 ? -Infinity : 40 * Math.log10(volume / VOLUME_UNITY);
}

/** The gain value of a level in dB, clamped to 0..32,767 (+24 dB). */
export function volumeFromDb(db: number): number {
  if (!Number.isFinite(db)) return db > 0 ? VOLUME_MAX : 0;
  return clampVolume(Math.round(VOLUME_UNITY * 10 ** (db / 40)));
}

export function clampVolume(volume: number): number {
  return Math.max(0, Math.min(VOLUME_MAX, Math.round(volume)));
}

/** Drum pitch units (512 a semitone) to cents. */
export function pitchCents(pitch: number): number {
  return (pitch * 100) / PITCH_PER_SEMITONE;
}

/** Cents to drum pitch units, as the OP-Z's own editor stores them, clamped to ±48 semitones. */
export function pitchFromCents(cents: number): number {
  return clampPitch(Math.trunc((cents * PITCH_PER_SEMITONE) / 100));
}

export function clampPitch(pitch: number): number {
  return Math.max(-PITCH_MAX, Math.min(PITCH_MAX, Math.round(pitch)));
}

/** A synth sample's root as a MIDI note with cents (C4 = 60). */
export function baseFreqNote(freq: number): number {
  return 69 + 12 * Math.log2(freq / 440);
}

/** The root frequency of a MIDI note (fractional for cents), clamped to what the OP-Z plays. */
export function baseFreqOf(note: number): number {
  return clampBaseFreq(440 * 2 ** ((note - 69) / 12));
}

export function clampBaseFreq(freq: number): number {
  return Math.max(BASE_FREQ_MIN, Math.min(BASE_FREQ_MAX, freq));
}

// -- the JSON ----------------------------------------------------------------------------------------------------

/** One drum region as frames of the pack's audio, with its key's settings. */
export interface DrumRegion {
  start: number;
  end: number;
  /** 512 a semitone, ±24,576. */
  pitch: number;
  /** 0..32,767, 8192 unity. */
  volume: number;
  playmode: PlayMode;
  reverse: boolean;
}

export interface DrumMeta {
  type: "drum";
  name: string;
  /** One per key, `DRUM_KEY_COUNT` of them once read (a pack with fewer: the last one again, as the OP-Z plays it). */
  regions: DrumRegion[];
  /** What zoon adds to a kit it packs. */
  zoon?: ZoonKitMeta;
}

/**
 * What zoon adds to a drum kit's JSON so it opens again as the sounds it was made of, under their names: the
 * `zoon_sounds`, `zoon_bounds` and `zoon_names` keys. The OP-Z reads none of them [code app: `parseMetaData`,
 * `readSamples` read no other key].
 */
export interface ZoonKitMeta {
  /** The sounds' names, in the order they sit in the pack. */
  sounds: string[];
  /** The frame where each sound starts in the pack, then where the last one ends: one more than `sounds`. */
  bounds: number[];
  /** `DRUM_KEY_COUNT` key names, "" where a key goes by its sound's name. */
  names: string[];
}

/**
 * The most a drum kit's JSON takes. The OP-Z reads any length, but its own save copies its JSON into 2,048 B [code
 * app: `saveDrumSamplePack`], so zoon keeps to that.
 */
export const DRUM_META_MAX = 2047;

export interface SynthMeta {
  type: "sampler";
  name: string;
  start: number;
  end: number;
  loopIn: number;
  loopOut: number;
  volume: number;
  reverse: boolean;
  baseFreq: number;
}

export type Op1Meta = DrumMeta | SynthMeta;

export class Op1MetaError extends Error {
  override name = "Op1MetaError";
}

/** An int32 as jsoncpp's `isInt` reads one, else the fallback. */
const int = (x: unknown, fallback: number): number =>
  Number.isInteger(x) && (x as number) >= -Q31 && (x as number) <= INT32_MAX ? (x as number) : fallback;

function intArray(json: Record<string, unknown>, key: string, fallback: number): number[] {
  const a = json[key];
  return Array.isArray(a) ? a.map((x) => int(x, fallback)) : [];
}

/**
 * Parse an `op-1` JSON as the OP-Z does. `frames` is the audio's length: a drum region is clamped into it, a synth
 * sample's points into it. Throws Op1MetaError where the OP-Z refuses the pack.
 */
export function parseOp1Meta(text: string, frames: number): Op1Meta {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Op1MetaError("its metadata isn't valid JSON");
  }
  if (json === null || typeof json !== "object" || Array.isArray(json)) throw new Op1MetaError("invalid metadata");
  const j = json as Record<string, unknown>;
  const name = typeof j.name === "string" ? j.name : "";
  if (j.type === "drum") {
    const starts = intArray(j, "start", 0);
    const ends = intArray(j, "end", 0);
    const count = Math.min(starts.length, ends.length, DRUM_KEY_COUNT);
    if (count === 0) throw new Op1MetaError("a drum kit with no samples");
    const version = typeof j.drum_version === "number" ? Math.trunc(j.drum_version) : 2;
    const pitch = intArray(j, "pitch", 0);
    const volume = intArray(j, "volume", VOLUME_UNITY);
    const playmode = intArray(j, "playmode", 16_384);
    const reverse = intArray(j, "reverse", 8192);
    const regions: DrumRegion[] = [];
    for (let i = 0; i < count; i++) {
      const f = drumRegionFrames(starts[i]!, ends[i]!);
      // the OP-Z checks neither: a negative start or one past the audio is clamped into it here
      const start = Math.max(0, Math.min(f.start, frames));
      const p = clampPitch(pitch[i] ?? 0);
      regions.push({
        start,
        end: Math.max(start, Math.min(f.end, frames)),
        // before version 3 the OP-Z drops the cents
        pitch: version < 3 ? clampPitch(Math.floor(p / PITCH_PER_SEMITONE) * PITCH_PER_SEMITONE) : p,
        volume: clampVolume((volume[i] ?? VOLUME_UNITY) & 0xffff),
        playmode: playModeOf(playmode[i] ?? 16_384),
        reverse: isReversed(reverse[i] ?? 8192),
      });
    }
    while (regions.length < DRUM_KEY_COUNT) regions.push({ ...regions[count - 1]! });
    const zoon = zoonKitMeta(j, frames);
    return zoon ? { type: "drum", name, regions, zoon } : { type: "drum", name, regions };
  }
  if (j.type === "sampler") {
    const knobs = j.knobs;
    if (!Array.isArray(knobs) || knobs.length !== 8) throw new Op1MetaError("a synth sample without its 8 knobs");
    const k = knobs.map((x) => (typeof x === "number" ? Math.trunc(x) & 0x7fff : 0));
    const end = Math.min(synthCoarseFrame(k[3]!), frames);
    const start = Math.min(synthCoarseFrame(k[0]!), frames);
    const loopIn = Math.max(start, Math.min(synthLoopFrame(k[1]!, k[5]!), end));
    const loopOut = Math.max(loopIn, Math.min(synthLoopFrame(k[2]!, k[6]!), end));
    const base = typeof j.base_freq === "number" && Number.isFinite(j.base_freq) ? j.base_freq : DEFAULT_BASE_FREQ;
    return {
      type: "sampler",
      name,
      start,
      end,
      loopIn,
      loopOut,
      volume: clampVolume(k[7]!),
      reverse: isReversed(k[4]!),
      baseFreq: clampBaseFreq(base),
    };
  }
  if (typeof j.type === "string" && j.type !== "") throw new Op1MetaError("an OP-1 synth patch, not a sample");
  throw new Op1MetaError("invalid metadata: no type");
}

/** zoon's keys when they hold together (names strings, bounds rising from 0 inside the audio), else undefined. */
function zoonKitMeta(j: Record<string, unknown>, frames: number): ZoonKitMeta | undefined {
  const { zoon_sounds: sounds, zoon_bounds: bounds, zoon_names: names } = j;
  if (!Array.isArray(sounds) || !Array.isArray(bounds) || !sounds.length) return undefined;
  if (!sounds.every((x) => typeof x === "string") || bounds.length !== sounds.length + 1) return undefined;
  if (!bounds.every((b, i) => Number.isInteger(b) && (i === 0 ? b === 0 : b > bounds[i - 1]!) && b <= frames)) {
    return undefined;
  }
  const keyNames = Array.from({ length: DRUM_KEY_COUNT }, (_, i) => {
    const n = Array.isArray(names) ? names[i] : undefined;
    return typeof n === "string" ? n : "";
  });
  return { sounds: sounds as string[], bounds: bounds as number[], names: keyNames };
}

/** A pack name as the JSON carries it: printable ASCII, at most 31 characters. */
export function packName(name: string): string {
  return (
    name
      .normalize("NFKD")
      .replace(/[^\x20-\x7e]/g, "")
      .trim()
      .slice(0, 31) || "zoon"
  );
}

/** A name for zoon's keys: printable ASCII, at most `cap` characters. */
function zoonName(name: string, cap: number): string {
  return name
    .normalize("NFKD")
    .replace(/[^\x20-\x7e]/g, "")
    .trim()
    .slice(0, cap)
    .trim();
}

/**
 * The drum kit JSON, as the OP-Z writes its own (its ignored keys too) with `editable` on for the per-key modes, and
 * zoon's keys when given, kept within `DRUM_META_MAX` bytes: names shortened, then key names left out, then zoon's
 * keys altogether.
 */
export function drumMetaJson(meta: DrumMeta): string {
  if (meta.regions.length !== DRUM_KEY_COUNT) throw new RangeError(`a drum kit has ${DRUM_KEY_COUNT} regions`);
  const positions = meta.regions.map((r) => {
    if (!(r.end > r.start && r.start >= 0 && r.end <= DRUM_MAX_FRAMES)) {
      throw new RangeError(`a drum region must be within 0..${DRUM_MAX_FRAMES} and not empty`);
    }
    return drumRegion(r.start, r.end);
  });
  const json = {
    drum_version: 3,
    dyna_env: [0, 8192, 0, 0, 0, 0, 0, 0],
    editable: true,
    end: positions.map((p) => p.end),
    fx_active: false,
    fx_params: [8000, 8000, 8000, 8000, 8000, 8000, 8000, 8000],
    fx_type: "delay",
    lfo_active: false,
    lfo_params: [0, 0, 0, 0, 0, 0, 0, 0],
    lfo_type: "tremolo",
    name: packName(meta.name),
    octave: 0,
    pitch: meta.regions.map((r) => clampPitch(r.pitch)),
    playmode: meta.regions.map((r) => playModeValue(r.playmode)),
    reverse: meta.regions.map((r) => reverseValue(r.reverse)),
    start: positions.map((p) => p.start),
    type: "drum",
    volume: meta.regions.map((r) => clampVolume(r.volume)),
  };
  const zoon = meta.zoon;
  if (zoon) {
    if (zoon.bounds.length !== zoon.sounds.length + 1) throw new RangeError("zoon bounds: one more than the sounds");
    for (const keyNames of [true, false]) {
      for (let cap = 24; cap > 0; cap -= 4) {
        const text = JSON.stringify({
          ...json,
          zoon_bounds: zoon.bounds,
          ...(keyNames ? { zoon_names: zoon.names.map((n) => zoonName(n, cap)) } : {}),
          zoon_sounds: zoon.sounds.map((n) => zoonName(n, cap)),
        });
        if (text.length <= DRUM_META_MAX) return text;
      }
    }
  }
  return JSON.stringify(json);
}

/** The synth sample JSON, as the OP-Z writes its own, with `editable` on for the direction. */
export function synthMetaJson(meta: SynthMeta): string {
  const { start, end, loopIn, loopOut } = meta;
  if (!(start >= 0 && end > start && end <= SYNTH_MAX_FRAMES)) {
    throw new RangeError(`a synth sample must be within 0..${SYNTH_MAX_FRAMES} frames and not empty`);
  }
  if (!(loopIn >= start && loopOut >= loopIn && loopOut <= end)) throw new RangeError("loop points out of order");
  const li = synthLoopKnobs(loopIn);
  const lo = synthLoopKnobs(loopOut);
  return JSON.stringify({
    adsr: [64, 10746, 32767, 10000, 4000, 64, 4000, 4000],
    base_freq: clampBaseFreq(meta.baseFreq),
    editable: true,
    fx_active: false,
    fx_params: [8000, 8000, 8000, 8000, 8000, 8000, 8000, 8000],
    fx_type: "delay",
    knobs: [
      synthCoarseKnob(start),
      li.coarse,
      lo.coarse,
      synthCoarseKnob(end),
      reverseValue(meta.reverse),
      li.fine,
      lo.fine,
      clampVolume(meta.volume),
    ],
    lfo_active: false,
    lfo_params: [16000, 0, 0, 16000, 0, 0, 0, 0],
    lfo_type: "tremolo",
    name: packName(meta.name),
    octave: 0,
    synth_version: 2,
    type: "sampler",
  });
}
