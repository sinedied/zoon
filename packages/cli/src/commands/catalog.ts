import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  type Preset,
  readmeDescription,
  svgIconProblems,
  validateManifest,
  validatePresets,
  verifyEngine,
} from "@zoon/core";
import type { Command } from "../command.ts";
import { readAllAllocations, readAllocations } from "../engine/allocations.ts";
import {
  type EngineDir,
  listEngines,
  listTestEngines,
  loadEngine,
  readJson,
  rel,
  sourcesMtime,
} from "../engine/engine-dir.ts";
import { badgeMismatch, readEngineStatus, readReadmeStatus } from "../engine/engine-status.ts";
import { engineRange, rangeProblems, rangeTables } from "../engine/ranges.ts";
import { publicationProblem } from "../engine/sdk.ts";
import { EXIT, exists, guard, parse, paths, ToolchainMissing, table } from "../engine/util.ts";
import { buildDistWasm, distWasmPath, PLAYER_SOURCE } from "../engine/wasm.ts";

const usage = `usage: opz catalog [engine-dir...] [--list] [--json]

Check engines for release and put each one's built binary where the app picks it up: engines/<name>/dist/<name>.engine
(engines/README.md), with dist/<name>.wasm beside it: the engine and zoon's host model as WebAssembly (opz wasm
--dist; an effect with ${PLAYER_SOURCE} linked in as its source), what the app's engines page plays when you try it. It
needs the WebAssembly toolchain (dev/sim/README.md). Default: every engines/*/ with a plug.json. An engine is ready when:
  - plug.json is valid (its plug id in zoon's 62000-62999, the one it was tested with), versions 1-127, its name is
    its folder's, a "doc" block (the app's engines page: type, p1, p2, the knobs that differ from the OS); "tweaks"
    may stay (their defaults are the device's constants); a community engine's "author" (a GitHub handle);
  - its memory slot and plug id are in its range (a community engine's in the community's), its slot recorded for it
    in dev/sdk/memory-slots.md (a community engine: community/memory-slots.md) and used by no other engine, and its
    plug id is used by no other engine, test engine or row of either table;
  - its row in the status table of engines/README.md (community/engines/README.md) says released, with its CPU (opz cycles);
  - presets.json is valid (18 bytes per preset, slots, indexes, names);
  - README.md is there (its first paragraph is the catalog description), its status badge, if any, the row's;
  - icon.svg is there: square, one colour, self-contained (no script, links or images);
  - the current sdk_version for community engines and any explicitly pinned zoon engine
  - build/<name>.engine exists, is newer than the sources and the SDK headers, and verifies against plug.json.
Run opz check, opz crashcheck and opz cycles first: catalog does not repeat them. Once an engine is copied, it
redraws the README's engines art (docs/images/engines.svg, engines-dark.svg) and sets its engines badge's count, from
zoon's released engines (packages/app/scripts/make-engines-art.ts; not for a community engine): commit them with it. Without every released engine
(the private ones need npm run internal) it leaves them as they are, with a warning.

  --list    only report each engine's state (nothing copied)
  --json    print the results as JSON

exit: 0 every engine ready (and copied), 1 an engine is not ready or the art failed, 2 usage`;

export interface Entry {
  name: string;
  dir: string;
  ready: boolean;
  problems: string[];
  warnings: string[];
  kind: string;
  slot: number | null;
  plugId: number | null;
  version: number | null;
  dist: string | null;
  sha256: string | null;
  /** dist/<name>.wasm, the app player's module. */
  wasm: string | null;
}

