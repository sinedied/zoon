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

/** <engine>/build/wasm/<name>.wasm (with a source synth: <name>+<source>.wasm) unless `out` says otherwise. */
export function wasmPath(e: EngineDir, source?: EngineDir): string {
  return join(e.build, "wasm", `${e.name}${source ? `+${source.name}` : ""}.wasm`);
}

/**
 * make -C dev/sim wasm with the engine's generated headers; ToolchainMissing when LLVM/wasm-ld/WASI is missing. With
 * `source`, a synth engine is linked in too, to play into the effect under test (websim's ws_source).
 */
export function buildWasm(e: EngineDir, out = wasmPath(e), source?: EngineDir): WasmBuild {
  if (!e.sources.length) throw new Error(`${e.dir} has no .c source`);
  const gen = writeTweakHeader(e);
  const args = ["-s", "-C", paths().sim, "wasm", `ENGINE_DIR=${e.dir}`, `GEN_DIR=${gen}`, `OUT=${out}`];
  if (source) args.push(`SOURCE_DIR=${source.dir}`, `SOURCE_GEN_DIR=${writeTweakHeader(source)}`);
  const r = run("make", args);
  const log = (r.stdout + r.stderr).trim();
  const missing = /^wasm: (.*)$/m.exec(log);
  if (r.code !== 0 && missing) {
    throw new ToolchainMissing(`no WebAssembly toolchain: ${missing[1]} (dev/sim/README.md)`);
  }
  return { ok: r.code === 0, wasm: out, log };
}
