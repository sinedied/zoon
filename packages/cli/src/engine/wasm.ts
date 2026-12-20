/** The WebAssembly build: the engine linked with the host model (dev/sim/wasm/websim.c) for the lab. */

import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { type EngineDir, loadEngine } from "./engine-dir.ts";
import { publicationProblem } from "./sdk.ts";
import { writeTweakHeader } from "./tweaks.ts";
import { exists, paths, run, ToolchainMissing } from "./util.ts";

export interface WasmBuild {
  ok: boolean;
  wasm: string;
  /** The compiler's output (warnings, errors). */
  log: string;
}

/** Engines linked in beside the one built: a synth playing into an effect (source), zoon effects on FX1/FX2. */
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

/** The synth an effect's module links in for the app's player (its lead source), as the lab starts with. */
export const PLAYER_SOURCE = "supasaw";

/** What the app's player links with an engine: an effect gets the player's source synth (engines/supasaw). */
export function playerLinks(e: EngineDir): Linked {
  return e.kind === "fx" ? { source: loadEngine(join(paths().engines, PLAYER_SOURCE)) } : {};
}

/** The module the app's catalog embeds for its player, committed beside the released binary: dist/<name>.wasm. */
export function distWasmPath(e: EngineDir): string {
  return join(e.dir, "dist", `${e.name}.wasm`);
}

/** The app player's module: the engine (an effect with its source synth) built into dist/<name>.wasm. */
export function buildDistWasm(e: EngineDir): WasmBuild {
  return buildWasm(e, distWasmPath(e), playerLinks(e));
}

/**
 * make -C dev/sim wasm with the engine's generated headers; ToolchainMissing when LLVM/wasm-ld/WASI is missing.
 * Linked engines compile with their tweaks at their defaults: a `source` synth plays into the effect under test
 * (websim's ws_source), `fx1`/`fx2` effects run on FX1/FX2 (ws_fx_engine).
 */
export function buildWasm(e: EngineDir, out = wasmPath(e), linked: Linked = {}): WasmBuild {
  if (resolve(out) === distWasmPath(e)) {
    const problem = publicationProblem(e);
    if (problem) return { ok: false, wasm: out, log: problem };
  }
  if (!e.sources.length) throw new Error(`${e.dir} has no .c source`);
  const gen = writeTweakHeader(e);
  const args = [
    "-s",
    "-C",
    paths().sim,
    "wasm",
    `ENGINE_DIR=${e.dir}`,
    `ENGINE_SDK=${e.sdk.include}`,
    `GEN_DIR=${gen}`,
    `OUT=${out}`,
  ];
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

/** The wasi-sdk release dev/toolchain/wasi-sdk.sh installs: CI's toolchain, the reference for dist/<name>.wasm. */
export function pinnedWasiSdk(root?: string): string | undefined {
  const file = paths(root).wasiSdk;
  return exists(file) ? /^WASI_SDK_VERSION=(\S+)$/m.exec(readFileSync(file, "utf8"))?.[1] : undefined;
}

/**
 * The toolchain make -C dev/sim wasm builds with: a wasi-sdk (its VERSION file beside bin/) by its version, else the
 * compiler's own version line ("Homebrew clang version 23.1.5").
 */
export function wasmToolchain(root?: string): { name: string; wasiSdk?: string } | undefined {
  const cc = run("make", ["-s", "-C", paths(root).sim, "wasm-cc"]).stdout.trim();
  if (!cc) return undefined;
  const version = join(dirname(dirname(cc)), "VERSION");
  if (isAbsolute(cc) && exists(version)) {
    const v = readFileSync(version, "utf8").split("\n")[0]?.trim();
    if (v) return { name: `wasi-sdk ${v}`, wasiSdk: v };
  }
  const line = run(cc, ["--version"]).stdout.split("\n")[0]?.trim();
  return line ? { name: line } : undefined;
}
