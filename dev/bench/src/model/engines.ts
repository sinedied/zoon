/** What the workbench's dev server (scripts/engine-plugin.ts) tells the page about engines and builds. */

import type { EngineManifest, Preset } from "@op-zoo/opz";
import type { EngineKind } from "./params.ts";

export interface EngineInfo {
  /** `engines/<folder>` or `templates/<kind>`. */
  id: string;
  /** Repository-relative folder. */
  dir: string;
  name: string;
  kind: EngineKind;
  /** An SDK template (dev/sdk/templates): nothing is written back to it. */
  template: boolean;
  manifest: EngineManifest;
  presets: Preset[];
  /** First paragraph of its README. */
  description?: string;
}

export interface BuildResult {
  engine: string;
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
