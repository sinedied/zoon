/**
 * Embeds the curated engine catalog into the app at build time as the virtual module `virtual:op-zoo-catalog`.
 * An engine is published when `engines/<name>/` has `plug.json`, its presets file and `dist/<name>.engine`
 * (written by `npm run opz -- catalog`). Test plug ids (62900–62999) are never embedded.
 */

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Plugin } from "vite";

const VIRTUAL_ID = "virtual:op-zoo-catalog";
const RESOLVED_ID = `\0${VIRTUAL_ID}`;

interface CatalogEntryJson {
  manifest: { name: string; presets: string; plug: { id: number } };
  presets: unknown[];
  engine: string;
  sha256: string;
  description?: string;
}

function firstParagraph(markdown: string): string | undefined {
  const blocks = markdown
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter((b) => b && !b.startsWith("#") && !b.startsWith("|") && !b.startsWith("```") && !b.startsWith(">"));
  return blocks[0]?.replace(/\s+/g, " ");
}

export function readCatalog(enginesDir: string): CatalogEntryJson[] {
  if (!existsSync(enginesDir)) return [];
  const entries: CatalogEntryJson[] = [];
  for (const name of readdirSync(enginesDir).sort()) {
    const dir = join(enginesDir, name);
    const manifestPath = join(dir, "plug.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const enginePath = join(dir, "dist", `${manifest.name}.engine`);
    if (!existsSync(enginePath)) continue;
    if (manifest.plug.id >= 62900) continue;
    const engine = readFileSync(enginePath);
    const presets = JSON.parse(readFileSync(join(dir, manifest.presets ?? "presets.json"), "utf8"));
    const readme = join(dir, "README.md");
    entries.push({
      manifest,
      presets,
      engine: engine.toString("base64"),
      sha256: createHash("sha256").update(engine).digest("hex"),
      description: existsSync(readme) ? firstParagraph(readFileSync(readme, "utf8")) : undefined,
    });
  }
  return entries;
}

export function catalogPlugin(enginesDir = resolve(import.meta.dirname, "../../engines")): Plugin {
  return {
    name: "op-zoo-catalog",
    resolveId(id) {
      return id === VIRTUAL_ID ? RESOLVED_ID : undefined;
    },
    load(id) {
      if (id !== RESOLVED_ID) return undefined;
      const catalog = readCatalog(enginesDir);
      for (const entry of catalog) this.addWatchFile(join(enginesDir, entry.manifest.name, "plug.json"));
      return `export default ${JSON.stringify(catalog)};`;
    },
  };
}
