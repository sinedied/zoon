/**
 * Names for what the OP-Z shows on any track: the plug it plays (zoon's engines by their manifest, TE's by
 * `TE_SOUNDS`, samples by their pack) and its 18 bytes as the dials' pages show them. TE's words by default (its app:
 * sound, envelope, LFO or arp, mix, a drum's envelope as start, attack, hold, decay), a zoon engine's own where its
 * `doc` gives a knob another job or splits it in zones (supasaw's pan is its stereo width). Pure: no DOM.
 */

import type { DocKnob, DocParam, EngineManifest } from "../engine/manifest.ts";
import type { PatternTrackRecord } from "../formats/pattern.ts";
import type { DevicePlug } from "../formats/settings.ts";
import { tePack, teSound } from "../tesounds.ts";
import {
  arpParam,
  clampByte,
  formatArpRange,
  formatFdnDecay,
  formatFdnTone,
  formatFxTiming,
  P,
  paramView,
} from "./params.ts";

export type TrackKindName = "drum" | "synth" | "fx" | "tape" | "master" | "control";

export function trackKind(track: number): TrackKindName {
  if (track < 4) return "drum";
  if (track < 8) return "synth";
  if (track < 10) return "fx";
  if (track === 10) return "tape";
  if (track === 11) return "master";
  return "control";
}

export interface PlugInfo {
  /** 0: no plug. */
  id: number;
  /** What to call it: "supasaw", "analog", "te-kicks", "my-kit". */
  name: string;
  source: "zoon" | "te" | "sample" | "none" | "unknown";
  /** The engine file's stem ("supasaw", "analoga"), when known. */
  engine: string | null;
  /** Its type line ("seven-saw supersaw", "saw, sub, noise with filter envelope"). */
  type: string | null;
  /** P1 and P2's names. */
  labels: readonly [string, string];
  manifest: EngineManifest | null;
  p1Bipolar: boolean;
  p2Bipolar: boolean;
}

export interface NamingContext {
  /** The OP-Z's plugs (settings/plugs.json): a plug id's engine and samples. */
  plugs?: readonly DevicePlug[];
  /** zoon's engines (the catalog's manifests). */
  engines?: readonly EngineManifest[];
}

const GENERIC: readonly [string, string] = ["param 1", "param 2"];

function stem(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.(engine|aif)$/i, "");
}

function zoonPlug(m: EngineManifest, id: number): PlugInfo {
  return {
    id,
    name: m.name,
    source: "zoon",
    engine: m.name,
    type: m.doc?.type ?? m.summary,
    labels: m.plug.parameter_names,
    manifest: m,
    p1Bipolar: (m.plug.flags & 0x08) !== 0,
    p2Bipolar: (m.plug.flags & 0x10) !== 0,
  };
}

/** What plug `id` is, from zoon's engines first, then the OP-Z's plug list and TE's sounds. */
export function describePlug(id: number, ctx: NamingContext = {}): PlugInfo {
  if (!id) {
    return {
      id: 0,
      name: "empty",
      source: "none",
      engine: null,
      type: null,
      labels: GENERIC,
      manifest: null,
      p1Bipolar: false,
      p2Bipolar: false,
    };
  }
  const zoon = ctx.engines?.find((m) => m.plug.id === id);
  if (zoon) return zoonPlug(zoon, id);
  const device = ctx.plugs?.find((p) => p.id === id);
  const engine = device ? stem(device.engine) : null;
  const byName = engine ? ctx.engines?.find((m) => m.name === engine) : undefined;
  if (byName) return zoonPlug(byName, id);
  const flags = device?.flags ?? 0;
  const te = engine ? teSound(engine) : undefined;
  const base = {
    id,
    engine,
    manifest: null,
    p1Bipolar: (flags & 0x08) !== 0,
    p2Bipolar: (flags & 0x10) !== 0,
  };
  if (device?.samples) {
    const pack = tePack(device.samples);
    return {
      ...base,
      name: pack?.name ?? stem(device.samples),
      source: pack ? "te" : "sample",
      type: te?.type ?? null,
      labels: te?.labels ?? GENERIC,
    };
  }
  if (te) return { ...base, name: te.name, source: "te", type: te.type, labels: te.labels };
  return { ...base, name: engine ?? `plug ${id}`, source: "unknown", type: null, labels: GENERIC };
}

