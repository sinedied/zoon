/**
 * The lab's state: one store for what the page shows, and what is kept per engine in localStorage (track,
 * parameter bytes per track, FX tracks, tweaks, tables, octave) plus tweak snapshots. The persistence helpers take a Storage
 * so tests can pass their own.
 */

import { LOOP_GAIN_MAX, LOOP_GAIN_MIN } from "@zoon/app/audio/loop.ts";
import { Store } from "@zoon/app/state/store.ts";
import { clampOctave } from "@zoon/core/play/keys.ts";
import {
  clampByte,
  DEFAULT_FX_MODELS,
  DEFAULT_FX_TIMINGS,
  DEFAULT_MIXER,
  type FxChoice,
  modelBytes,
  NUM_PARAMS,
  TRACK,
  validFxChoice,
} from "@zoon/core/play/params.ts";
import { DEFAULT_TAPE_KEY, patternSteps, sameSteps } from "@zoon/core/play/tape.ts";
import type { ChainSettings } from "./audio/messages.ts";
import type { BuildResult, EngineInfo } from "./model/engines.ts";
import { GROOVE, isLoopName } from "./model/loops.ts";
import type { MidiStatus } from "./model/midi.ts";
import { defaultTables, type TableValues } from "./model/tables.ts";
import { defaultTweaks, normaliseSnapshots, type Snapshot, type TweakValues } from "./model/tweaks.ts";

export type AudioStatus = "off" | "starting" | "on" | "error";

export interface LoadedEngine {
  ok: boolean;
  error?: string;
  /** The engine trapped while loading: shown as a crash, not a refusal. */
  crashed?: boolean;
  isFx: boolean;
  voices: number;
  /** The buffer the zoon effects on FX1 and FX2 asked for (bytes), −1 for a model. */
  fxMem?: [number, number];
}

/** What plays into an effect under test: a synth engine of engines/ on the lead track, or the loop. */
export interface SourceSettings {
  kind: "engine" | "loop";
  /** The synth (engines/…); null: the first synth there is. */
  engineId: string | null;
  /** The loop's gain trim in dB, LOOP_GAIN_MIN…LOOP_GAIN_MAX (0: the groove or file as it is). */
  loopGain: number;
  /** The loop picked: "groove" or a file of packages/lab/loops/; null: the folder's first file, else the groove. */
  loop: string | null;
}

/** The output's viewers. */
export const VIEWERS = ["scope", "spectrum", "envelopes", "meters"] as const;
export type Viewer = (typeof VIEWERS)[number];

/** The output: in its folding section or docked at the bottom of the window, and which viewers show. */
export interface OutputSettings {
  docked: boolean;
  viewers: Record<Viewer, boolean>;
}

export interface LabState {
  engines: EngineInfo[];
  engineId: string | null;
  track: number;
  /** Bytes of every track the page has touched: the engine track, FX1 (8), FX2 (9), master (11). */
  bytes: Record<number, number[]>;
  tweaks: TweakValues;
  /** The tables' values (plug.json "tables"), edited live. */
  tables: TableValues;
  /** The row each table shows, by table name (a "key" table follows the drum key played). */
  tableRows: Record<string, number>;
  octave: number;
  velocity: number;
  /** Notes held, any source (keys, computer keyboard, MIDI). */
  held: number[];
  bend: number;
  /** An effect under test's source. */
  source: SourceSettings;
  /**
   * The loop: started or not; the sound file playing instead of the groove (its name, null: the groove); the file
   * dropped or chosen on the page (its name, this visit only) and whether it is the one playing.
   */
  loop: { playing: boolean; file: string | null; dropped: string | null; playsDropped: boolean };
  /** The loop files of packages/lab/loops/, in the picker's order. */
  loops: string[];
  /** The sample the engine plays (engines that call getSample): its file, length and whether it was cut at 6 s. */
  sample: { name: string; seconds: number; cut: boolean } | null;
  /** A genome engine's specimen (plug.json "genome"): its 64 hex digits and where it comes from (an OP-Z's serial
   * number, a random draw, hex pasted). Null: the engine's own reference genome. */
  genome: { hex: string; from: "random" | "serial" | "hex"; serial?: string } | null;
  output: OutputSettings;
  build: BuildResult | null;
  building: boolean;
  audio: AudioStatus;
  audioMessage: string;
  loaded: LoadedEngine | null;
  crash: string | null;
  /**
   * The lab's own error in the worklet (not a trap): the module was loaded again with the current sound, unless
   * that kept failing (`stopped`).
   */
  labError: { message: string; stopped: boolean } | null;
  abiLog: string;
  snapshots: Snapshot[];
  /** MIDI: every input is listened to (asked for at load). */
  midi: { status: MidiStatus; inputs: string[]; omni: boolean };
  /**
   * The OS chain after the engine: always on (the plug flags come from plug.json). FX1 and FX2 run TE's effects or
   * zoon effects of engines/ (their ids): the page resolves them into ChainSettings' models and linked engines.
   */
  chain: Omit<ChainSettings, "plugFlags" | "on" | "fxModels" | "fxEngines"> & { fxModels: [FxChoice, FxChoice] };
  /** Which of the page's folding sections are open. */
  sections: Sections;
  /** What the host model's probe renders found against the engine contract (opzsim's warnings). */
  contract: string[];
  /** A short message for the status line. */
  notice: string;
  /** The tape's 16-step grid in the lab: a tape key (0–23, `(note − 53) mod 24`) per step, −1 none. */
  tapeSteps: number[];
  /** The tape key last tapped: what a grid step takes when clicked. */
  tapeKey: number;
  /** Presets: clicking a preset key writes the current sound over it (off again on engine change). */
  presetWrite: boolean;
  /** The preset of the track's slot last loaded or written (its index), until a knob changes the sound. */
  presetCurrent: number | null;
  /** A short confirmation shown for a moment (`at` tells two equal messages apart). */
  toast: { text: string; at: number } | null;
}

