/**
 * A drum kit being edited: its sources (mono 44.1 kHz audio) and 24 keys, each a region of one source with its
 * settings. Non-destructive: a key only points into its source, so the regions of an opened kit (they may overlap)
 * survive as they are. Packing merges each source's used ranges into one buffer of at most 12 s, as the OP-Z plays
 * it, and notes where each source sits and the names (`ZoonKitMeta`), so the kit opens again as its sources. Every
 * change returns a new kit. Pure.
 */

import { type AiffFile, encodeOpzAiff, toInt16 } from "./aiff.ts";
import {
  clampPitch,
  clampVolume,
  DRUM_KEY_COUNT,
  DRUM_MAX_FRAMES,
  type DrumRegion,
  drumMetaJson,
  MIN_REGION_FRAMES,
  Op1MetaError,
  PITCH_MAX,
  PITCH_PER_SEMITONE,
  type PlayMode,
  parseOp1Meta,
  VOLUME_UNITY,
  type ZoonKitMeta,
} from "./op1.ts";
import {
  clampProcess,
  isProcessed,
  lofiFactor,
  lofiSemitones,
  type ProcessSettings,
  processOf,
  renderedFrames,
  renderStretch,
} from "./process.ts";

/** Mono 16-bit audio at 44,100 Hz, with the name it came in with. */
export interface SampleSource {
  id: string;
  name: string;
  pcm: Int16Array<ArrayBuffer>;
}

/** A key: a region `[start, end)` of a source, in its frames, and the key's settings. */
export interface DrumKey {
  source: string;
  /** What the key is called here (the OP-Z keeps no names): its source's name when absent. */
  name?: string;
  start: number;
  end: number;
  pitch: number;
  volume: number;
  playmode: PlayMode;
  reverse: boolean;
  /** How it is processed when played and packed (none when absent): the source is never changed. */
  proc?: ProcessSettings;
}

/** A change to a key: its region, settings and processing (merged into what it has). */
export type DrumKeyPatch = Partial<Omit<DrumKey, "source" | "proc">> & { proc?: Partial<ProcessSettings> };

export interface DrumKit {
  name: string;
  sources: SampleSource[];
  /** `DRUM_KEY_COUNT` keys, null when empty. */
  keys: (DrumKey | null)[];
}

/** A key's own settings, without its region. */
export type DrumKeySettings = Pick<DrumKey, "pitch" | "volume" | "playmode" | "reverse">;

/** The OP-Z's settings for a fresh key: no pitch, unity gain, trigger, forward. */
export const DEFAULT_KEY_SETTINGS: DrumKeySettings = {
  pitch: 0,
  volume: VOLUME_UNITY,
  playmode: "trigger",
  reverse: false,
};

let counter = 0;

function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `src-${Date.now().toString(36)}-${(counter++).toString(36)}`;
}

/** A source from 16-bit audio, padded with silence to the shortest region the OP-Z makes. */
export function newSource(name: string, pcm: Int16Array<ArrayBuffer>, id = newId()): SampleSource {
  if (pcm.length >= MIN_REGION_FRAMES) return { id, name, pcm };
  const padded = new Int16Array(MIN_REGION_FRAMES);
  padded.set(pcm);
  return { id, name, pcm: padded };
}

export function newKit(name = "kit"): DrumKit {
  return { name, sources: [], keys: Array.from({ length: DRUM_KEY_COUNT }, () => null) };
}

function source(kit: DrumKit, id: string): SampleSource | undefined {
  return kit.sources.find((s) => s.id === id);
}

/** Drop the sources no key uses. */
function pruned(kit: DrumKit): DrumKit {
  const used = new Set(kit.keys.flatMap((k) => (k ? [k.source] : [])));
  return used.size === kit.sources.length ? kit : { ...kit, sources: kit.sources.filter((s) => used.has(s.id)) };
}

function withSource(kit: DrumKit, src: SampleSource): DrumKit {
  return source(kit, src.id) ? kit : { ...kit, sources: [...kit.sources, src] };
}

function checkKey(index: number): void {
  if (!Number.isInteger(index) || index < 0 || index >= DRUM_KEY_COUNT) {
    throw new RangeError(`a key is 0..${DRUM_KEY_COUNT - 1}`);
  }
}

/**
 * A region kept inside its source and at least `MIN_REGION_FRAMES` long where the source allows, at most 12 s once
 * packed (`scale`: lo-fi keeps one frame in 2, 4 or 8).
 */
function clampRegion(start: number, end: number, length: number, scale = 1): { start: number; end: number } {
  const min = Math.min(MIN_REGION_FRAMES, length);
  const s = Math.max(0, Math.min(Math.round(start), length - min));
  const e = Math.max(s + min, Math.min(Math.round(end), length, s + DRUM_MAX_FRAMES * scale));
  return { start: s, end: e };
}

