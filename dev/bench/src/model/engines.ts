/** What the workbench's dev server (scripts/engine-plugin.ts) tells the page about engines and builds. */

import type { EngineManifest, Preset } from "@op-zoo/core";
import type { EngineKind } from "./params.ts";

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
}

export interface BuildResult {
  engine: string;
  /** The synth linked in for an effect under test (opz wasm --source). */
  source?: string;
  ok: boolean;
  /** Increases with every successful build of this engine (the page fetches ?v=version). */
  version: number;
  /** Compiler output; empty when clean. */
  log: string;
  /** Set when the WebAssembly toolchain is missing: what to install. */
  missing?: string;
  /** Build time (ms). */
  ms: number;
  /** The build is running (only in `bench:build` events sent when a rebuild starts). */
  building?: boolean;
}

export const API = {
  engines: "/@bench/engines",
  build: "/@bench/build",
  wasm: "/@bench/wasm",
  bake: "/@bench/bake",
  preset: "/@bench/preset",
} as const;

/** Write the current sound over a preset (index set) or as a new one in the slot (index null, name required). */
export interface PresetRequest {
  slot: number;
  index: number | null;
  name?: string;
  values: number[];
  default_octave: number;
}

export const EVENTS = { build: "bench:build", engines: "bench:engines" } as const;

/** The engine list's groups, in this order. */
export const ENGINE_KINDS: readonly EngineKind[] = ["synth", "drum", "fx"];

/** The engines by kind (synth, drum, fx); a kind without an engine has no group. */
export function engineGroups(engines: readonly EngineInfo[]): Array<{ kind: EngineKind; engines: EngineInfo[] }> {
  return ENGINE_KINDS.map((kind) => ({ kind, engines: engines.filter((e) => e.kind === kind) })).filter(
    (g) => g.engines.length > 0,
  );
}

/** An effect that plays on the tape track (trackmask bit 0x400, plug.json "tape"): the picker marks it "tape". */
export function isTapeFx(e: EngineInfo): boolean {
  return e.kind === "fx" && ((e.manifest.plug?.trackmask ?? 0) & 0x400) !== 0;
}

/** An engine's name in a native select, which can't hold a pill: "gater [tape]" for a tape effect. */
export function pickerLabel(e: EngineInfo): string {
  return isTapeFx(e) ? `${e.name} [tape]` : e.name;
}