export const SECTIONS = ["tweaks", "tables", "sample", "genome", "presets", "fx", "synth", "global", "output"] as const;
export type Sections = Record<(typeof SECTIONS)[number], boolean>;

export const TEMPO_MIN = 40;
export const TEMPO_MAX = 240;

export function defaultSections(): Sections {
  return {
    tweaks: true,
    tables: true,
    sample: true,
    genome: true,
    presets: false,
    fx: false,
    synth: true,
    global: false,
    output: true,
  };
}

export function defaultOutput(): OutputSettings {
  return { docked: false, viewers: { scope: true, spectrum: true, envelopes: false, meters: true } };
}

export function defaultChain(): LabState["chain"] {
  return {
    tempo: 120,
    fxTiming: [...DEFAULT_FX_TIMINGS],
    fxModels: [...DEFAULT_FX_MODELS],
    mixer: [...DEFAULT_MIXER],
    playing: true,
  };
}

export function initialState(): LabState {
  return {
    engines: [],
    engineId: null,
    track: TRACK.lead,
    bytes: {
      [TRACK.fx1]: modelBytes(TRACK.fx1),
      [TRACK.fx2]: modelBytes(TRACK.fx2),
      [TRACK.master]: modelBytes(TRACK.master),
    },
    tweaks: {},
    tables: {},
    tableRows: {},
    octave: 0,
    velocity: 100,
    held: [],
    bend: 0,
    source: { kind: "engine", engineId: null, loopGain: 0, loop: null },
    loop: { playing: false, file: null, dropped: null, playsDropped: false },
    sample: null,
    genome: null,
    loops: [],
    output: defaultOutput(),
    build: null,
    building: false,
    audio: "off",
    audioMessage: "",
    loaded: null,
    crash: null,
    labError: null,
    abiLog: "",
    snapshots: [],
    midi: { status: "off", inputs: [], omni: false },
    chain: defaultChain(),
    sections: defaultSections(),
    contract: [],
    notice: "",
    presetWrite: false,
    presetCurrent: null,
    toast: null,
    tapeSteps: patternSteps(),
    tapeKey: DEFAULT_TAPE_KEY,
  };
}

/**
 * The grid every tape effect started with before plug.json had a "pattern" (gater's trance gate): one kept in this
 * browser takes the engine's pattern instead.
 */
export const LEGACY_TAPE_STEPS: readonly number[] = [12, 12, 0, 11, 12, 12, 0, 11, 12, 12, 0, 11, 12, 12, 0, 11];

/** The grid an engine opens with: the one kept for it, unless that is the old built-in one; else its pattern. */
export function startTapeSteps(kept: readonly number[] | undefined, pattern: readonly number[]): number[] {
  return kept && !sameSteps(kept, LEGACY_TAPE_STEPS) ? [...kept] : [...pattern];
}

export const store = new Store<LabState>(initialState());

/* ---- persistence --------------------------------------------------------------------------------------------- */

const KEY = "zoon-lab:v2";
const SNAP_KEY = (engine: string) => `zoon-lab:snapshots:${engine}`;
/** What the lab kept when it was called the bench. */
const OLD_PREFIX = "zoon-bench:";
const PREFIX = "zoon-lab:";

/**
 * Copy what the bench kept (its settings and snapshots, `zoon-bench:*`) to the lab's keys, once: only when the lab has
 * kept nothing yet. The old keys stay.
 */