/** Whether an engine is ready for release (nothing written). */
export function checkRelease(e: EngineDir): Entry {
  const problems: string[] = [];
  const warnings: string[] = [];
  const m = e.manifest;
  const range = engineRange(e.dir);
  const tables = rangeTables(range);
  const v = validateManifest(m, { release: true });
  problems.push(...v.errors.map((x) => `plug.json ${x}`));
  warnings.push(...v.warnings.map((x) => `plug.json ${x}`));
  const folder = e.dir.split(/[\\/]/).pop();
  if (m.name !== folder) problems.push(`plug.json name "${m.name}" is not the folder's name "${folder}"`);
  problems.push(...rangeProblems(m, range));
  if (range === "community" && !m.author) {
    problems.push('plug.json "author": a community engine names its author (a GitHub handle)');
  }

  const own = readAllocations(undefined, range).filter((a) => a.slot === m.memoryslot);
  if (!own.some((a) => a.engine === m.name && a.status !== "retired")) {
    problems.push(`memory slot ${m.memoryslot} is not recorded for ${m.name} in ${tables.slotsName}`);
  }
  if (readAllAllocations().some((a) => a.slot === m.memoryslot && a.engine !== m.name))
    problems.push(`memory slot ${m.memoryslot} is recorded for another engine`);
  const ownDir = realpathSync(e.dir);
  for (const other of listEngines()) {
    if (realpathSync(other) === ownDir) continue;
    const o = readJson(join(other, "plug.json")) as { name?: string; memoryslot?: number; plug?: { id?: number } };
    if (o.memoryslot === m.memoryslot) problems.push(`memory slot ${m.memoryslot} is also used by ${o.name}`);
    if (o.plug?.id === m.plug?.id) problems.push(`plug id ${m.plug?.id} is also used by ${o.name}`);
  }
  for (const test of listTestEngines()) {
    const o = readJson(join(test, "plug.json")) as { name?: string; plug?: { id?: number } };
    if (o.plug?.id === m.plug?.id) problems.push(`plug id ${m.plug?.id} is a test engine's (${o.name})`);
  }
  for (const a of readAllAllocations().filter((a) => a.plugId === m.plug?.id && a.engine !== m.name)) {
    problems.push(`plug id ${m.plug?.id} is recorded for ${a.engine} in a memory-slots.md`);
  }

  const presetsFile = join(e.dir, typeof m.presets === "string" ? m.presets : "presets.json");
  if (!exists(presetsFile)) problems.push(`no ${rel(presetsFile)}`);
  else {
    const p = validatePresets(readJson(presetsFile) as Preset[], e.kind);
    problems.push(...p.errors.map((x) => `presets ${x}`));
    warnings.push(...p.warnings.map((x) => `presets ${x}`));
  }
  const readme = join(e.dir, "README.md");
  if (!exists(readme) || !readmeDescription(readFileSync(readme, "utf8")))
    problems.push("README.md is missing or has no description paragraph");
  else if (readFileSync(readme, "utf8").includes("@SLOT@")) problems.push("README.md still has template placeholders");
  else if (readReadmeStatus(e.dir) === undefined) warnings.push("README.md has no status badge (opz release adds it)");
  const mismatch = badgeMismatch(e.dir, m.name);
  if (mismatch) problems.push(mismatch);

  const icon = join(e.dir, "icon.svg");
  if (!exists(icon)) problems.push("no icon.svg (the engine's icon on the app's engines page)");
  else problems.push(...svgIconProblems(readFileSync(icon, "utf8")).map((x) => `icon.svg: ${x}`));

  const status = readEngineStatus(undefined, range).find((r) => r.engine === m.name);
  if (!status) problems.push(`no row for ${m.name} in the status table of ${tables.statusName}`);
  else {
    if (status.status !== "released") {
      problems.push(`${tables.statusName} status is "${status.status}": mark it released (opz release does)`);
    }
    if (!/\d/.test(status.cpu)) problems.push(`${tables.statusName}: write its CPU (opz cycles) in the status table`);
  }

  const built = join(e.build, `${e.name}.engine`);
  if (!exists(built)) problems.push(`no ${rel(built)}: run opz build`);
  else {
    if (statSync(built).mtimeMs < sourcesMtime(e))
      problems.push(`${rel(built)} is older than the sources: run opz build`);
    const r = verifyEngine(new Uint8Array(readFileSync(built)), m);
    problems.push(...r.errors.map((x) => `${e.name}.engine: ${x}`));
  }
  return {
    name: e.name,
    dir: e.dir,
    ready: problems.length === 0,
    problems,
    warnings,
    kind: e.kind,
    slot: Number.isInteger(m.memoryslot) ? m.memoryslot : null,
    plugId: Number.isInteger(m.plug?.id) ? m.plug.id : null,
    version: Number.isInteger(m.plug?.version) ? m.plug.version : null,
    dist: null,
    sha256: null,
    wasm: null,
  };
}

