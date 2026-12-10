/**
 * A synth sample being edited: its audio (mono 44.1 kHz, any length) and the OP-Z synth sampler's settings, in frames
 * of that audio. Packing writes only the stretch from start to end (at most 6 s, all the OP-Z reaches), its points
 * rebased. Every change returns a new sample. Pure.
 */

import { type AiffFile, encodeOpzAiff, toInt16 } from "./aiff.ts";
import {
  BASE_FREQ_MAX,
  clampBaseFreq,
  clampVolume,
  DEFAULT_BASE_FREQ,
  MIN_REGION_FRAMES,
  Op1MetaError,
  parseOp1Meta,
  SYNTH_MAX_FRAMES,
  synthMetaJson,
  VOLUME_UNITY,
} from "./op1.ts";
import {
  clampProcess,
  isProcessed,
  type LoFi,
  lofiFactor,
  type ProcessSettings,
  processOf,
  renderedFrames,
  renderStretch,
} from "./process.ts";

/** Synth samples a list holds: the 10 slots of the 4 synth tracks. */
export const SYNTH_LIST_MAX = 40;

/** Move an item of a list to another place: the items between shift by one toward where it came from. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];
  if (from < 0 || from >= out.length || to < 0 || to >= out.length || from === to) return out;
  const [item] = out.splice(from, 1);
  out.splice(to, 0, item!);
  return out;
}

export interface SynthSample {
  id: string;
  name: string;
  pcm: Int16Array<ArrayBuffer>;
  start: number;
  end: number;
  /** Loops between loop in and loop out while the key is held, only when loop in < loop out < end. */
  loopIn: number;
  loopOut: number;
  /** 0..32,767, 8192 unity. */
  volume: number;
  reverse: boolean;
  /** The frequency the sample plays at unchanged (its root): C4 by default. */
  baseFreq: number;
  /** How it is processed when played and packed (none when absent): the audio is never changed. */
  proc?: ProcessSettings;
}

export type SynthSettings = Omit<SynthSample, "id" | "name" | "pcm" | "proc">;

/** A change to a sample: its points, settings, name and processing (merged into what it has). */
export type SynthPatch = Partial<SynthSettings & { name: string }> & { proc?: Partial<ProcessSettings> };

/** Whether lo-fi fits a root: the OP-Z's root plays it back down, and stops at C8. */
export function lofiFitsRoot(baseFreq: number, lofi: LoFi): boolean {
  return baseFreq * lofiFactor(lofi) <= BASE_FREQ_MAX + 1e-6;
}

let counter = 0;

function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `syn-${Date.now().toString(36)}-${(counter++).toString(36)}`;
}

function padded(pcm: Int16Array<ArrayBuffer>): Int16Array<ArrayBuffer> {
  if (pcm.length >= MIN_REGION_FRAMES) return pcm;
  const out = new Int16Array(MIN_REGION_FRAMES);
  out.set(pcm);
  return out;
}

/** A sample as the OP-Z's sampler makes one: from the top, up to 6 s, no loop, unity gain, forward, C4. */
export function newSynthSample(name: string, pcm: Int16Array<ArrayBuffer>, id = newId()): SynthSample {
  const audio = padded(pcm);
  const end = Math.min(audio.length, SYNTH_MAX_FRAMES);
  return {
    id,
    name,
    pcm: audio,
    start: 0,
    end,
    loopIn: 0,
    loopOut: end,
    volume: VOLUME_UNITY,
    reverse: false,
    baseFreq: DEFAULT_BASE_FREQ,
  };
}

/** Whether the OP-Z loops it: loop in < loop out < end. */
export function synthLoops(s: Pick<SynthSample, "loopIn" | "loopOut" | "end">): boolean {
  return s.loopIn < s.loopOut && s.loopOut < s.end;
}

/**
 * Points kept in order inside the audio: start + 64 frames ≤ end ≤ start + 6 s once packed (lo-fi keeps one frame in
 * 2 or 4), loop in and out between them. The root stays where lo-fi can still play it back down.
 */
