/**
 * Embeds the curated engine catalog into the app at build time as the virtual module `virtual:op-zoo-catalog`.
 *
 * - Released: every `engines/<name>/` with `plug.json`, its presets file and `dist/<name>.engine` (written by
 *   `npm run opz -- catalog`). Test plug ids (62900–62999) are never released.
 * - Dev server only (`npm run dev`): engines still in progress are added from `build/<name>.engine` (written by
 *   `npm run opz -- build`), test ids included, so a fresh build can be tried on an OP-Z.
 *
 * Every binary is checked with the OP-Z loader's rules (`verifyEngine`); a bad one fails the build.
 */

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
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
}

export function readCatalog(enginesDir: string, options: CatalogOptions = {}): CatalogEntry[] {
  if (!existsSync(enginesDir)) return [];
  const entries: CatalogEntry[] = [];
  for (const folder of readdirSync(enginesDir).sort()) {
    const dir = join(enginesDir, folder);
    const manifestPath = join(dir, "plug.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as EngineManifest;
    const released = join(dir, "dist", `${manifest.name}.engine`);
    const built = join(dir, "build", `${manifest.name}.engine`);
    const isTest = manifest.plug.id >= PLUG_IDS.test.first;
    const enginePath =
      options.includeBuilds && existsSync(built) ? built : !isTest && existsSync(released) ? released : null;
    if (!enginePath) continue;
    const engine = readFileSync(enginePath);
    const report = verifyEngine(new Uint8Array(engine), manifest);
    if (!report.ok) {
      throw new Error(`engines/${folder}: ${enginePath} fails the OP-Z loader checks: ${report.errors.join("; ")}`);
    }
    const presets = JSON.parse(readFileSync(join(dir, manifest.presets ?? "presets.json"), "utf8"));
    const readme = join(dir, "README.md");
    entries.push({
      manifest: enginePath === built ? { ...manifest, summary: `${manifest.summary} · dev build` } : manifest,
      presets,
      engine: engine.toString("base64"),
      sha256: createHash("sha256").update(engine).digest("hex"),
      description: existsSync(readme) ? firstParagraph(readFileSync(readme, "utf8")) : undefined,
    });
  }
  return entries;
}

export function catalogPlugin(enginesDir = resolve(import.meta.dirname, "../../../engines")): Plugin {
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
      const catalog = readCatalog(enginesDir, { includeBuilds });
      for (const entry of catalog) this.addWatchFile(join(enginesDir, entry.manifest.name, "plug.json"));
      return `export default ${JSON.stringify(catalog)};`;
    },
  };
}
