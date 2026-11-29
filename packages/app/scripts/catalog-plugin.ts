/**
 * Embeds the curated engine catalog into the app at build time as the virtual module `virtual:zoon-catalog`.
 *
 * - Released: every `engines/<name>/` with `plug.json`, its presets file and `dist/<name>.engine` (written by
 *   `npm run opz -- catalog`, which checks the release first), under the plug id it was tested with.
 * - Dev server only (`npm run dev`): engines still in progress are added from `build/<name>.engine` (written by
 *   `npm run opz -- build`), so a fresh build can be tried on an OP-Z; so are the test engines of
 *   `dev/engines/test/` (they share one probe identity: the newest build wins).
 *
 * Each entry also carries the engine's `icon.svg`, its row of the status table in `engines/README.md` (its status
 * and the row's place) and its WebAssembly build for the engines page's player: `dist/<name>.wasm` (written by `opz
 * catalog`), on the dev server the lab's `build/wasm/` module when it is newer (an effect's with its source synth
 * linked in). Every binary is checked with the OP-Z loader's rules (`verifyEngine`); a bad one fails the build.
 */

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import {
  type CatalogEntry,
  type EngineManifest,
  type EngineStatus,
  isEngineStatus,
  parseEngineStatus,
  svgIconProblems,
  verifyEngine,
} from "@zoon/core";
import type { Plugin } from "vite";

const VIRTUAL_ID = "virtual:zoon-catalog";
/** The synth an effect's module links in as its source (packages/cli/src/engine/wasm.ts PLAYER_SOURCE). */
const PLAYER_SOURCE = "supasaw";
const RESOLVED_ID = `\0${VIRTUAL_ID}`;

function firstParagraph(markdown: string): string | undefined {
  const blocks = markdown
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter((b) => b && !b.startsWith("#") && !b.startsWith("|") && !b.startsWith("```") && !b.startsWith(">"));
  return blocks[0]?.replace(/\s+/g, " ");
}

export interface CatalogOptions {
  /** Also embed work in progress from `build/` (dev server). */
  includeBuilds?: boolean;
  /**
   * With `includeBuilds`: also embed the builds of the test engines in this folder (`dev/engines/test/`). They share
   * one probe identity (one plug id), so only the newest build per plug id is kept, and never one whose id an engine
   * of the catalog already has.
   */
  testEnginesDir?: string;
}

/** A catalog entry, the folder it came from and the files it was read from (the dev server reloads when one changes). */
interface Found {
  entry: CatalogEntry;
  folder: string;
  mtimeMs: number;
  files: string[];
}

/** The files `dir`'s entry is read from: a rebuilt binary or saved presets must reach the app, not only plug.json. */
function sources(dir: string, manifest: EngineManifest, enginePath: string, wasmPath?: string): string[] {
  const optional = ["icon.svg", "README.md"].map((f) => join(dir, f)).filter((f) => existsSync(f));
  const wasm = wasmPath ? [wasmPath] : [];
  return [join(dir, "plug.json"), join(dir, manifest.presets ?? "presets.json"), enginePath, ...optional, ...wasm];
}

/**
 * The player's module of the engine in `dir`: `dist/<name>.wasm`, or with `includeBuilds` the lab's build of it
 * (`build/wasm/<name>.wasm`, an effect's `<name>+supasaw.wasm`) when that one is newer.
 */
function findWasm(dir: string, manifest: EngineManifest, includeBuilds: boolean): string | undefined {
  const dist = join(dir, "dist", `${manifest.name}.wasm`);
  const lab = join(dir, "build", "wasm", `${manifest.name}${manifest.kind === "fx" ? `+${PLAYER_SOURCE}` : ""}.wasm`);
  const found = [dist, ...(includeBuilds ? [lab] : [])].filter((f) => existsSync(f));
  return found.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
}

/** Its row of the status table in `engines/README.md`: the engine's status and the row's place. */
interface Row {
  status?: EngineStatus;
  order: number;
}

/** The entry of the engine folder `dir` (`where` names it in errors), its binary and a dev label. */
function entryFrom(
  dir: string,
  where: string,
  manifest: EngineManifest,
  enginePath: string,
  label: string | null,
  row?: Row,
  wasmPath?: string,
): CatalogEntry {
  const engine = readFileSync(enginePath);
  const report = verifyEngine(new Uint8Array(engine), manifest);
  if (!report.ok) {
    throw new Error(`${where}: ${enginePath} fails the OP-Z loader checks: ${report.errors.join("; ")}`);
  }
  const presets = JSON.parse(readFileSync(join(dir, manifest.presets ?? "presets.json"), "utf8"));
  const readme = join(dir, "README.md");
  const entry: CatalogEntry = {
    manifest,
    presets,
    engine: engine.toString("base64"),
    sha256: createHash("sha256").update(engine).digest("hex"),
    description: existsSync(readme) ? firstParagraph(readFileSync(readme, "utf8")) : undefined,
  };
  const icon = readIcon(dir, where);
  if (icon) entry.icon = icon;
  if (row?.status) entry.status = row.status;
  if (row) entry.order = row.order;
  if (label) entry.label = label;
  if (wasmPath) {
    entry.wasm = readFileSync(wasmPath).toString("base64");
    if (manifest.kind === "fx") entry.wasmSource = PLAYER_SOURCE;
  }
  return entry;
}

