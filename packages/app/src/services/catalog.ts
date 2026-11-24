/** The curated engine catalog embedded at build time, plus helpers to turn entries into installable bundles. */

import { type CatalogEntry, type EngineBundle, type EngineKind, type TrackInfo, verifyEngine } from "@zoon/core";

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

/**
 * Which engines may be offered on a track: synths on synth tracks, drums on drum tracks, FX on fx 1/2 and tape, and
 * on master only the effects made for it (`"master": true`: they process in place).
 */
export function fitsTrack(entry: CatalogEntry, track: TrackInfo): boolean {
  const kind: EngineKind = entry.manifest.kind;
  const mask = entry.manifest.plug.trackmask;
  switch (track.kind) {
    case "drum":
      return kind === "drum" && (mask & (1 << track.index)) !== 0;
    case "synth":
      return kind === "synth" && (mask & (1 << track.index)) !== 0;
    case "fx":
      return kind === "fx" && (mask & (1 << track.index)) !== 0;
    case "tape":
      return kind === "fx" && (entry.manifest.tape === true || (mask & 0x400) !== 0 || (mask & 0x300) !== 0);
    case "master":
      return kind === "fx" && entry.manifest.master === true && (mask & 0x800) !== 0;
    default:
      return false;
  }
}
