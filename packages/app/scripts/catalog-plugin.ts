/**
 * Embeds the curated engine catalog into the app at build time as the virtual module `virtual:op-zoo-catalog`.
 *
 * - Released: every `engines/<name>/` with `plug.json`, its presets file and `dist/<name>.engine` (written by
 *   `npm run opz -- catalog`). Test plug ids (62900–62999) are never released.
 * - Dev server only (`npm run dev`): engines still in progress are added from `build/<name>.engine` (written by
 *   `npm run opz -- build`), test ids included, so a fresh build can be tried on an OP-Z; so are the test engines of
 *   `dev/test-engines/` (they share one probe identity: the newest build wins).
 *
 * Every binary is checked with the OP-Z loader's rules (`verifyEngine`); a bad one fails the build.
 */

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { type CatalogEntry, type EngineManifest, PLUG_IDS, verifyEngine } from "@op-zoo/core";
import type { Plugin } from "vite";

const VIRTUAL_ID = "virtual:op-zoo-catalog";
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
   * With `includeBuilds`: also embed the builds of the test engines in this folder (`dev/test-engines/`). They share
   * one probe identity (one plug id), so only the newest build per plug id is kept, and never one whose id an engine
   * of the catalog already has.
   */
  testEnginesDir?: string;
}

/** A catalog entry and the folder it came from. */
interface Found {
  entry: CatalogEntry;
  folder: string;
  mtimeMs: number;
}

/** The entry of the engine folder `dir` (`where` names it in errors), its binary and a summary label. */
function entryFrom(
  dir: string,
  where: string,
  manifest: EngineManifest,
  enginePath: string,
  label: string | null,
): CatalogEntry {
  const engine = readFileSync(enginePath);
  const report = verifyEngine(new Uint8Array(engine), manifest);
  if (!report.ok) {
    throw new Error(`${where}: ${enginePath} fails the OP-Z loader checks: ${report.errors.join("; ")}`);
  }
  const presets = JSON.parse(readFileSync(join(dir, manifest.presets ?? "presets.json"), "utf8"));
  const readme = join(dir, "README.md");
  return {
    manifest: label ? { ...manifest, summary: `${manifest.summary} · ${label}` } : manifest,
    presets,
    engine: engine.toString("base64"),
    sha256: createHash("sha256").update(engine).digest("hex"),
    description: existsSync(readme) ? firstParagraph(readFileSync(readme, "utf8")) : undefined,
  };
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
  for (const folder of folders(enginesDir)) {
    const dir = join(enginesDir, folder);
    const manifest = readManifest(dir);
    const released = join(dir, "dist", `${manifest.name}.engine`);
    const built = join(dir, "build", `${manifest.name}.engine`);
    const isTest = manifest.plug.id >= PLUG_IDS.test.first;
    const enginePath =
      options.includeBuilds && existsSync(built) ? built : !isTest && existsSync(released) ? released : null;
    if (!enginePath) continue;
    const entry = entryFrom(dir, `engines/${folder}`, manifest, enginePath, enginePath === built ? "dev build" : null);
    found.push({ entry, folder: dir, mtimeMs: statSync(enginePath).mtimeMs });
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
    const entry = entryFrom(dir, `dev/test-engines/${folder}`, manifest, built, `test engine ${folder}`);
    newest.set(manifest.plug.id, { entry, folder: dir, mtimeMs });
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

export function catalogPlugin(
  enginesDir = resolve(import.meta.dirname, "../../../engines"),
  testEnginesDir = resolve(import.meta.dirname, "../../../dev/test-engines"),
): Plugin {
  let includeBuilds = false;
  return {
    name: "op-zoo-catalog",
    configResolved(config) {
      includeBuilds = config.command === "serve" && config.mode !== "test";
    },
    resolveId(id) {
      return id === VIRTUAL_ID ? RESOLVED_ID : undefined;
    },
    load(id) {
      if (id !== RESOLVED_ID) return undefined;
      const found = find(enginesDir, { includeBuilds, testEnginesDir });
      for (const f of found) this.addWatchFile(join(f.folder, "plug.json"));
      return `export default ${JSON.stringify(found.map((f) => f.entry))};`;
    },
  };
}
