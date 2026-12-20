/** The host simulator (dev/sim): build opzsim and an engine, render scenarios, golden hashes. */

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { defaultTrack, type EngineDir, loadEngine } from "./engine-dir.ts";
import { writeTweakHeader } from "./tweaks.ts";
import { exists, paths, run, runOrThrow } from "./util.ts";

export interface ScenarioReport {
  engine: string;
  kind: "instrument" | "effect";
  scenario: string;
  exit: number;
  frames: number;
  peak_dbfs: number;
  rms_dbfs: number;
  voice_peak_dbfs?: number;
  voices_active_at_end: number;
  expectations: Array<{ ok: boolean; what: string }>;
  errors: string[];
  warnings: string[];
}

export interface ScenarioRun {
  scenario: string;
  name: string;
  /** opzsim's exit code: 0 ok, 1 usage/IO, 2 engine refused, 3 expectation failed, 4 ABI rule broken or crash. */
  exit: number;
  wav: string;
  log: string;
  report: ScenarioReport | null;
  /** SHA-256 of the WAV (when it was written). */
  sha256: string | null;
}

export const SIM_EXIT_MEANING: Record<number, string> = {
  1: "scenario or I/O error",
  2: "engine refused",
  3: "an expectation failed",
  4: "an ABI rule was broken or the engine crashed",
  124: "timed out",
};

let simBuilt = false;

/** make -C dev/sim (once per process). */
export function buildSim(): string {
  if (!simBuilt) {
    runOrThrow("make", ["-s", "-C", paths().sim], "building opzsim (make -C dev/sim)");
    simBuilt = true;
  }
  return join(paths().simBuild, "opzsim");
}

/** The engine built for the host: <engine>/build/sim/<name>.dylib. */
export function buildEngineForSim(e: EngineDir): string {
  const out = join(e.build, "sim", `${e.name}.dylib`);
  const gen = writeTweakHeader(e);
  runOrThrow(
    "make",
    [
      "-s",
      "-C",
      paths().sim,
      "engine",
      `ENGINE_DIR=${e.dir}`,
      `ENGINE_SDK=${e.sdk.include}`,
      `GEN_DIR=${gen}`,
      `OUT=${out}`,
    ],
    `building ${e.name} for the host`,
  );
  return out;
}

/** An effect's traffic to its pool per renderFX call, counted on the host (dev/sim/pool): the external memory the
 * Blackfin simulator doesn't time. */
export interface PoolTraffic {
  key: number;
  /** The settled blocks counted. */
  blocks: number;
  memRequest: number;
  /** The engine's loads and stores into its pool, per block. */
  accesses: { median: number; max: number };
  /** The distinct 32-byte lines (the data cache's line) they touch, per block. */
  lines: { median: number; max: number };
  /** The distinct 32-byte lines the engine writes in the pool per renderFX call, in bytes, over every block (the
   * first ones after init, and those after the pool is zeroed without init, as the OS does, included): the max and
   * its block. A buffer rewritten every block counts once. */
  written: { median: number; max: number; maxBlock: number };
  /** The bytes of distinct lines init wrote in the pool (interrupts masked there on the device). */
  initWritten: number;
}

/** Build the effect instrumented and count its pool traffic at FX key `key` on `track`, the knobs moving. */
export function poolTraffic(
  e: EngineDir,
  key: number,
  track: number,
  quick = false,
  defines: string[] = [],
): PoolTraffic {
  const out = join(e.build, "sim", "pool");
  const gen = writeTweakHeader(e);
  runOrThrow(
    "make",
    [
      "-s",
      "-C",
      paths().sim,
      "pool",
      `ENGINE_DIR=${e.dir}`,
      `ENGINE_SDK=${e.sdk.include}`,
      `GEN_DIR=${gen}`,
      `OUT=${out}`,
      `DEFINES=${defines.map((d) => `-D${d}`).join(" ")}`,
    ],
    `building ${e.name}'s pool counter`,
  );
  const blocks = quick ? 112 : 160;
  const r = runOrThrow(out, [String(key), String(track), String(blocks), "96"], `${e.name}'s pool counter`);
  return JSON.parse(r.trim().split("\n").at(-1)!) as PoolTraffic;
}

export function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** The effects the OP-Z offers on FX1 and FX2 (zoon's models in the simulator's chain), defaults first. */
export const FX_MODELS = {
  fx1: ["delay", "reverb", "dist", "crush", "fdnreverb", "chorus2"],
  fx2: ["fdnreverb", "reverb", "dist", "crush", "chorus2"],
} as const;