/**
 * Redraws the README's engines art from the released engines: drawn, skipped (a released engine missing, the private
 * ones without internal/: the script's exit 3) or failed, with why.
 */
function drawEnginesArt(): { state: "drawn" | "skipped" | "failed"; message?: string } {
  const script = join(paths().root, "packages/app/scripts/make-engines-art.ts");
  const r = spawnSync(process.execPath, [script], { encoding: "utf8" });
  if (r.status === 0) return { state: "drawn" };
  if (r.status === 3) return { state: "skipped", message: `the README's engines art not redrawn: ${r.stderr.trim()}` };
  return { state: "failed", message: `the README's engines art failed (node ${rel(script)}):\n${r.stderr || r.error}` };
}

/** Writes dist/<name>.wasm; what kept it from being written, or null. */
function writePlayerWasm(e: EngineDir): string | null {
  try {
    const b = buildDistWasm(e);
    return b.ok ? null : `dist/${e.name}.wasm failed to build (opz wasm ${rel(e.dir)} --dist):\n${b.log}`;
  } catch (err) {
    if (err instanceof ToolchainMissing) return `dist/${e.name}.wasm: ${err.message}`;
    throw err;
  }
}

export default {
  summary: "check engines for release and copy their .engine to dist/ for the app's catalog",
  usage,
  run: (args) =>
    guard(usage, () => {
      const { values, positionals } = parse(args, { list: { type: "boolean" }, json: { type: "boolean" } });
      const dirs = positionals.length ? positionals : listEngines();
      const entries = dirs.map((d) => {
        const e = loadEngine(d);
        const entry = checkRelease(e);
        const sdkProblem = publicationProblem(e);
        if (sdkProblem) {
          entry.problems.push(sdkProblem);
          entry.ready = false;
        }
        const dist = join(e.dir, "dist", `${e.name}.engine`);
        if (entry.ready && !values.list) {
          mkdirSync(join(e.dir, "dist"), { recursive: true });
          const problem = writePlayerWasm(e);
          if (problem) {
            entry.problems.push(problem);
            entry.ready = false;
          } else copyFileSync(join(e.build, `${e.name}.engine`), dist);
        }
        if (exists(distWasmPath(e))) entry.wasm = distWasmPath(e);
        if (exists(dist)) {
          entry.dist = dist;
          entry.sha256 = createHash("sha256").update(readFileSync(dist)).digest("hex");
        }
        return entry;
      });
      const copied = !values.list && entries.some((x) => x.ready && engineRange(x.dir) === "zoon");
      const art = copied ? drawEnginesArt() : null;
      const artFailed = art?.state === "failed";
      if (values.json) {
        console.log(
          JSON.stringify(
            entries.map((x) => ({ ...x, dir: rel(x.dir), dist: x.dist && rel(x.dist), wasm: x.wasm && rel(x.wasm) })),
            null,
            2,
          ),
        );
      } else if (!entries.length) {
        console.log("catalog: no engines under engines/ (an engine folder has a plug.json)");
      } else {
        console.log(
          table([
            ["engine", "kind", "slot", "plug id", "version", "state", "dist sha256", "wasm"],
            ...entries.map((x) => [
              x.name,
              x.kind,
              String(x.slot ?? "?"),
              String(x.plugId ?? "?"),
              String(x.version ?? "?"),
              x.ready ? (values.list ? "ready" : "copied") : "not ready",
              x.sha256 ? `${x.sha256.slice(0, 16)}…` : "—",
              x.wasm ? "yes" : "—",
            ]),
          ]),
        );
        for (const x of entries) {
          for (const p of x.problems) console.log(`  ${x.name}: ${p}`);
          for (const w of x.warnings) console.log(`  ${x.name}: warning: ${w}`);
        }
        if (art?.state === "drawn")
          console.log("README engines art redrawn and engines badge counted: docs/images/engines*.svg, README.md");
      }
      if (art?.message) console.error(art.state === "skipped" ? `warning: ${art.message}` : art.message);
      return entries.every((x) => x.ready) && !artFailed ? EXIT.ok : EXIT.failed;
    }),
} satisfies Command;
