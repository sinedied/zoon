/** An engine folder: `plug.json`, `presets.json`, C sources, `tests/*.scn`, `README.md`, outputs under `build/`. */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import type { EngineKind, EngineManifest } from "@zoon/core";
import { forVerification, type Sdk, workingSdk } from "./sdk.ts";
import { exists, paths, ROOT, UsageError } from "./util.ts";

export { rel } from "./util.ts";

export interface EngineDir {
  dir: string;
  name: string;
  kind: EngineKind;
  /** plug.json as parsed (validated separately: validateManifest). */
  manifest: EngineManifest;
  sdk: Sdk;
  /** An SDK template: placeholder slot and plug id. */
  template: boolean;
  sources: string[];
  scenarios: string[];
  /** Outputs: build/<name>.engine, .elf, .map, .lst, build/sim/. */
  build: string;
}

const KINDS: readonly EngineKind[] = ["synth", "drum", "fx"];

export function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new Error(`${path}: ${(e as Error).message}`);
  }
}

export function loadEngine(dirArg: string, releaseSdk = false): EngineDir {
  const dir = resolve(dirArg);
  const plugPath = join(dir, "plug.json");
  if (!exists(plugPath)) throw new UsageError(`${dirArg} is not an engine folder (no plug.json)`);
  const manifest = readJson(plugPath) as EngineManifest;
  if (!manifest || !KINDS.includes(manifest.kind)) {
    throw new Error(`${plugPath}: "kind" must be one of ${KINDS.join(", ")}`);
  }
  const files = readdirSync(dir);
  const tests = join(dir, "tests");
  const scenarios = exists(tests)
    ? readdirSync(tests)
        .filter((f) => f.endsWith(".scn"))
        .sort()
        .map((f) => join(tests, f))
    : [];
  const template = dir.startsWith(paths().templates + sep);
  const engine: EngineDir = {
    dir,
    sdk: workingSdk,
    name: typeof manifest.name === "string" && manifest.name ? manifest.name : basename(dir),
    kind: manifest.kind,
    manifest,
    template,
    sources: files.filter((f) => f.endsWith(".c")).map((f) => join(dir, f)),
    scenarios,
    build: join(dir, "build"),
  };
  return releaseSdk ? forVerification(engine) : engine;
}

/** Every engine folder under engines/ (those with a plug.json), sorted. */
export function listEngines(root = ROOT): string[] {
  return engineFolders(paths(root).engines);
}

/** The test engines under dev/engines/test/ (the shared probe identity, never in the catalog), sorted. */
export function listTestEngines(root = ROOT): string[] {
  return engineFolders(paths(root).testEngines);
}

/** Dormant engines kept out of active allocation, release, catalog, and default checks. */
export function listInactiveEngines(root = ROOT): string[] {
  return engineFolders(paths(root).inactiveEngines);
}

function engineFolders(dir: string): string[] {
  if (!exists(dir)) return [];
  return readdirSync(dir)
    .filter((d) => statSync(join(dir, d)).isDirectory() && exists(join(dir, d, "plug.json")))
    .sort()
    .map((d) => join(dir, d));
}

/** The SDK templates: one per kind, and the master effect's. */
export function listTemplates(root = ROOT): string[] {
  return [...KINDS, "master"].map((k) => join(paths(root).templates, k));
}

/** An effect offered only on the tape track (trackmask with the tape bit and neither FX1 nor FX2). */
export function tapeOnly(e: EngineDir): boolean {
  const mask = Number(e.manifest.plug?.trackmask ?? 0);
  return e.kind === "fx" && (mask & 0x400) !== 0 && (mask & 0x300) === 0;
}

/** An effect offered only on the master track (the master bit, none of FX1, FX2 or tape): it processes in place. */
export function masterOnly(e: EngineDir): boolean {
  const mask = Number(e.manifest.plug?.trackmask ?? 0);
  return e.kind === "fx" && (mask & 0x800) !== 0 && (mask & 0x700) === 0;
}

/** Whether the OP-Z offers an effect on FX1 (8) or FX2 (9): its trackmask has that track's bit, or no FX/tape/master bit. */
export function offeredOn(e: EngineDir, track: 8 | 9): boolean {
  const mask = Number(e.manifest.plug?.trackmask ?? 0);
  return e.kind === "fx" && ((mask & (1 << track)) !== 0 || (mask & 0xf00) === 0);
}

/** The track an effect's device-bench cases run on: master (11) or tape (10) when it is offered only there, else FX1 (8). */
export function fxTrack(e: EngineDir): number {
  return masterOnly(e) ? 11 : tapeOnly(e) ? 10 : 8;
}

/** Every track the OP-Z offers the engine on (its trackmask; the kind's tracks when it names none): the soak's. */
export function offeredTracks(e: EngineDir): number[] {
  const mask = Number(e.manifest.plug?.trackmask ?? 0);
  if (e.kind === "fx") {
    const out = ([8, 9] as const).filter((t) => offeredOn(e, t)) as number[];
    if (mask & 0x400) out.push(10);
    if (mask & 0x800) out.push(11);
    return out;
  }
  const own = e.kind === "drum" ? [0, 1, 2, 3] : [4, 5, 6, 7];
  const given = own.filter((t) => mask & (1 << t));
  return given.length ? given : own;
}

/** The track a scenario plays on when it names none. */
export function defaultTrack(e: EngineDir): string {
  if (e.kind !== "fx") return e.kind === "drum" ? "kick" : "lead";
  return masterOnly(e) ? "master" : tapeOnly(e) ? "tape" : "fx1";
}

/** Newest modification time of the engine's sources, SDK headers and linker script. */
export function sourcesMtime(e: EngineDir): number {
  const files = [
    ...e.sources,
    ...readdirSync(e.dir)
      .filter((f) => f.endsWith(".h"))
      .map((f) => join(e.dir, f)),
    join(e.dir, "plug.json"),
    e.sdk.linkerScript,
    ...readdirSync(e.sdk.include)
      .filter((f) => f.endsWith(".h"))
      .map((f) => join(e.sdk.include, f)),
  ];
  return Math.max(...files.map((f) => statSync(f).mtimeMs));
}
