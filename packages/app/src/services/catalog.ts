/** The curated engine catalog embedded at build time, plus helpers to turn entries into installable bundles. */

import { type CatalogEntry, type EngineBundle, verifyEngine } from "@zoon/core";

export function catalogByPlugId(entries: readonly CatalogEntry[], plugId: number): CatalogEntry | undefined {
  return entries.find((e) => e.manifest.plug.id === plugId);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Synthetic entries of the demo catalog: not real engines, never verified, demo OP-Z only. */
export function isDemoEntry(entry: CatalogEntry): boolean {
  return entry.sha256 === "demo";
}

/** The installable bundle, checked with the OP-Z loader's rules first (a damaged binary never reaches a device). */
export function bundleFromCatalog(entry: CatalogEntry): EngineBundle {
  const bundle = { manifest: entry.manifest, presets: entry.presets, engine: base64ToBytes(entry.engine) };
  if (!isDemoEntry(entry)) {
    const report = verifyEngine(bundle.engine, entry.manifest);
    if (!report.ok) {
      throw new Error(
        `${entry.manifest.plug.name} failed the engine checks (${report.errors.join("; ")}). Nothing was sent.`,
      );
    }
  }
  return bundle;
}