export interface KnobView {
  /** The parameter byte (0–17), or null for a track setting (note length, quantize, FX timing). */
  index: number | null;
  label: string;
  /** A second line: the FX1/FX2 plug a send goes to. */
  sublabel?: string;
  /** 0–255. */
  value: number;
  display: string;
  bipolar: boolean;
  /** A zoon engine gives this knob its own name or zones. */
  custom: boolean;
  /** The zone the value is in, on a knob split in zones. */
  zone?: string;
  /** The engine's one line about it. */
  text?: string;
  /** The value comes from the held step's lock. */
  locked: boolean;
  /** Does nothing with this plug. */
  inert: boolean;
}

export type PageKey = "sound" | "envelope" | "lfo" | "arp" | "mix" | "track";

export interface PageView {
  key: PageKey;
  /** TE's word for it ("main", "env", "lfo", "arp", "amp", "track"). */
  title: string;
  knobs: KnobView[];
}

export interface TrackView {
  track: number;
  plug: PlugInfo;
  /** The 18 bytes. */
  bytes: readonly number[];
  locked?: readonly boolean[];
  /** The track record (note length, quantize, FX timing): the track page. */
  record?: PatternTrackRecord | null;
  /** FX1's and FX2's plug names: the sends' second line. */
  fx?: readonly [string, string];
}

/** The byte a doc knob describes (opzsim's names). */
const DOC_KEYS: Readonly<Record<number, DocKnob>> = {
  2: "attack",
  3: "decay",
  4: "sustain",
  5: "release",
  6: "fx1",
  7: "fx2",
  8: "filter",
  9: "resonance",
  10: "pan",
  11: "level",
  12: "portamento",
  13: "lfo_depth",
  14: "lfo_speed",
  15: "lfo_target",
  16: "lfo_shape",
  17: "note_style",
};

const SAHD = ["start", "attack", "hold", "decay"];
const ADSR = ["attack", "decay", "sustain", "release"];
const LFO = ["depth", "speed", "target", "shape"];
const ARP = ["speed", "pattern", "style", "range"];
const NOTE_LENGTHS = ["1/64", "1/64", "1/32", "1/16", "1/8", "1/4", "1/2", "1"];

function zoneOf(doc: DocParam | undefined, byte: number): string | undefined {
  return doc?.zones?.find((z) => byte <= z.to)?.name;
}

/** What a zoon engine's doc says about byte `index` (false: unused, undefined: nothing). */
export function knobDoc(view: TrackView, index: number): DocParam | false | undefined {
  const doc = view.plug.manifest?.doc;
  if (!doc) return undefined;
  if (index === P.p1) return doc.p1;
  if (index === P.p2) return doc.p2;
  const key = DOC_KEYS[index];
  return key ? doc.knobs?.[key] : undefined;
}

/** The module (I/O) and motion tracks' four pages, in TE's app's order (`Utils.param_order`). */
const IO_ORDER = [0, 1, 8, 9, 2, 3, 4, 5, 13, 14, 15, 16, 6, 7, 10, 11];
/** TE's app's labels on the module track (its I/O panel): its own words, generic but for the LFO and levels. */
const MODULE_LABELS: Readonly<Record<number, string>> = {
  0: "p1",
  1: "p2",
  8: "filter",
  9: "res",
  2: "p5",
  3: "p6",
  4: "p7",
  5: "p8",
};
export const MODULE_TRACK = 13;
export const MOTION_TRACK = 15;

/** The OS's label for a byte on this kind of track (before a zoon engine renames it). */
function defaultLabel(view: TrackView, index: number): string {
  const kind = trackKind(view.track);
  if (view.track === MOTION_TRACK) return String(IO_ORDER.indexOf(index) + 1);
  if (view.track === MODULE_TRACK && MODULE_LABELS[index]) return MODULE_LABELS[index]!;
  if (index === P.p1 || index === P.p2) return view.plug.labels[index] || GENERIC[index]!;
  if (index >= P.attack && index <= P.release) return (kind === "drum" ? SAHD : ADSR)[index - P.attack]!;
  if (index >= P.lfoDepth && index <= P.lfoShape) return (view.track === 6 ? ARP : LFO)[index - P.lfoDepth]!;
  if (index === P.noteStyle && kind === "master") return "style";
  return paramView(index, { fx: kind === "fx", drum: kind === "drum", tape: kind === "tape" }).label;
}