/** Put a whole source on one key (at most 12 s of it), with fresh settings. */
export function assignKey(kit: DrumKit, index: number, src: SampleSource): DrumKit {
  checkKey(index);
  const next = withSource(kit, src);
  const keys = [...next.keys];
  keys[index] = { source: src.id, ...clampRegion(0, src.pcm.length, src.pcm.length), ...DEFAULT_KEY_SETTINGS };
  return pruned({ ...next, keys });
}

/** Put sources on consecutive keys from `index`, one each, as far as the keys go. */
export function assignKeys(kit: DrumKit, index: number, sources: SampleSource[]): DrumKit {
  let next = kit;
  sources.slice(0, DRUM_KEY_COUNT - index).forEach((s, i) => {
    next = assignKey(next, index + i, s);
  });
  return next;
}

/**
 * Split one source over the 24 keys as the OP-Z splits a sample it imports: keys 1–16 its 16 sixteenths, keys
 * 17–24 its 8 eighths (the first 12 s of it).
 */
export function splitAcrossKeys(kit: DrumKit, src: SampleSource): DrumKit {
  const n = Math.min(src.pcm.length, DRUM_MAX_FRAMES);
  const keys = Array.from({ length: DRUM_KEY_COUNT }, (_, i): DrumKey => {
    const [parts, at] = i < 16 ? [16, i] : [8, i - 16];
    const start = Math.floor((at * n) / parts);
    return {
      source: src.id,
      name: `${src.name} ${i + 1}`,
      ...clampRegion(start, start + Math.floor(n / parts), src.pcm.length),
      ...DEFAULT_KEY_SETTINGS,
    };
  });
  return pruned({ ...withSource(kit, src), keys });
}

/** The lowest pitch a key can take: lo-fi spends some of the OP-Z's range on its compensation. */
export function keyPitchMin(lofi: ProcessSettings["lofi"]): number {
  return -PITCH_MAX + lofiSemitones(lofi) * PITCH_PER_SEMITONE;
}

/**
 * Slices of a source onto keys from `index`, one each as far as the keys go: slice n plays from its point to the next
 * (the last to the source's end), named "<source> n", with fresh settings. The keys share the source.
 */
export function sliceOntoKeys(kit: DrumKit, index: number, src: SampleSource, points: readonly number[]): DrumKit {
  checkKey(index);
  const length = src.pcm.length;
  const starts = [...new Set(points.map((p) => Math.round(p)).filter((p) => p >= 0 && p < length))].sort(
    (a, b) => a - b,
  );
  const next = withSource(kit, src);
  const keys = [...next.keys];
  starts.slice(0, DRUM_KEY_COUNT - index).forEach((start, i) => {
    keys[index + i] = {
      source: src.id,
      name: `${src.name} ${i + 1}`,
      ...clampRegion(start, starts[i + 1] ?? length, length),
      ...DEFAULT_KEY_SETTINGS,
    };
  });
  return pruned({ ...next, keys });
}

/** Change a key's region, settings or processing, kept inside its source and the OP-Z's ranges. */
export function updateKey(kit: DrumKit, index: number, patch: DrumKeyPatch): DrumKit {
  checkKey(index);
  const key = kit.keys[index];
  if (!key) return kit;
  const src = source(kit, key.source);
  if (!src) return kit;
  const { proc: procPatch, ...rest } = patch;
  const merged = { ...key, ...rest };
  const proc = clampProcess({ ...processOf(key), ...procPatch });
  const { proc: _old, ...plain } = merged;
  const next: DrumKey = {
    ...plain,
    ...clampRegion(merged.start, merged.end, src.pcm.length, lofiFactor(proc.lofi)),
    pitch: Math.max(keyPitchMin(proc.lofi), clampPitch(merged.pitch)),
    volume: clampVolume(merged.volume),
    ...(isProcessed(proc) ? { proc } : {}),
  };
  const keys = [...kit.keys];
  keys[index] = next;
  return { ...kit, keys };
}

/** The OP-Z's shift + key: the whole key (region and settings) copied onto another. */
export function copyKey(kit: DrumKit, from: number, to: number): DrumKit {
  checkKey(from);
  checkKey(to);
  const keys = [...kit.keys];
  keys[to] = kit.keys[from] ? { ...kit.keys[from]! } : null;
  return pruned({ ...kit, keys });
}