export interface SimOptions {
  out?: string;
  verbose?: boolean;
  werror?: boolean;
  /** The OS's chain after the engine (opzsim --chain); renders go to <scenario>.chain.wav. */
  chain?: boolean;
  /** FX1's / FX2's model in the chain (opzsim --fx1/--fx2; FX_MODELS). */
  fx1?: string;
  fx2?: string;
  /** A synth engine (folder) playing into the effect under test; else the scenario's `source DIR` line, if any. */
  source?: string;
  /** A genome engine's genome (64 hex digits, opzsim --genome) over the scenario's `genome` line, and the label its
   * renders are named with (<scenario>.<label>.wav). */
  genome?: { hex: string; label: string };
  timeoutMs?: number;
}

/** A scenario's `source DIR` line (a synth engine folder, relative to the repository root), or null. */
export function scenarioSource(scenario: string): string | null {
  const m = /^\s*source\s+(\S+)/m.exec(readFileSync(scenario, "utf8"));
  return m ? resolve(paths().root, m[1]!) : null;
}

/** Render one scenario with the ABI checks on. */
export function runScenario(e: EngineDir, dylib: string, scenario: string, opts: SimOptions = {}): ScenarioRun {
  const sim = buildSim();
  const name = basename(scenario, ".scn");
  const dir = join(e.build, "sim");
  mkdirSync(join(dir, "renders"), { recursive: true });
  const suffix = `${opts.genome ? `.${opts.genome.label}` : ""}${opts.chain ? ".chain" : ""}`;
  const wav = opts.out ?? join(dir, "renders", `${name}${suffix}.wav`);
  const json = join(dir, `${name}${suffix}.json`);
  const args = ["-e", dylib, "-o", wav, "-j", json, "--track", defaultTrack(e)];
  if (Number.isInteger(e.manifest.plug?.trackmask)) args.push("--trackmask", String(e.manifest.plug.trackmask));
  if (Number.isInteger(e.manifest.plug?.flags)) args.push("--flags", String(e.manifest.plug.flags));
  if (opts.chain) args.push("--chain");
  const source = opts.source ?? scenarioSource(scenario);
  if (source) args.push("--source", buildEngineForSim(loadEngine(source)));
  if (opts.fx1) args.push("--fx1", opts.fx1);
  if (opts.fx2) args.push("--fx2", opts.fx2);
  if (opts.genome) args.push("--genome", opts.genome.hex);
  if (opts.werror !== false) args.push("--werror");
  if (opts.verbose) args.push("-v");
  args.push(scenario);
  if (exists(json)) writeFileSync(json, "");
  const r = run(sim, args, { timeout: opts.timeoutMs ?? 120_000 });
  let report: ScenarioReport | null = null;
  try {
    const text = exists(json) ? readFileSync(json, "utf8") : "";
    report = text ? (JSON.parse(text) as ScenarioReport) : null;
  } catch {
    report = null;
  }
  const exit = r.timedOut ? 124 : r.code;
  return { scenario, name, exit, wav, log: r.stderr, report, sha256: exit === 0 && exists(wav) ? sha256(wav) : null };
}

/** tests/golden/<scenario>.sha256 next to the scenarios. */
export function goldenPath(e: EngineDir, scenarioName: string): string {
  return join(e.dir, "tests", "golden", `${scenarioName}.sha256`);
}

export function readGolden(e: EngineDir, scenarioName: string): string | null {
  const path = goldenPath(e, scenarioName);
  return exists(path) ? (readFileSync(path, "utf8").trim().split(/\s+/)[0] ?? null) : null;
}

export function writeGolden(e: EngineDir, scenarioName: string, hash: string): void {
  const path = goldenPath(e, scenarioName);
  mkdirSync(join(e.dir, "tests", "golden"), { recursive: true });
  writeFileSync(path, `${hash}  ${scenarioName}.wav\n`);
}

/** One line about a run: what failed and the first messages. */
export function describeRun(r: ScenarioRun): string {
  const lines: string[] = [];
  const rep = r.report;
  if (rep) {
    for (const x of rep.expectations.filter((x) => !x.ok)) lines.push(`expectation failed: ${x.what}`);
    for (const m of rep.errors) lines.push(`error: ${m}`);
    for (const m of rep.warnings) lines.push(`warning: ${m}`);
  }
  if (!lines.length) {
    const tail = r.log
      .split("\n")
      .filter((l) => /^(error|warning)/.test(l))
      .slice(0, 6);
    lines.push(...(tail.length ? tail : [SIM_EXIT_MEANING[r.exit] ?? `opzsim exit ${r.exit}`]));
  }
  return lines.join("\n");
}
