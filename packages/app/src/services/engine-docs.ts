/**
 * The engines page's model: which catalog entries it documents and how each reads, as teenage engineering's OP-Z
 * guide reads its own engines (reference § 24.1): P1 on the green dial, P2 on the blue, the knobs that differ from
 * the OS on their page and dial colour, and the 24 keys from the key table. Pure: no DOM.
 */

import {
  type CatalogEntry,
  type DocKnob,
  type DocParam,
  docKeyTable,
  type EngineGroup,
  type EngineStatus,
  engineGroup,
  PLUG_IDS,
  TRACKS,
} from "@op-zoo/core";

export type DialColour = "green" | "blue" | "yellow" | "red";
export type PageName = "sound" | "envelope" | "lfo" | "mix";

/** The OP-Z's pages of four dials, in dial order: green, blue, yellow, red (its MIDI CCs 1–16). */
const PAGES: Record<PageName, readonly string[]> = {
  sound: ["p1", "p2", "filter", "resonance"],
  envelope: ["attack", "decay", "sustain", "release"],
  lfo: ["lfo_depth", "lfo_speed", "lfo_target", "lfo_shape"],
  mix: ["fx1", "fx2", "pan", "level"],
};
const COLOURS: readonly DialColour[] = ["green", "blue", "yellow", "red"];

/** The pages a group's tracks have (dev/docs/host.md § Tape track: FX1/FX2 sound, LFO; tape sound, mix). */
const GROUP_PAGES: Record<EngineGroup, readonly PageName[]> = {
  synth: ["sound", "envelope", "lfo", "mix"],
  drum: ["sound", "envelope", "lfo", "mix"],
  fx: ["sound", "lfo"],
  "tape fx": ["sound", "mix"],
};

/** Each knob as the OP-Z names it. */
export const KNOB_LABELS: Record<DocKnob, string> = {
  filter: "filter",
  resonance: "resonance",
  attack: "attack",
  decay: "decay",
  sustain: "sustain",
  release: "release",
  lfo_depth: "lfo depth",
  lfo_speed: "lfo speed",
  lfo_target: "lfo target",
  lfo_shape: "lfo shape",
  fx1: "fx 1 send",
  fx2: "fx 2 send",
  pan: "pan",
  level: "level",
  portamento: "portamento",
  note_style: "note style",
};

export const GROUP_TITLES: Record<EngineGroup, string> = {
  synth: "synths",
  drum: "drums",
  fx: "fx",
  "tape fx": "tape fx",
};
const GROUP_ORDER: readonly EngineGroup[] = ["synth", "drum", "fx", "tape fx"];

export interface Zone {
  from: number;
  to: number;
  name: string;
}

export interface ParamView {
  /** The engine's name for the knob. */
  name: string;
  text: string;
  zones: Zone[];
}

export interface KnobView extends ParamView {
  knob: DocKnob;
  /** The OP-Z's own name for it. */
  label: string;
  /** Where it sits on this engine's track; null for portamento, note style, or a page the track lacks. */
  page: PageName | null;
  colour: DialColour | null;
}

export interface KeyView {
  /** 0–23: (note − 53) mod 24, F to E twice. */
  index: number;
  note: string;
  black: boolean;
  name: string;
}

export interface EngineDocView {
  name: string;
  group: EngineGroup;
  type: string;
  summary: string;
  /** The track labels it plays on. */
  tracks: string[];
  icon?: string;
  status?: EngineStatus;
  p1: ParamView;
  p2: ParamView;
  knobs: KnobView[];
  keys: KeyView[] | null;
}

const NOTES = ["F", "F♯", "G", "G♯", "A", "A♯", "B", "C", "C♯", "D", "D♯", "E"];

export function isReleasedId(plugId: number): boolean {
  return plugId >= PLUG_IDS.released.first && plugId <= PLUG_IDS.released.last;
}

/**
 * The entries the page documents: those with a doc block; released ones only, unless `preview` (the dev server, which
 * also shows engines in progress with their status).
 */
export function documented(entries: readonly CatalogEntry[], preview = false): CatalogEntry[] {
  return entries.filter((e) => e.manifest.doc && (preview || isReleasedId(e.manifest.plug.id)));
}

/** A knob's zones with their starts; none when its travel is not split. */
export function zonesOf(p: DocParam): Zone[] {
  if (!p.zones?.length) return [];
  let from = 0;
  return p.zones.map((z) => {
    const zone = { from, to: z.to, name: z.name };
    from = z.to + 1;
    return zone;
  });
}

/** Where a knob sits for an engine of `group`: its page and dial colour, or null when the track has no dial for it. */
export function knobPlace(knob: string, group: EngineGroup): { page: PageName; colour: DialColour } | null {
  for (const page of GROUP_PAGES[group]) {
    const i = PAGES[page].indexOf(knob);
    if (i >= 0) return { page, colour: COLOURS[i]! };
  }
  return null;
}

export function keyMap(entry: CatalogEntry): KeyView[] | null {
  const table = docKeyTable(entry.manifest);
  if (table?.rows.length !== 24) return null;
  return table.rows.map((name, index) => {
    const note = NOTES[index % 12]!;
    return { index, note, black: note.endsWith("♯"), name };
  });
}

export function tracksOf(trackmask: number): string[] {
  return TRACKS.filter((t) => t.slots && t.index < 11 && trackmask & (1 << t.index)).map((t) => t.label);
}

export function docView(entry: CatalogEntry): EngineDocView {
  const m = entry.manifest;
  const doc = m.doc!;
  const group = engineGroup(m);
  const param = (p: DocParam, name: string): ParamView => ({ name: p.name ?? name, text: p.text, zones: zonesOf(p) });
  const knobs = Object.entries(doc.knobs ?? {}).map(([k, p]): KnobView => {
    const knob = k as DocKnob;
    const place = knobPlace(knob, group);
    return {
      ...param(p!, KNOB_LABELS[knob]),
      knob,
      label: KNOB_LABELS[knob],
      page: place?.page ?? null,
      colour: place?.colour ?? null,
    };
  });
  const order = (k: KnobView) => {
    const pages = GROUP_PAGES[group];
    return k.page ? pages.indexOf(k.page) * 4 + PAGES[k.page].indexOf(k.knob) : 99;
  };
  knobs.sort((a, b) => order(a) - order(b));
  return {
    name: m.plug.name,
    group,
    type: doc.type,
    summary: m.summary,
    tracks: tracksOf(m.plug.trackmask),
    icon: entry.icon,
    status: entry.status,
    p1: param(doc.p1, m.plug.parameter_names[0]),
    p2: param(doc.p2, m.plug.parameter_names[1]),
    knobs,
    keys: keyMap(entry),
  };
}

/** The documented engines in the guide's sections: synths, drums, fx, tape fx (empty ones left out), by name. */
export function docSections(views: readonly EngineDocView[]): Array<{ group: EngineGroup; engines: EngineDocView[] }> {
  return GROUP_ORDER.map((group) => ({
    group,
    engines: views.filter((v) => v.group === group).sort((a, b) => a.name.localeCompare(b.name)),
  })).filter((s) => s.engines.length > 0);
}

/** The icon as a CSS mask: drawn in the ink colour whatever colours the file uses. */
export function iconMask(svg: string): string {
  return `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`;
}