/** Move a key to another place: the keys between shift by one toward where it came from. */
export function moveKey(kit: DrumKit, from: number, to: number): DrumKit {
  checkKey(from);
  checkKey(to);
  if (from === to) return kit;
  const keys = [...kit.keys];
  const [key] = keys.splice(from, 1);
  keys.splice(to, 0, key!);
  return { ...kit, keys };
}

export function swapKeys(kit: DrumKit, a: number, b: number): DrumKit {
  checkKey(a);
  checkKey(b);
  const keys = [...kit.keys];
  [keys[a], keys[b]] = [keys[b], keys[a]];
  return { ...kit, keys };
}

export function clearKey(kit: DrumKit, index: number): DrumKit {
  checkKey(index);
  const keys = [...kit.keys];
  keys[index] = null;
  return pruned({ ...kit, keys });
}

/** What a key is called: its own name, else its source's. */
export function keyName(kit: DrumKit, key: DrumKey): string {
  return key.name || kit.sources.find((s) => s.id === key.source)?.name || "";
}

export function renameKit(kit: DrumKit, name: string): DrumKit {
  return { ...kit, name };
}

/** A stretch of a source copied into the pack at `at`, or a processed key's (`key`) rendered there. */
export interface KitSegment {
  source: string;
  start: number;
  end: number;
  at: number;
  /** The processed key it is rendered for (its own stretch), absent for a shared one. */
  key?: number;
  /** Frames it takes in the pack (`end − start`, less under lo-fi). */
  frames: number;
}

export interface KitLayout {
  segments: KitSegment[];
  /** The 24 regions in the pack's frames (empty keys: a short silence at the end). */
  regions: DrumRegion[];
  /** Frames of the pack's audio. */
  frames: number;
  /** Frames of silence after the segments, for the empty keys (0 when every key is set). */
  silence: number;
}

/**
 * How the kit packs: each source's stretches its plain keys use merged where they overlap or touch, in source order,
 * then each processed key's own rendered stretch.
 */
export function layoutKit(kit: DrumKit): KitLayout {
  const segments: KitSegment[] = [];
  let at = 0;
  const plain = (k: DrumKey | null): k is DrumKey => !!k && !isProcessed(processOf(k));
  for (const src of kit.sources) {
    const ranges = kit.keys
      .flatMap((k) => (plain(k) && k.source === src.id ? [[k.start, k.end] as const] : []))
      .sort((a, b) => a[0] - b[0]);
    let current: KitSegment | null = null;
    for (const [s, e] of ranges) {
      if (current && s <= current.end) {
        current.end = Math.max(current.end, e);
        current.frames = current.end - current.start;
      } else {
        if (current) at += current.frames;
        current = { source: src.id, start: s, end: e, at, frames: e - s };
        segments.push(current);
      }
    }
    if (current) at += current.frames;
  }
  kit.keys.forEach((k, i) => {
    if (!k || !isProcessed(processOf(k))) return;
    const frames = renderedFrames(k.end - k.start, processOf(k));
    segments.push({ source: k.source, start: k.start, end: k.end, at, key: i, frames });
    at += frames;
  });
  const silence = kit.keys.some((k) => k === null) ? MIN_REGION_FRAMES : 0;
  const regions = kit.keys.map((k, i): DrumRegion => {
    if (!k) return { start: at, end: at + silence, ...DEFAULT_KEY_SETTINGS };
    const settings = { pitch: k.pitch, volume: k.volume, playmode: k.playmode, reverse: k.reverse };
    const own = segments.find((g) => g.key === i);
    if (own) {
      // lo-fi plays its slower copy back down to pitch
      const pitch = clampPitch(k.pitch - lofiSemitones(processOf(k).lofi) * PITCH_PER_SEMITONE);
      return { start: own.at, end: own.at + own.frames, ...settings, pitch };
    }
    const seg = segments.find(
      (g) => g.key === undefined && g.source === k.source && k.start >= g.start && k.end <= g.end,
    )!;
    const start = seg.at + k.start - seg.start;
    return { start, end: start + k.end - k.start, ...settings };
  });
  return { segments, regions, frames: at + silence, silence };
}

/** The kit's length once packed, in frames (at most `DRUM_MAX_FRAMES` to fit the OP-Z). */
export function kitFrames(kit: DrumKit): number {
  return layoutKit(kit).frames;
}

export class KitError extends Error {
  override name = "KitError";
}

