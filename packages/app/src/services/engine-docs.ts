/**
 * The engines page's model: which catalog entries it documents and how each reads, as teenage engineering's OP-Z
 * guide reads its own engines (reference § 24.1): P1 on the green dial, P2 on the blue, the knobs that differ from
 * the OS on their page and dial colour, and the 24 keys from the key table. Pure: no DOM.
 */

import {
  type CatalogEntry,
  type DocKnob,
  type DocParam,
  docKeyNames,
  type EngineGroup,
  type EngineStatus,
  engineGroup,
} from "@zoon/core";

export type DialColour = "green" | "blue" | "yellow" | "red";
export type PageName = "sound" | "envelope" | "lfo" | "mix" | "track";

/**
 * The OP-Z's pages of four dials, in dial order: green, blue, yellow, red (its MIDI CCs 1–16); track: the dials
 * turned while track is held (guide § 5.2: note length, note style, quantize, portamento).
 */
const PAGES: Record<PageName, readonly string[]> = {
  sound: ["p1", "p2", "filter", "resonance"],
  envelope: ["attack", "decay", "sustain", "release"],
  lfo: ["lfo_depth", "lfo_speed", "lfo_target", "lfo_shape"],
  mix: ["fx1", "fx2", "pan", "level"],
  track: ["note_length", "note_style", "quantize", "portamento"],
};
const COLOURS: readonly DialColour[] = ["green", "blue", "yellow", "red"];

/**
 * The pages a group's tracks have (dev/docs/host.md § Tape track: FX1/FX2 sound, LFO; tape sound, mix, hold track;
 * master sound only: P1, P2 = the OS's drive, filter, resonance).
 */
const GROUP_PAGES: Record<EngineGroup, readonly PageName[]> = {
  synth: ["sound", "envelope", "lfo", "mix", "track"],
  drum: ["sound", "envelope", "lfo", "mix", "track"],
  fx: ["sound", "lfo"],
  "tape fx": ["sound", "mix", "track"],
  "master fx": ["sound"],
};