function clamped(s: SynthSample): SynthSample {
  const length = s.pcm.length;
  const scale = lofiFactor(processOf(s).lofi);
  const start = Math.max(0, Math.min(Math.round(s.start), length - MIN_REGION_FRAMES));
  const end = Math.max(
    start + MIN_REGION_FRAMES,
    Math.min(Math.round(s.end), length, start + SYNTH_MAX_FRAMES * scale),
  );
  const loopIn = Math.max(start, Math.min(Math.round(s.loopIn), end));
  const loopOut = Math.max(loopIn, Math.min(Math.round(s.loopOut), end));
  return {
    ...s,
    start,
    end,
    loopIn,
    loopOut,
    volume: clampVolume(s.volume),
    baseFreq: Math.min(clampBaseFreq(s.baseFreq), BASE_FREQ_MAX / scale),
  };
}

/**
 * Change its points, settings or processing, kept in order. A sample that doesn't loop keeps not looping when its end
 * moves. Lo-fi its root can't take is left as it was.
 */
export function updateSynth(s: SynthSample, patch: SynthPatch): SynthSample {
  const { proc: procPatch, ...rest } = patch;
  let proc = clampProcess({ ...processOf(s), ...procPatch });
  if (!lofiFitsRoot(rest.baseFreq ?? s.baseFreq, proc.lofi)) proc = { ...proc, lofi: processOf(s).lofi };
  const { proc: _old, ...plain } = s;
  const points = clamped({ ...plain, ...rest, proc });
  const next = isProcessed(proc, synthLoops(points)) ? points : clamped({ ...plain, ...rest });
  if (synthLoops(s) || patch.loopIn !== undefined || patch.loopOut !== undefined) return next;
  return { ...next, loopOut: next.end };
}

/** Loop on (the second half of the sample, short of its end) or off (loop out on the end, as the OP-Z's default). */
export function setSynthLoop(s: SynthSample, on: boolean): SynthSample {
  if (on === synthLoops(s)) return s;
  if (!on) return { ...s, loopOut: s.end };
  return clamped({ ...s, loopIn: s.start + Math.floor((s.end - s.start) / 2), loopOut: s.end - 1 });
}

/** Frames the pack holds: start to end, less under lo-fi. */
export function synthFrames(s: SynthSample): number {
  return renderedFrames(s.end - s.start, processOf(s));
}

/** The stretch from start to end rendered with its processing, as packed and heard. */
export function renderSynth(s: SynthSample) {
  return renderStretch(
    { pcm: s.pcm, start: s.start, end: s.end, loop: synthLoops(s) ? { loopIn: s.loopIn, loopOut: s.loopOut } : null },
    processOf(s),
  );
}

/** The sample as an OP-Z synth pack: start to end only, rendered, its points rebased (and lo-fi's root raised). */
export function packSynth(s: SynthSample): Uint8Array {
  const c = clamped(s);
  const { pcm, scale } = renderSynth(c);
  const at = (f: number) => Math.min(pcm.length, Math.round((f - c.start) / scale));
  const loops = synthLoops(c);
  const json = synthMetaJson({
    type: "sampler",
    name: c.name,
    start: 0,
    end: pcm.length,
    loopIn: at(c.loopIn),
    // a loop out on the end stays there, so a sample that doesn't loop keeps not looping
    loopOut: loops ? Math.min(at(c.loopOut), pcm.length - 1) : pcm.length,
    volume: c.volume,
    reverse: c.reverse,
    baseFreq: c.baseFreq * scale,
  });
  return encodeOpzAiff(pcm, json);
}

/** A synth sample from an OP-Z or OP-1 synth pack. Throws Op1MetaError for anything else. */
export function unpackSynth(file: AiffFile, fallbackName: string): SynthSample {
  if (file.op1 === null) throw new Op1MetaError("not an OP-Z pack (no op-1 metadata)");
  if (file.channels.length !== 1) throw new Op1MetaError("a stereo pack: the OP-Z plays mono packs only");
  const pcm = padded(toInt16(file.channels[0]!));
  const meta = parseOp1Meta(file.op1, pcm.length);
  if (meta.type !== "sampler") throw new Op1MetaError("a drum kit, not a synth sample");
  return clamped({
    id: newId(),
    name: meta.name && meta.name !== "user" ? meta.name : fallbackName,
    pcm,
    start: meta.start,
    end: meta.end,
    loopIn: meta.loopIn,
    loopOut: meta.loopOut,
    volume: meta.volume,
    reverse: meta.reverse,
    baseFreq: meta.baseFreq,
  });
}
