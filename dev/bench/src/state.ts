/**
 * The workbench's state: one store for what the page shows, and what is kept per engine in localStorage (track,
 * parameter bytes per track, FX tracks, tweaks, octave) plus tweak snapshots. The persistence helpers take a Storage
 * so tests can pass their own.
 */

import { Store } from "../../../app/src/state/store.ts";
import type { ChainSettings, InputKind } from "./audio/messages.ts";
import type { BuildResult, EngineInfo } from "./model/engines.ts";
import { clampOctave } from "./model/keys.ts";
import type { MidiStatus } from "./model/midi.ts";
import { clampByte, DEFAULT_FX_TIMING, DEFAULT_MIXER, modelBytes, NUM_PARAMS, TRACK } from "./model/params.ts";
import { normaliseSnapshots, type Snapshot, type TweakValues } from "./model/tweaks.ts";

export type AudioStatus = "off" | "starting" | "on" | "error";

export interface LoadedEngine {
  ok: boolean;
  error?: string;
  isFx: boolean;
  voices: number;
}

export interface BenchState {
  engines: EngineInfo[];
  engineId: string | null;
  track: number;
  /** Bytes of every track the page has touched: the engine track, FX1 (8), FX2 (9), master (11). */
  bytes: Record<number, number[]>;
  tweaks: TweakValues;
  octave: number;
  velocity: number;
  /** Notes held, any source (keys, computer keyboard, MIDI). */
  held: number[];
  bend: number;
  input: InputKind;
  build: BuildResult | null;
  building: boolean;
  audio: AudioStatus;
  audioMessage: string;
  loaded: LoadedEngine | null;
  crash: string | null;
  /**
   * The bench's own error in the worklet (not a trap): the module was loaded again with the current sound, unless
   * that kept failing (`stopped`).
   */
  benchError: { message: string; stopped: boolean } | null;
  abiLog: string;
  snapshots: Snapshot[];
  /** MIDI: every input is listened to (asked for at load). */
  midi: { status: MidiStatus; inputs: string[]; omni: boolean; last: string };
  /** The OS chain after the engine: always on (the plug flags come from plug.json). */
  chain: Omit<ChainSettings, "plugFlags" | "on">;
  /** Which of the page's folding sections are open. */
  sections: Sections;
  /** What the host model's probe renders found against the engine contract (opzsim's warnings). */
  contract: string[];
  /** A short message for the status line. */
  notice: string;
  /** Presets: clicking a preset key writes the current sound over it (off again on engine change). */
  presetWrite: boolean;
  /** The preset of the track's slot last loaded or written (its index), until a knob changes the sound. */
  presetCurrent: number | null;
  /** A short confirmation shown for a moment (`at` tells two equal messages apart). */
  toast: { text: string; at: number } | null;
}

export const SECTIONS = ["presets", "fx", "global", "output"] as const;
export type Sections = Record<(typeof SECTIONS)[number], boolean>;

export const TEMPO_MIN = 40;
export const TEMPO_MAX = 240;

export function defaultSections(): Sections {
  return { presets: false, fx: false, global: false, output: true };
}

export function defaultChain(): BenchState["chain"] {
  return {
    tempo: 120,
    fxTiming: [DEFAULT_FX_TIMING, DEFAULT_FX_TIMING],
    mixer: [...DEFAULT_MIXER],
  };
}

export function initialState(): BenchState {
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
    octave: 0,
    velocity: 100,
    held: [],
    bend: 0,
    input: "loop",
    build: null,
    building: false,
    audio: "off",
    audioMessage: "",
    loaded: null,
    crash: null,
    benchError: null,
    abiLog: "",
    snapshots: [],
    midi: { status: "off", inputs: [], omni: false, last: "" },
    chain: defaultChain(),
    sections: defaultSections(),
    contract: [],
    notice: "",
    presetWrite: false,
    presetCurrent: null,
    toast: null,
  };
}

export const store = new Store<BenchState>(initialState());

/* ---- persistence --------------------------------------------------------------------------------------------- */

const KEY = "op-zoo-bench:v2";
const SNAP_KEY = (engine: string) => `op-zoo-bench:snapshots:${engine}`;

/** What is kept for one engine. */
export interface EngineMemory {
  track: number;
  bytes: Record<number, number[]>;
  tweaks: TweakValues;
  octave: number;
}

export interface Saved {
  engineId: string | null;
  velocity: number;
  input: InputKind;
  chain: BenchState["chain"];
  sections: Sections;
  engines: Record<string, EngineMemory>;
}

const INPUTS: readonly InputKind[] = ["silence", "saw", "noise", "loop", "keys"];

function validBytes(x: unknown): x is number[] {
  return Array.isArray(x) && x.length === NUM_PARAMS && x.every((v) => typeof v === "number");
}

/** Parse what localStorage holds, dropping anything malformed. */
export function parseSaved(text: string | null): Saved {
  const empty: Saved = {
    engineId: null,
    velocity: 100,
    input: "loop",
    chain: defaultChain(),
    sections: defaultSections(),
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
    const tweaks: TweakValues = {};
    for (const [k, v] of Object.entries(m.tweaks ?? {})) if (typeof v === "number") tweaks[k] = v;
    engines[id] = {
      track: Number.isInteger(m.track) ? m.track : TRACK.lead,
      bytes,
      tweaks,
      octave: clampOctave(Number(m.octave) || 0),
    };
  }
  return {
    engineId: typeof raw.engineId === "string" ? raw.engineId : null,
    velocity: Number.isInteger(raw.velocity) ? Math.max(1, Math.min(127, raw.velocity!)) : 100,
    input: INPUTS.includes(raw.input as InputKind) ? (raw.input as InputKind) : "loop",
    chain: parseChain(raw.chain),
    sections: parseSections(raw.sections),
    engines,
  };
}

function parseSections(x: unknown): Sections {
  const d = defaultSections();
  if (!x || typeof x !== "object") return d;
  const o = x as Partial<Sections>;
  return Object.fromEntries(SECTIONS.map((k) => [k, typeof o[k] === "boolean" ? o[k] : d[k]])) as Sections;
}

function parseChain(x: unknown): BenchState["chain"] {
  const d = defaultChain();
  if (!x || typeof x !== "object") return d;
  const c = x as Partial<BenchState["chain"]>;
  const int = (v: unknown, lo: number, hi: number, def: number) =>
    Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? (v as number) : def;
  return {
    tempo: int(c.tempo, TEMPO_MIN, TEMPO_MAX, d.tempo),
    fxTiming: [int(c.fxTiming?.[0], 0, 23, d.fxTiming[0]), int(c.fxTiming?.[1], 0, 23, d.fxTiming[1])],
    mixer: d.mixer.map((v, i) => int(c.mixer?.[i], 0, 255, v)),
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
export function save(state: BenchState, storage: Storage | undefined = globalThis.localStorage): void {
  if (!storage) return;
  const saved = loadSaved(storage);
  saved.velocity = state.velocity;
  saved.input = state.input;
  saved.chain = state.chain;
  saved.sections = state.sections;
  if (state.engineId) {
    saved.engineId = state.engineId;
    saved.engines[state.engineId] = {
      track: state.track,
      bytes: state.bytes,
      tweaks: state.tweaks,
      octave: state.octave,
    };
  }
  try {
    storage.setItem(KEY, JSON.stringify(saved));
  } catch {
    // storage full or disabled: the workbench works without it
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