/** How the OS reads a byte on this track. */
function defaultDisplay(view: TrackView, index: number, byte: number): { display: string; bipolar: boolean } {
  const kind = trackKind(view.track);
  if (view.track === 6 && index >= P.lfoDepth && index <= P.lfoShape) {
    const e = arpParam(index);
    return { display: e ? e.options[e.index(byte)]! : formatArpRange(byte), bipolar: false };
  }
  if (view.plug.engine === "fdnreverb" && (index === P.p1 || index === P.p2)) {
    return { display: index === P.p1 ? formatFdnDecay(byte) : formatFdnTone(byte), bipolar: false };
  }
  // the sequencer reads the master's style in thirds: latch below 86, free above (dev/docs/host.md § Master)
  if (index === P.noteStyle && kind === "master") return { display: byte >= 86 ? "free" : "latch", bipolar: false };
  const v = paramView(index, {
    fx: kind === "fx",
    drum: kind === "drum",
    tape: kind === "tape",
    p1Bipolar: view.plug.p1Bipolar,
    p2Bipolar: view.plug.p2Bipolar,
  });
  return { display: v.format(byte), bipolar: v.bipolar };
}

/** One byte of the track as its dial shows it. */
export function knobView(view: TrackView, index: number): KnobView {
  const value = clampByte(view.bytes[index] ?? 0);
  const doc = knobDoc(view, index);
  const own = doc || undefined;
  const label = own?.name || defaultLabel(view, index);
  const renamed = !!own?.name && own.name !== defaultLabel(view, index) && index > P.p2;
  const base = defaultDisplay(view, index, value);
  const zone = zoneOf(own, value);
  const knob: KnobView = {
    index,
    label,
    value,
    display: renamed ? String(value) : base.display,
    bipolar: renamed ? false : base.bipolar,
    custom: !!doc,
    locked: view.locked?.[index] ?? false,
    inert: doc === false,
  };
  if (zone) knob.zone = zone;
  if (own?.text) knob.text = own.text;
  if (index === P.fx1 && view.fx) knob.sublabel = view.fx[0];
  if (index === P.fx2 && view.fx) knob.sublabel = view.fx[1];
  return knob;
}

function setting(label: string, value: number, display: string): KnobView {
  return { index: null, label, value, display, bipolar: false, custom: false, locked: false, inert: false };
}

/** The track page (track held): note length, note style, quantize, portamento, FX timing first on FX1 and FX2. */
function trackPage(view: TrackView): KnobView[] {
  const kind = trackKind(view.track);
  const r = view.record;
  const length = r
    ? setting("note", r.noteLength, r.noteLength > 250 ? "drone" : NOTE_LENGTHS[r.noteLength >> 5]!)
    : null;
  const quantize = r ? setting("quantize", r.quantize, `${Math.round((r.quantize * 100) / 255)}%`) : null;
  const timing = r ? setting("timing", r.timing, formatFxTiming(r.timing)) : null;
  const first = kind === "fx" ? timing : length;
  return [first, knobView(view, P.noteStyle), quantize, knobView(view, P.portamento)].filter(
    (k): k is KnobView => k !== null,
  );
}

/** The dials' pages of a track, in the OS's order (dev/docs/host.md § Pages), then the track page. */
export function trackPages(view: TrackView): PageView[] {
  const kind = trackKind(view.track);
  const page = (key: PageKey, title: string, indices: readonly number[]): PageView => ({
    key,
    title,
    knobs: indices.map((i) => knobView(view, i)),
  });
  const sound = page("sound", "main", [P.p1, P.p2, P.filter, P.resonance]);
  const envelope = page("envelope", "env", [P.attack, P.decay, P.sustain, P.release]);
  const lfo = view.track === 6 ? page("arp", "arp", [13, 14, 15, 16]) : page("lfo", "lfo", [13, 14, 15, 16]);
  const mix = page("mix", "amp", [P.fx1, P.fx2, P.pan, P.level]);
  const track: PageView = { key: "track", title: "track", knobs: trackPage(view) };
  switch (kind) {
    case "drum":
    case "synth":
      return [sound, envelope, lfo, mix, track];
    case "fx":
      return [sound, lfo, track];
    case "tape":
      return [sound, mix, track];
    case "master":
      return [sound, track];
    default:
      if (view.track !== MODULE_TRACK && view.track !== MOTION_TRACK) return [];
      // TE's I/O panel: the same four pages, its own titles
      return [
        { ...sound, title: "params" },
        { ...envelope, title: "params 2" },
        { ...lfo, title: "lfo" },
        { ...mix, title: "levels" },
        track,
      ];
  }
}

/** The page the OP-Z shows for dial page `page` (0–3) of a track: its pages wrap where it has fewer. */
export function pageFor(view: TrackView, page: number): PageView | null {
  const pages = trackPages(view).filter((p) => p.key !== "track");
  if (!pages.length) return null;
  return pages[Math.max(0, page) % pages.length]!;
}

/** All 18 bytes, named, in index order (the debug table, the CLI). */
export function allKnobs(view: TrackView): KnobView[] {
  return Array.from({ length: 18 }, (_, i) => knobView(view, i));
}