/** The folder's icon.svg; one opz catalog would refuse is left out (with a warning), never embedded. */
function readIcon(dir: string, where: string): string | undefined {
  const file = join(dir, "icon.svg");
  if (!existsSync(file)) return undefined;
  const svg = readFileSync(file, "utf8");
  const problems = svgIconProblems(svg);
  if (problems.length) {
    console.warn(`${where}/icon.svg left out: ${problems.join("; ")}`);
    return undefined;
  }
  return svg;
}

/** Each engine's row of the table in `engines/README.md`. */
function readRows(enginesDir: string): Map<string, Row> {
  const file = join(enginesDir, "README.md");
  const rows = existsSync(file) ? parseEngineStatus(readFileSync(file, "utf8")) : [];
  return new Map(
    rows.map((r, order) => [r.engine, isEngineStatus(r.status) ? { status: r.status, order } : { order }] as const),
  );
}

function folders(dir: string): string[] {
  return existsSync(dir)
    ? readdirSync(dir)
        .sort()
        .filter((f) => existsSync(join(dir, f, "plug.json")))
    : [];
}

function readManifest(dir: string): EngineManifest {
  return JSON.parse(readFileSync(join(dir, "plug.json"), "utf8")) as EngineManifest;
}

function findEngines(enginesDir: string, options: CatalogOptions): Found[] {
  const found: Found[] = [];
  const rows = readRows(enginesDir);
  for (const folder of folders(enginesDir)) {
    const dir = join(enginesDir, folder);
    const manifest = readManifest(dir);
    const released = join(dir, "dist", `${manifest.name}.engine`);
    const built = join(dir, "build", `${manifest.name}.engine`);
    const enginePath = options.includeBuilds && existsSync(built) ? built : existsSync(released) ? released : null;
    if (!enginePath) continue;
    const label = enginePath === built ? "dev build" : null;
    const wasm = findWasm(dir, manifest, !!options.includeBuilds);
    const entry = entryFrom(dir, `engines/${folder}`, manifest, enginePath, label, rows.get(manifest.name), wasm);
    found.push({
      entry,
      folder: dir,
      mtimeMs: statSync(enginePath).mtimeMs,
      files: sources(dir, manifest, enginePath, wasm),
    });
  }
  return found;
}

function findTestEngines(testDir: string, taken: ReadonlySet<number>): Found[] {
  const newest = new Map<number, Found>();
  for (const folder of folders(testDir)) {
    const dir = join(testDir, folder);
    const manifest = readManifest(dir);
    const built = join(dir, "build", `${manifest.name}.engine`);
    if (!existsSync(built) || taken.has(manifest.plug.id)) continue;
    const mtimeMs = statSync(built).mtimeMs;
    const best = newest.get(manifest.plug.id);
    if (best && best.mtimeMs >= mtimeMs) continue;
    const entry = entryFrom(dir, `dev/engines/test/${folder}`, manifest, built, `test engine ${folder}`);
    newest.set(manifest.plug.id, { entry, folder: dir, mtimeMs, files: sources(dir, manifest, built) });
  }
  return [...newest.values()];
}

function find(enginesDir: string, options: CatalogOptions): Found[] {
  const found = findEngines(enginesDir, options);
  if (options.includeBuilds && options.testEnginesDir) {
    const taken = new Set(found.map((f) => f.entry.manifest.plug.id));
    found.push(...findTestEngines(options.testEnginesDir, taken));
  }
  return found;
}

export function readCatalog(enginesDir: string, options: CatalogOptions = {}): CatalogEntry[] {
  return find(enginesDir, options).map((f) => f.entry);
}

const SOURCE =
  /^(README\.md|[^/]+\/([^/]+\.json|icon\.svg|README\.md)|[^/]+\/(build|dist)\/[^/]+\.(engine|wasm)|[^/]+\/build\/wasm\/[^/+]+(\+supasaw)?\.wasm)$/;

/** Whether `file`, in one of `dirs`, is a file the catalog reads or would read once it exists. */
export function isCatalogSource(file: string, dirs: readonly string[]): boolean {
  return dirs.some((dir) => {
    const rel = relative(dir, file).split(sep).join("/");
    return !rel.startsWith("..") && SOURCE.test(rel);
  });
}

export function catalogPlugin(
  enginesDir = resolve(import.meta.dirname, "../../../engines"),
  testEnginesDir = resolve(import.meta.dirname, "../../../dev/engines/test"),
): Plugin {
  let includeBuilds = false;
  return {
    name: "zoon-catalog",
    configResolved(config) {
      includeBuilds = config.command === "serve" && config.mode !== "test";
    },
    // load() can only watch files that exist: a new icon, build, release or engine folder must reload the catalog too.
    configureServer(server) {
      if (!includeBuilds) return;
      const dirs = [enginesDir, testEnginesDir];
      server.watcher.add(dirs);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const reload = (file: string) => {
        if (!isCatalogSource(file, dirs)) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          const client = server.environments.client;
          const mod = client.moduleGraph.getModuleById(RESOLVED_ID);
          if (!mod) return;
          client.moduleGraph.invalidateModule(mod);
          client.hot.send({ type: "full-reload" });
        }, 100);
      };
      server.watcher.on("add", reload);
      server.watcher.on("unlink", reload);
    },
    resolveId(id) {
      return id === VIRTUAL_ID ? RESOLVED_ID : undefined;
    },
    load(id) {
      if (id !== RESOLVED_ID) return undefined;
      const found = find(enginesDir, { includeBuilds, testEnginesDir });
      for (const f of found) for (const file of f.files) this.addWatchFile(file);
      if (existsSync(join(enginesDir, "README.md"))) this.addWatchFile(join(enginesDir, "README.md"));
      return `export default ${JSON.stringify(found.map((f) => f.entry))};`;
    },
  };
}
