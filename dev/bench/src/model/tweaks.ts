/**
 * Tweaks (plug.json "tweaks", dev/sdk/include/opz_tweak.h): live values, snapshots, and baking them back into
 * plug.json as the device's defaults. Pure: no DOM, no storage.
 */

import type { EngineManifest, TweakDef } from "@op-zoo/opz";

export type TweakValues = Record<string, number>;

export function clampTweak(def: TweakDef, value: number): number {
  if (!Number.isFinite(value)) return def.default;
  const step = def.step && def.step > 0 ? def.step : 1;
  const snapped = def.min + Math.round((value - def.min) / step) * step;
  return Math.max(def.min, Math.min(def.max, Math.round(snapped)));
}

export function defaultTweaks(defs: readonly TweakDef[] = []): TweakValues {
  return Object.fromEntries(defs.map((d) => [d.name, d.default]));
}

/** Saved values for the tweaks that still exist (clamped to their current range), defaults for the others. */
export function mergeTweaks(defs: readonly TweakDef[] = [], saved: TweakValues = {}): TweakValues {
  return Object.fromEntries(
    defs.map((d) => [d.name, typeof saved[d.name] === "number" ? clampTweak(d, saved[d.name]!) : d.default]),
  );
}

/** The values in table order, for ws_tweak(i, v). */
export function tweakTable(defs: readonly TweakDef[] = [], values: TweakValues = {}): number[] {
  return defs.map((d) => clampTweak(d, values[d.name] ?? d.default));
}

/** How a value reads: its label, or the number and unit. */
export function formatTweak(def: TweakDef, value: number): string {
  const label = def.labels?.[value - def.min];
  if (label !== undefined) return label;
  return def.unit ? `${value} ${def.unit}` : String(value);
}

export interface TweakChange {
  name: string;
  from: number;
  to: number;
}

/** Tweaks whose value differs from plug.json's default. */
export function changedTweaks(defs: readonly TweakDef[] = [], values: TweakValues = {}): TweakChange[] {
  return defs
    .map((d) => ({ name: d.name, from: d.default, to: clampTweak(d, values[d.name] ?? d.default) }))
    .filter((c) => c.from !== c.to);
}

/** plug.json with the values as the new defaults, formatted as the repository writes JSON (2 spaces, newline). */
export function bakeTweaks(manifest: EngineManifest, values: TweakValues): EngineManifest {
  return {
    ...manifest,
    tweaks: manifest.tweaks?.map((d) => ({ ...d, default: clampTweak(d, values[d.name] ?? d.default) })),
  };
}

export function manifestJson(manifest: EngineManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** A unified-style diff of the "default" lines that change, for review before writing plug.json. */
export function bakeDiff(defs: readonly TweakDef[] = [], values: TweakValues = {}): string {
  return changedTweaks(defs, values)
    .map((c) => `  ${c.name}\n-   "default": ${c.from},\n+   "default": ${c.to},`)
    .join("\n");
}

export interface Snapshot {
  name: string;
  /** ms since the epoch */
  at: number;
  tweaks: TweakValues;
  /** The engine track's 18 bytes when it was taken. */
  params?: number[];
}

/** A snapshot list as JSON for export, newest first. */
export function snapshotsJson(engine: string, snapshots: readonly Snapshot[]): string {
  return `${JSON.stringify({ engine, snapshots: [...snapshots].sort((a, b) => b.at - a.at) }, null, 2)}\n`;
}

/** Snapshot names are lowercase, like every name in the bench, with single spaces. */
export function snapshotName(name: string): string {
  return name.toLowerCase().replace(/\s+/g, " ").trim();
}

/** Saved snapshots with their names lowercased (older ones kept capitals); of two that now share a name, the first. */
export function normaliseSnapshots(list: readonly Snapshot[]): Snapshot[] {
  const seen = new Set<string>();
  const out: Snapshot[] = [];
  for (const x of list) {
    const name = snapshotName(x.name);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name === x.name ? x : { ...x, name });
  }
  return out;
}

/** The name a new snapshot gets unless one is typed: "snapshot N", the first N not taken. */
export function defaultSnapshotName(list: readonly Snapshot[]): string {
  const taken = new Set(list.map((x) => x.name));
  let n = list.length + 1;
  while (taken.has(`snapshot ${n}`)) n++;
  return `snapshot ${n}`;
}