/** Note style's modes on the hold-track page, each lighting the dial's LED in its colour (guide § 5.2). */
const DRUM_MODES: readonly Zone[] = [
  { from: 0, to: 63, name: "retrig", colour: "green" },
  { from: 64, to: 127, name: "mono", colour: "blue" },
  { from: 128, to: 191, name: "gate", colour: "yellow" },
  { from: 192, to: 255, name: "loop", colour: "red" },
];
/** The tape's three, in thirds as its LED shows them (no loop on the tape). */
const TAPE_MODES: readonly Zone[] = [
  { from: 0, to: 85, name: "retrig", colour: "green" },
  { from: 86, to: 170, name: "mono", colour: "blue" },
  { from: 171, to: 255, name: "gate", colour: "yellow" },
];
const MODES: Partial<Record<EngineGroup, readonly Zone[]>> = {
  synth: [
    { from: 0, to: 85, name: "poly", colour: "green" },
    { from: 86, to: 170, name: "mono", colour: "blue" },
    { from: 171, to: 255, name: "legato", colour: "yellow" },
  ],
  drum: DRUM_MODES,
  "tape fx": TAPE_MODES,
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

/** A knob's label on a group's track: the tape's red hold-track dial is its dry level. */
export function knobLabel(knob: DocKnob, group: EngineGroup): string {
  return knob === "portamento" && group === "tape fx" ? "dry level" : KNOB_LABELS[knob];
}

export const GROUP_TITLES: Record<EngineGroup, string> = {
  synth: "synths",
  drum: "drums",
  fx: "fx",
  "tape fx": "tape fx",
  "master fx": "master fx",
};
const GROUP_ORDER: readonly EngineGroup[] = ["synth", "drum", "fx", "tape fx", "master fx"];

export interface Zone {
  from: number;
  to: number;
  name: string;
  /** A play mode's dial LED colour; such a zone shows no range. */
  colour?: DialColour;
}

export interface ParamView {
  /** The engine's name for the knob. */
  name: string;
  text: string;
  zones: Zone[];
}

export interface KnobView extends ParamView {
  /** The OP-Z's own name for it: p1, p2 or the knob's label. */
  label: string;
  /** Its dial on its page; null when the track has no dial for it. */
  colour: DialColour | null;
}

/** One of the track's pages and the knobs the engine changes on it, in dial order. */
export interface PageView {
  /** null: the knobs the track has no dial for (a page it lacks). */
  page: PageName | null;
  knobs: KnobView[];
}

export interface KeyView {
  /** 0–23: (note − 53) mod 24, F to E twice. */
  index: number;
  note: string;
  black: boolean;
  /** A black key's number as the OP-Z prints it: 1 to 9, then 0. */
  digit?: string;
  name: string;
}

/** What the keys set, what they do and the 24 keys. */
export interface KeyMapView {
  name?: string;
  text?: string;
  keys: KeyView[];
}

/** A table's header: a knob's shows its dial. */
export interface NoteColumn {
  name: string;
  colour: DialColour | null;
}

export interface NoteRow {
  /** The key the row is (a note whose rows are the keys). */
  key?: KeyView;
  cells: string[];
}

/** A page folded until its title is pressed: a paragraph and a table. */
export interface NoteView {
  title: string;
  text?: string;
  /** The header of the keys' column (the key map's name), for rows that are keys. */
  keyHeader?: string;
  columns: NoteColumn[];
  rows: NoteRow[];
}

export interface EngineDocView {
  name: string;
  group: EngineGroup;
  type: string;
  summary: string;
  icon?: string;
  status?: EngineStatus;
  /** Its row's place in the status table: its place in its section. */
  order?: number;
  /** A community engine (zoon-community), and who made it (a GitHub handle). */
  community?: boolean;
  author?: string;
  /** null: the engine doesn't use the knob (an empty dial, no row). */
  p1: ParamView | null;
  p2: ParamView | null;
  /** The track's pages in device order, P1 and P2 first on sound, then the knobs with no dial; empty ones left out. */
  pages: PageView[];
  keys: KeyMapView | null;
  notes: NoteView[];
}

const NOTES = ["F", "F♯", "G", "G♯", "A", "A♯", "B", "C", "C♯", "D", "D♯", "E"];

/**
 * The entries the page documents: those with a doc block; released ones only (their status row), unless `preview`
 * (the dev server, which also shows engines in progress with their status).
 */
export function documented(entries: readonly CatalogEntry[], preview = false): CatalogEntry[] {
  return entries.filter((e) => e.manifest.doc && (preview || e.status === "released"));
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
  let blacks = 0;
  return (
    docKeyNames(entry.manifest)?.map((name, index) => {
      const note = NOTES[index % 12]!;
      if (!note.endsWith("♯")) return { index, note, black: false, name };
      return { index, note, black: true, digit: String(++blacks % 10), name };
    }) ?? null
  );
}

export function docView(entry: CatalogEntry): EngineDocView {
  const m = entry.manifest;
  const doc = m.doc!;
  const group = engineGroup(m);
  const param = (p: DocParam, name: string): ParamView => ({ name: p.name ?? name, text: p.text, zones: zonesOf(p) });
  const p1 = doc.p1 ? param(doc.p1, m.plug.parameter_names[0]) : null;
  const p2 = doc.p2 ? param(doc.p2, m.plug.parameter_names[1]) : null;
  const placed = [
    ...(p1 ? [{ knob: "p1", label: "p1", view: p1 }] : []),
    ...(p2 ? [{ knob: "p2", label: "p2", view: p2 }] : []),
    ...Object.entries(doc.knobs ?? {}).map(([k, p]) => ({
      knob: k,
      label: knobLabel(k as DocKnob, group),
      view: param(p!, knobLabel(k as DocKnob, group)),
    })),
  ].map(({ knob, label, view: v }) => {
    const place = knobPlace(knob, group);
    const modes = knob === "note_style" && place ? MODES[group] : undefined;
    const view = modes ? { ...v, zones: [...modes] } : v;
    // a dial's place on its page; the knobs with no dial in the guide's knob order
    const at = place ? PAGES[place.page].indexOf(knob) : Object.keys(KNOB_LABELS).indexOf(knob);
    return { page: place?.page ?? null, at, view: { ...view, label, colour: place?.colour ?? null } };
  });
  const pages = [...GROUP_PAGES[group], null]
    .map((page) => ({
      page,
      knobs: placed
        .filter((k) => k.page === page)
        .sort((a, b) => a.at - b.at)
        .map((k) => k.view),
    }))
    .filter((p) => p.knobs.length > 0);
  const keys = keyMap(entry);
  const notes = (doc.notes ?? []).map((n): NoteView => {
    const byKey = n.keys === true && keys !== null;
    return {
      title: n.title,
      text: n.text,
      keyHeader: byKey ? (doc.keys ? doc.keys.name : "key") : undefined,
      columns: (n.columns ?? []).map((name) => ({ name, colour: knobPlace(name, group)?.colour ?? null })),
      rows: (n.rows ?? []).map((cells, i) => (byKey && keys[i] ? { key: keys[i], cells } : { cells })),
    };
  });
  return {
    name: m.plug.name,
    group,
    type: doc.type,
    summary: m.summary,
    icon: entry.icon,
    status: entry.status,
    order: entry.order,
    ...(entry.community ? { community: true } : {}),
    ...(m.author ? { author: m.author } : {}),
    p1,
    p2,
    pages,
    keys: keys && { name: doc.keys ? doc.keys.name : undefined, text: doc.keys ? doc.keys.text : undefined, keys },
    notes,
  };
}

/**
 * The documented engines in the guide's sections: synths, drums, fx, tape fx, master fx (empty ones left out), each in the status
 * table's order, the engines without a row last by name.
 */
export function docSections(views: readonly EngineDocView[]): Array<{ group: EngineGroup; engines: EngineDocView[] }> {
  const place = (v: EngineDocView) => v.order ?? Number.POSITIVE_INFINITY;
  return GROUP_ORDER.map((group) => ({
    group,
    engines: views.filter((v) => v.group === group).sort((a, b) => place(a) - place(b) || a.name.localeCompare(b.name)),
  })).filter((s) => s.engines.length > 0);
}

/** The icon as a CSS mask: drawn in the ink colour whatever colours the file uses. */
export function iconMask(svg: string): string {
  return `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`;
}
