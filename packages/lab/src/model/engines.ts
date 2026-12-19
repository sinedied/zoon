/** What the lab's dev server (scripts/engine-plugin.ts) tells the page about engines and builds. */

import type { EngineManifest, EngineStatus, Preset } from "@zoon/core";
import type { EngineKind } from "@zoon/core/play/params.ts";

export interface EngineInfo {
  /** `engines/<folder>`. */
  id: string;
  /** Repository-relative folder. */
  dir: string;
  name: string;
  kind: EngineKind;
  manifest: EngineManifest;
  presets: Preset[];
  /** First paragraph of its README. */
  description?: string;
  /** Its row in the status table of engines/README.md (in development, experimental, released); none without one. */
  status?: EngineStatus;
  /** Its C calls getSample: it plays a sample pack, so the page offers a sample to drop. */
  samples?: boolean;
}

export interface BuildResult {
  engine: string;
  /** The synth linked in for an effect under test (opz wasm --source). */
  source?: string;
  /** zoon effects linked in to run on FX1/FX2 (opz wasm --fx1/--fx2). */
  fx1?: string;
  fx2?: string;
  ok: boolean;
  /** Increases with every successful build of this engine (the page fetches ?v=version). */
  version: number;
  /** Compiler output; empty when clean. */
  log: string;
  /** Set when the WebAssembly toolchain is missing: what to install. */
  missing?: string;
  /** Build time (ms). */
  ms: number;
  /** The build is running (only in `lab:build` events sent when a rebuild starts). */
  building?: boolean;
}

export const API = {
  engines: "/@lab/engines",
  build: "/@lab/build",
  wasm: "/@lab/wasm",
  bake: "/@lab/bake",
  preset: "/@lab/preset",
  loops: "/@lab/loops",
  loop: "/@lab/loop",
} as const;

/** Write the current sound over a preset (index set) or as a new one in the slot (index null, name required). */
export interface PresetRequest {
  slot: number;
  index: number | null;
  name?: string;
  values: number[];
  default_octave: number;
}

export const EVENTS = { build: "lab:build", engines: "lab:engines", loops: "lab:loops" } as const;

const ENGINE_GROUPS = ["synth", "drum", "fx", "tape fx", "master fx"] as const;
type EngineGroup = (typeof ENGINE_GROUPS)[number];

/** Each engine appears once, with tape and master effects separate from ordinary sends. */
export function engineGroups(engines: readonly EngineInfo[]): Array<{ kind: EngineGroup; engines: EngineInfo[] }> {
  const groupOf = (e: EngineInfo): EngineGroup => (isMasterFx(e) ? "master fx" : isTapeFx(e) ? "tape fx" : e.kind);
  return ENGINE_GROUPS.map((kind) => ({ kind, engines: engines.filter((e) => groupOf(e) === kind) })).filter(
    (g) => g.engines.length > 0,
  );
}

/** An effect that plays on the tape track (trackmask bit 0x400, plug.json "tape"). */
export function isTapeFx(e: EngineInfo): boolean {
  return e.kind === "fx" && ((e.manifest.plug?.trackmask ?? 0) & 0x400) !== 0;
}

/** An effect that plays on the master track (trackmask bit 0x800, plug.json "master"). */
export function isMasterFx(e: EngineInfo): boolean {
  return e.kind === "fx" && ((e.manifest.plug?.trackmask ?? 0) & 0x800) !== 0;
}

/**
 * Whether the OP-Z offers an effect on FX1 (8) or FX2 (9): its trackmask names that track, or no FX, tape or master
 * track (packages/cli/src/engine/engine-dir.ts offeredOn). A tape-only or master-only effect never.
 */
export function offeredOn(e: EngineInfo, track: number): boolean {
  const mask = e.manifest.plug?.trackmask ?? 0;
  return e.kind === "fx" && (track === 8 || track === 9) && ((mask & (1 << track)) !== 0 || (mask & 0xf00) === 0);
}

/** The zoon effects FX1 (8) or FX2 (9) offers beside the engine under test (never that one: it has its track). */
export function fxEnginesFor(engines: readonly EngineInfo[], track: number, testing?: string | null): EngineInfo[] {
  return engines.filter((e) => e.id !== testing && offeredOn(e, track));
}

/** The engine a page URL links to: `?engine=supasaw` or `?engine=engines/supasaw` → "engines/supasaw". */
export function linkedEngine(search: string): string | null {
  const name = new URLSearchParams(search).get("engine")?.trim();
  if (!name) return null;
  return name.startsWith("engines/") ? name : `engines/${name}`;
}

/** A URL query naming an engine (`?engine=supasaw`), keeping the query's other parameters. */
export function engineQuery(search: string, id: string): string {
  const params = new URLSearchParams(search);
  params.set("engine", id.replace(/^engines\//, ""));
  return `?${params}`;
}

/** The engine the page opens on: the one its URL links to, else the one played last, else the first listed. */
export function startEngine(
  engines: readonly EngineInfo[],
  linked: string | null,
  saved: string | null,
): EngineInfo | undefined {
  const find = (id: string | null) => (id ? engines.find((e) => e.id === id) : undefined);
  return find(linked) ?? find(saved) ?? engineGroups(engines)[0]?.engines[0];
}

/** What a module links: the engine, a synth playing into it (an effect's source), zoon effects on FX1 and FX2. */
export interface BuildTarget {
  engine: string;
  source: string | null;
  fx1: string | null;
  fx2: string | null;
}

/** A target from loose parts (absent = null). */
export function buildTarget(
  engine: string,
  linked: { source?: string | null; fx1?: string | null; fx2?: string | null } = {},
): BuildTarget {
  return { engine, source: linked.source ?? null, fx1: linked.fx1 ?? null, fx2: linked.fx2 ?? null };
}

/** A build's key: "engines/fx", "engines/fx+engines/synth", then "|fx1=engines/e", "|fx2=engines/e". */
export function buildKey(t: BuildTarget): string {
  return `${t.engine}${t.source ? `+${t.source}` : ""}${t.fx1 ? `|fx1=${t.fx1}` : ""}${t.fx2 ? `|fx2=${t.fx2}` : ""}`;
}

export function parseBuildKey(key: string): BuildTarget {
  const [head = "", ...rest] = key.split("|");
  const [engine = "", source] = head.split("+");
  const part = (name: string) => rest.find((r) => r.startsWith(`${name}=`))?.slice(name.length + 1) || null;
  return { engine, source: source || null, fx1: part("fx1"), fx2: part("fx2") };
}

/** The target a build result is for. */
export function resultTarget(r: BuildResult): BuildTarget {
  return buildTarget(r.engine, r);
}

/** The query naming a target: ?engine=…[&source=…][&fx1=…][&fx2=…]. */
export function buildQuery(t: BuildTarget): string {
  const q = new URLSearchParams({ engine: t.engine });
  for (const k of ["source", "fx1", "fx2"] as const) if (t[k]) q.set(k, t[k]);
  return `?${q}`;
}
