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

/** <engine>/build/wasm/<name>.wasm unless `out` says otherwise. */
export function wasmPath(e: EngineDir): string {
  return join(e.build, "wasm", `${e.name}.wasm`);
}

/** make -C dev/sim wasm with the engine's generated headers; ToolchainMissing when LLVM/wasm-ld/WASI is missing. */
export function buildWasm(e: EngineDir, out = wasmPath(e)): WasmBuild {
  if (!e.sources.length) throw new Error(`${e.dir} has no .c source`);
  const gen = writeTweakHeader(e);
  const r = run("make", ["-s", "-C", paths().sim, "wasm", `ENGINE_DIR=${e.dir}`, `GEN_DIR=${gen}`, `OUT=${out}`]);
  const log = (r.stdout + r.stderr).trim();
  const missing = /^wasm: (.*)$/m.exec(log);
  if (r.code !== 0 && missing) {
    throw new ToolchainMissing(`no WebAssembly toolchain: ${missing[1]} (dev/sim/README.md)`);
  }
  return { ok: r.code === 0, wasm: out, log };
}
