/**
 * A key or a synth sample as it is heard and packed: its processing rendered (`renderKey`, `renderSynth` in
 * @zoon/core) when it has any, else its stretch of the sound as is. Renders are cached per sound and settings, so a
 * key played again, or the editor's playhead, costs nothing. Lo-fi plays its slower copy back down: the pitch or the
 * root compensates, and the map takes the playhead back to the sound's frames. The waveforms draw the same renders
 * (`previewKey`, `previewSynth`), and `retune` has every voice sounding go on with its key's or sample's changed sound.
 */

import {
  type DrumKey,
  type DrumKit,
  isProcessed,
  lofiSemitones,
  PITCH_PER_SEMITONE,
  processOf,
  type Rendered,
  renderKey,
  renderSynth,
  type SynthSample,
  synthLoops,
} from "@zoon/core";
import { audition, type DrumSound, type SynthSound } from "./sample-audition.ts";

/** Renders kept per sound: the latest few settings each, enough for a kit's 24 keys on one sound. */
const KEEP = 32;
const cache = new WeakMap<Int16Array, Map<string, Rendered>>();

function cached(pcm: Int16Array, key: string, render: () => Rendered): Rendered {
  let byKey = cache.get(pcm);
  if (!byKey) {
    byKey = new Map();
    cache.set(pcm, byKey);
  }
  const hit = byKey.get(key);
  if (hit) {
    // the latest used last, so the oldest goes first
    byKey.delete(key);
    byKey.set(key, hit);
    return hit;
  }
  const out = render();
  byKey.set(key, out);
  if (byKey.size > KEEP) byKey.delete(byKey.keys().next().value!);
  return out;
}

function renderedKey(pcm: Int16Array, key: DrumKey): Rendered | null {
  const proc = processOf(key);
  if (!isProcessed(proc)) return null;
  return cached(pcm, `k:${key.start}:${key.end}:${JSON.stringify(proc)}`, () => renderKey(pcm, key));
}

function renderedSynth(s: SynthSample): Rendered | null {
  const proc = processOf(s);
  if (!isProcessed(proc, synthLoops(s))) return null;
  return cached(s.pcm, `s:${s.start}:${s.end}:${s.loopIn}:${s.loopOut}:${JSON.stringify(proc)}`, () => renderSynth(s));
}

/** A drum key's sound to play: its region, or its rendered copy at its compensated pitch. */
export function heardKey(pcm: Int16Array, key: DrumKey): DrumSound {
  const r = renderedKey(pcm, key);
  if (!r) return { pcm, ...key };
  const proc = processOf(key);
  return {
    ...key,
    pcm: r.pcm,
    start: 0,
    end: r.pcm.length,
    pitch: key.pitch - lofiSemitones(proc.lofi) * PITCH_PER_SEMITONE,
    map: { origin: key.start, scale: r.scale },
  };
}

/** A synth sample's sound to play: its stretch, or its rendered copy, its loop and root rescaled. */
export function heardSynth(s: SynthSample): SynthSound {
  const r = renderedSynth(s);
  if (!r) return s;
  const at = (f: number) => Math.min(r.pcm.length, Math.round((f - s.start) / r.scale));
  return {
    ...s,
    pcm: r.pcm,
    start: 0,
    end: r.pcm.length,
    loopIn: at(s.loopIn),
    loopOut: synthLoops(s) ? Math.min(at(s.loopOut), r.pcm.length - 1) : r.pcm.length,
    baseFreq: s.baseFreq * r.scale,
    map: { origin: s.start, scale: r.scale },
  };
}

const previews = new WeakMap<Rendered, Int16Array>();

/** The sound with `[start, end)` as rendered: lo-fi drawn back at the sound's rate (between its frames, a line). */
function preview(pcm: Int16Array, r: Rendered, start: number, end: number): Int16Array {
  const hit = previews.get(r);
  if (hit) return hit;
  const out = pcm.slice();
  const last = r.pcm.length - 1;
  for (let f = start; f < Math.min(end, out.length); f++) {
    const at = (f - start) / r.scale;
    const i = Math.min(last, Math.floor(at));
    const j = Math.min(last, i + 1);
    out[f] = Math.round(r.pcm[i]! + (r.pcm[j]! - r.pcm[i]!) * (at - i));
  }
  previews.set(r, out);
  return out;
}

/** A key's sound as a waveform draws it: its region as it plays, the rest as it is. The sound itself when unprocessed. */
export function previewKey(pcm: Int16Array, key: DrumKey): Int16Array {
  const r = renderedKey(pcm, key);
  return r ? preview(pcm, r, key.start, key.end) : pcm;
}

/** A synth sample's sound as a waveform draws it: start to end as it plays, the rest as it is. */
export function previewSynth(s: SynthSample): Int16Array {
  const r = renderedSynth(s);
  return r ? preview(s.pcm, r, s.start, s.end) : s.pcm;
}

/** Every key or synth sample sounding goes on with its sound as it is now: a setting changed while it played. */
export function retune(kit: DrumKit, synths: readonly SynthSample[]): void {
  for (const id of audition.playing) {
    const [kind, a, b] = id.split(":");
    if (kind === "drum") {
      const key = kit.keys[Number(a)];
      const src = key ? kit.sources.find((x) => x.id === key.source) : undefined;
      if (key && src) audition.updateDrum(id, heardKey(src.pcm, key));
    } else if (kind === "synth") {
      const x = synths.find((y) => y.id === a);
      if (x) audition.updateSynth(id, heardSynth(x), Number(b));
    }
  }
}