/** The kit as an OP-Z drum pack. Throws KitError when it has no sample or is longer than 12 s. */
export function packKit(kit: DrumKit): Uint8Array {
  if (kit.keys.every((k) => k === null)) throw new KitError("the kit has no sample yet");
  const layout = layoutKit(kit);
  if (layout.frames > DRUM_MAX_FRAMES) {
    throw new KitError(
      `the kit is ${(layout.frames / 44_100).toFixed(2)} s long: the OP-Z takes 12 s at most. Shorten its keys.`,
    );
  }
  const pcm = new Int16Array(layout.frames);
  for (const g of layout.segments) {
    const audio = source(kit, g.source)!.pcm;
    const key = g.key === undefined ? null : kit.keys[g.key]!;
    pcm.set(key ? renderKey(audio, key).pcm : audio.subarray(g.start, g.end), g.at);
  }
  return encodeOpzAiff(
    pcm,
    drumMetaJson({ type: "drum", name: kit.name, regions: layout.regions, zoon: zoonMeta(kit, layout) }),
  );
}

/**
 * Where each sound sits in the pack and the names of the sounds and keys: each source (its segments follow each
 * other), then each processed key's rendered stretch, a sound of its own named after the key.
 */
function zoonMeta(kit: DrumKit, layout: KitLayout): ZoonKitMeta {
  const shared = layout.segments.filter((g) => g.key === undefined);
  const placed = kit.sources.filter((src) => shared.some((g) => g.source === src.id));
  const own = layout.segments.filter((g) => g.key !== undefined);
  const bounds = [...placed.map((src) => shared.find((g) => g.source === src.id)!.at), ...own.map((g) => g.at)];
  bounds.push(layout.frames - layout.silence);
  const sounds = [...placed.map((src) => src.name), ...own.map((g) => keyName(kit, kit.keys[g.key!]!))];
  const names = kit.keys.map((k, i) => {
    if (!k || own.some((g) => g.key === i)) return "";
    return k.name && k.name !== source(kit, k.source)?.name ? k.name : "";
  });
  return { sounds, bounds, names };
}

/** A key's stretch rendered with its processing, as packed and heard. */
export function renderKey(pcm: Int16Array, key: DrumKey) {
  return renderStretch({ pcm, start: key.start, end: key.end }, processOf(key));
}

function silent(pcm: Int16Array, start: number, end: number): boolean {
  for (let i = start; i < end; i++) if (pcm[i] !== 0) return false;
  return true;
}

/**
 * A kit from an OP-Z or OP-1 drum pack: its audio one source, each key its region and settings, or the sources and
 * names zoon packed it from when its metadata says so. A region that is empty or silent is an empty key. Throws
 * Op1MetaError for a file that isn't a mono drum pack.
 */
export function unpackKit(file: AiffFile, fallbackName: string): DrumKit {
  if (file.op1 === null) throw new Op1MetaError("not an OP-Z pack (no op-1 metadata)");
  if (file.channels.length !== 1) throw new Op1MetaError("a stereo pack (OP-1 field): the OP-Z plays mono packs only");
  const pcm = toInt16(file.channels[0]!);
  const meta = parseOp1Meta(file.op1, pcm.length);
  if (meta.type !== "drum") throw new Op1MetaError("a synth sample, not a drum kit");
  const name = meta.name && meta.name !== "user" ? meta.name : fallbackName;
  const played = (r: DrumRegion) => r.end > r.start && !silent(pcm, r.start, r.end);
  const zoon = meta.zoon;
  // each key inside one of zoon's sounds, else the pack was changed since: one source then
  const soundOf = (r: DrumRegion) =>
    zoon?.bounds.findIndex((b, i) => i < zoon.sounds.length && r.start >= b && r.end <= zoon.bounds[i + 1]!) ?? -1;
  if (zoon && meta.regions.every((r) => !played(r) || soundOf(r) >= 0)) {
    const sources = zoon.sounds.map((n, i) =>
      newSource(n || `${fallbackName} ${i + 1}`, pcm.slice(zoon.bounds[i], zoon.bounds[i + 1])),
    );
    const keys = meta.regions.map((r, i): DrumKey | null => {
      if (!played(r)) return null;
      const at = soundOf(r);
      const key: DrumKey = {
        source: sources[at]!.id,
        start: r.start - zoon.bounds[at]!,
        end: r.end - zoon.bounds[at]!,
        pitch: r.pitch,
        volume: r.volume,
        playmode: r.playmode,
        reverse: r.reverse,
      };
      return zoon.names[i] ? { ...key, name: zoon.names[i] } : key;
    });
    return pruned({ name, sources, keys });
  }
  const src = newSource(fallbackName, pcm);
  const keys = meta.regions.map((r, i): DrumKey | null => {
    if (!played(r)) return null;
    return {
      source: src.id,
      name: `${src.name} ${i + 1}`,
      start: r.start,
      end: r.end,
      pitch: r.pitch,
      volume: r.volume,
      playmode: r.playmode,
      reverse: r.reverse,
    };
  });
  return pruned({ name, sources: [src], keys });
}
