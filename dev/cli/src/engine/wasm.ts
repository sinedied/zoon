/** The WebAssembly build: the engine linked with the host model (dev/sim/wasm/websim.c) for the workbench. */

import { join } from "node:path";
import type { EngineDir } from "./engine-dir.ts";
import { writeTweakHeader } from "./tweaks.ts";
import { paths, run, ToolchainMissing } from "./util.ts";

export interface WasmBuild {
  ok: boolean;
  wasm: string;
  /** The compiler's output (warnings, errors). */
  log: string;
}

/** Engines linked in beside the one built: a synth playing into an effect (source), op-zoo effects on FX1/FX2. */
export interface Linked {
  source?: EngineDir;
  fx1?: EngineDir;
  fx2?: EngineDir;
}

/**
 * <engine>/build/wasm/<name>.wasm unless `out` says otherwise; linked engines add to the name: <name>+<source>.wasm,
 * <name>+fx1-<effect>+fx2-<effect>.wasm.
 */
export function wasmPath(e: EngineDir, linked: Linked = {}): string {
  const { source, fx1, fx2 } = linked;
  const name = `${e.name}${source ? `+${source.name}` : ""}${fx1 ? `+fx1-${fx1.name}` : ""}${fx2 ? `+fx2-${fx2.name}` : ""}`;
  return join(e.build, "wasm", `${name}.wasm`);
}

/**
 * make -C dev/sim wasm with the engine's generated headers; ToolchainMissing when LLVM/wasm-ld/WASI is missing.
 * Linked engines compile with their tweaks at their defaults: a `source` synth plays into the effect under test
 * (websim's ws_source), `fx1`/`fx2` effects run on FX1/FX2 (ws_fx_engine).
 */
export function buildWasm(e: EngineDir, out = wasmPath(e), linked: Linked = {}): WasmBuild {
  if (!e.sources.length) throw new Error(`${e.dir} has no .c source`);
  const gen = writeTweakHeader(e);
  const args = ["-s", "-C", paths().sim, "wasm", `ENGINE_DIR=${e.dir}`, `GEN_DIR=${gen}`, `OUT=${out}`];
  const { source, fx1, fx2 } = linked;
  if (source) args.push(`SOURCE_DIR=${source.dir}`, `SOURCE_GEN_DIR=${writeTweakHeader(source)}`);
  if (fx1) args.push(`FX1_DIR=${fx1.dir}`, `FX1_GEN_DIR=${writeTweakHeader(fx1)}`, `FX1_NAME=${fx1.name}`);
  if (fx2) args.push(`FX2_DIR=${fx2.dir}`, `FX2_GEN_DIR=${writeTweakHeader(fx2)}`, `FX2_NAME=${fx2.name}`);
  const r = run("make", args);
  const log = (r.stdout + r.stderr).trim();
  const missing = /^wasm: (.*)$/m.exec(log);
  if (r.code !== 0 && missing) {
    throw new ToolchainMissing(`no WebAssembly toolchain: ${missing[1]} (dev/sim/README.md)`);
  }
  return { ok: r.code === 0, wasm: out, log };
}