export function migrateStorage(storage: Storage | undefined = globalThis.localStorage): void {
  try {
    if (!storage || storage.getItem(KEY) !== null) return;
    const old: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k?.startsWith(OLD_PREFIX)) old.push(k);
    }
    for (const k of old) {
      const lab = PREFIX + k.slice(OLD_PREFIX.length);
      if (storage.getItem(lab) === null) storage.setItem(lab, storage.getItem(k)!);
    }
  } catch {
    // storage disabled or full: the lab starts afresh
  }
}

/** What is kept for one engine. */
export interface EngineMemory {
  track: number;
  bytes: Record<number, number[]>;
  tweaks: TweakValues;
  /** Kept only for an engine with tables. */
  tables?: TableValues;
  /**
   * plug.json's tweak defaults and table values when these were kept: a value still equal to its base was never
   * edited, and follows plug.json when it changes (mergeTweaks, mergeTables). Missing in what older benches kept.
   */
  tweakBase?: TweakValues;
  tableBase?: TableValues;
  octave: number;
  /** Kept only for an effect on the tape track. */
  tapeSteps?: number[];
  tapeKey?: number;
}

export interface Saved {
  engineId: string | null;
  velocity: number;
  source: SourceSettings;
  chain: LabState["chain"];
  sections: Sections;
  output: OutputSettings;
  engines: Record<string, EngineMemory>;
}

function validBytes(x: unknown): x is number[] {
  return Array.isArray(x) && x.length === NUM_PARAMS && x.every((v) => typeof v === "number");
}

/** Parse what localStorage holds, dropping anything malformed. */
export function parseSaved(text: string | null): Saved {
  const empty: Saved = {
    engineId: null,
    velocity: 100,
    source: { kind: "engine", engineId: null, loopGain: 0, loop: null },
    chain: defaultChain(),
    sections: defaultSections(),
    output: defaultOutput(),
    engines: {},
  };
  if (!text) return empty;
  let raw: Partial<Saved>;
  try {
    raw = JSON.parse(text) as Partial<Saved>;
  } catch {
    return empty;
  }
  const engines: Record<string, EngineMemory> = {};
  for (const [id, m] of Object.entries(raw.engines ?? {})) {
    if (!m || typeof m !== "object") continue;
    const bytes: Record<number, number[]> = {};
    for (const [t, b] of Object.entries(m.bytes ?? {})) if (validBytes(b)) bytes[Number(t)] = b.map(clampByte);
    engines[id] = {
      track: Number.isInteger(m.track) ? m.track : TRACK.lead,
      bytes,
      tweaks: parseTweaks(m.tweaks) ?? {},
      octave: clampOctave(Number(m.octave) || 0),
    };
    const tables = parseTables(m.tables);
    if (tables) engines[id]!.tables = tables;
    const tweakBase = parseTweaks(m.tweakBase);
    if (tweakBase) engines[id]!.tweakBase = tweakBase;
    const tableBase = parseTables(m.tableBase);
    if (tableBase) engines[id]!.tableBase = tableBase;
    const steps = m.tapeSteps;
    if (Array.isArray(steps) && steps.length === 16 && steps.every((k) => Number.isInteger(k) && k >= -1 && k < 24)) {
      engines[id]!.tapeSteps = [...steps];
    }
    if (Number.isInteger(m.tapeKey) && m.tapeKey! >= 0 && m.tapeKey! < 24) engines[id]!.tapeKey = m.tapeKey!;
  }
  return {
    engineId: typeof raw.engineId === "string" ? raw.engineId : null,
    velocity: Number.isInteger(raw.velocity) ? Math.max(1, Math.min(127, raw.velocity!)) : 100,
    source: parseSource(raw.source),
    chain: parseChain(raw.chain),
    sections: parseSections(raw.sections),
    output: parseOutput(raw.output),
    engines,
  };
}

/** Tables as saved: rows of numbers by name (their shape is checked against plug.json by mergeTables). */
function parseTweaks(x: unknown): TweakValues | undefined {
  if (!x || typeof x !== "object" || Array.isArray(x)) return undefined;
  const out: TweakValues = {};
  for (const [k, v] of Object.entries(x)) if (typeof v === "number") out[k] = v;
  return Object.keys(out).length ? out : undefined;
}

function parseTables(x: unknown): TableValues | undefined {
  if (!x || typeof x !== "object" || Array.isArray(x)) return undefined;
  const out: TableValues = {};
  for (const [name, rows] of Object.entries(x)) {
    if (Array.isArray(rows) && rows.every((r) => Array.isArray(r) && r.every((v) => typeof v === "number"))) {
      out[name] = rows as number[][];
    }
  }
  return Object.keys(out).length ? out : undefined;
}

function parseSource(x: unknown): SourceSettings {
  const o = (x && typeof x === "object" ? x : {}) as Partial<SourceSettings>;
  return {
    kind: o.kind === "loop" ? "loop" : "engine",
    engineId: typeof o.engineId === "string" && o.engineId.startsWith("engines/") ? o.engineId : null,
    loopGain:
      Number.isInteger(o.loopGain) && o.loopGain! >= LOOP_GAIN_MIN && o.loopGain! <= LOOP_GAIN_MAX ? o.loopGain! : 0,
    loop: o.loop === GROOVE || (typeof o.loop === "string" && isLoopName(o.loop)) ? o.loop : null,
  };
}

function parseOutput(x: unknown): OutputSettings {
  const d = defaultOutput();
  if (!x || typeof x !== "object") return d;
  const o = x as Partial<OutputSettings>;
  const v = (o.viewers && typeof o.viewers === "object" ? o.viewers : {}) as Partial<OutputSettings["viewers"]>;
  return {
    docked: typeof o.docked === "boolean" ? o.docked : d.docked,
    viewers: Object.fromEntries(
      VIEWERS.map((k) => [k, typeof v[k] === "boolean" ? v[k] : d.viewers[k]]),
    ) as OutputSettings["viewers"],
  };
}

function parseSections(x: unknown): Sections {
  const d = defaultSections();
  if (!x || typeof x !== "object") return d;
  const o = x as Partial<Sections>;
  return Object.fromEntries(SECTIONS.map((k) => [k, typeof o[k] === "boolean" ? o[k] : d[k]])) as Sections;
}

function parseChain(x: unknown): LabState["chain"] {
  const d = defaultChain();
  if (!x || typeof x !== "object") return d;
  const c = x as Partial<LabState["chain"]>;
  const int = (v: unknown, lo: number, hi: number, def: number) =>
    Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? (v as number) : def;
  return {
    tempo: int(c.tempo, TEMPO_MIN, TEMPO_MAX, d.tempo),
    fxTiming: [int(c.fxTiming?.[0], 0, 23, d.fxTiming[0]), int(c.fxTiming?.[1], 0, 23, d.fxTiming[1])],
    fxModels: [validFxChoice(TRACK.fx1, c.fxModels?.[0]), validFxChoice(TRACK.fx2, c.fxModels?.[1])],
    mixer: d.mixer.map((v, i) => int(c.mixer?.[i], 0, 255, v)),
    playing: typeof c.playing === "boolean" ? c.playing : d.playing,
  };
}

export function loadSaved(storage: Storage | undefined = globalThis.localStorage): Saved {
  try {
    return parseSaved(storage?.getItem(KEY) ?? null);
  } catch {
    return parseSaved(null);
  }
}

/** Remember the current engine's state (called after every change, debounced by the caller). */
export function save(state: LabState, storage: Storage | undefined = globalThis.localStorage): void {
  if (!storage) return;
  const saved = loadSaved(storage);
  saved.velocity = state.velocity;
  saved.source = state.source;
  saved.chain = state.chain;
  saved.sections = state.sections;
  saved.output = state.output;
  if (state.engineId) {
    saved.engineId = state.engineId;
    saved.engines[state.engineId] = {
      track: state.track,
      bytes: state.bytes,
      tweaks: state.tweaks,
      octave: state.octave,
    };
    if (Object.keys(state.tables).length) saved.engines[state.engineId]!.tables = state.tables;
    const manifest = state.engines.find((e) => e.id === state.engineId)?.manifest;
    if (manifest?.tweaks?.length) saved.engines[state.engineId]!.tweakBase = defaultTweaks(manifest.tweaks);
    if (manifest?.tables?.length) saved.engines[state.engineId]!.tableBase = defaultTables(manifest.tables);
    if (state.track === TRACK.tape) {
      saved.engines[state.engineId]!.tapeSteps = state.tapeSteps;
      saved.engines[state.engineId]!.tapeKey = state.tapeKey;
    }
  }
  try {
    storage.setItem(KEY, JSON.stringify(saved));
  } catch {
    // storage full or disabled: the lab works without it
  }
}

export function loadSnapshots(engine: string, storage: Storage | undefined = globalThis.localStorage): Snapshot[] {
  try {
    const list = JSON.parse(storage?.getItem(SNAP_KEY(engine)) ?? "[]") as Snapshot[];
    return Array.isArray(list)
      ? normaliseSnapshots(list.filter((s) => s && typeof s.name === "string" && s.tweaks))
      : [];
  } catch {
    return [];
  }
}

export function saveSnapshots(
  engine: string,
  list: readonly Snapshot[],
  storage: Storage | undefined = globalThis.localStorage,
): void {
  try {
    storage?.setItem(SNAP_KEY(engine), JSON.stringify(list));
  } catch {
    // ignore: see save()
  }
}
