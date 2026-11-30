/**
 * Tweaks (plug.json "tweaks", dev/sdk/include/opz_tweak.h): live values, snapshots, and baking them back into
 * plug.json as the device's defaults. Pure: no DOM, no storage.
 */

import { type EngineManifest, prettyJson, type TweakDef } from "@zoon/core";
import { stepsPattern } from "@zoon/core/play/tape.ts";
import type { TableValues } from "./tables.ts";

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

/**
 * Saved values for the tweaks that still exist (clamped to their current range), defaults for the others. `base`:
 * the defaults the saved values were set against; a value still at its base was never moved and takes plug.json's
 * default now, so a default changed in plug.json reaches it. Without a base every saved value stays.
 */
export function mergeTweaks(defs: readonly TweakDef[] = [], saved: TweakValues = {}, base?: TweakValues): TweakValues {
  return Object.fromEntries(
    defs.map((d) => {
      const v = saved[d.name];
      return [d.name, typeof v === "number" && v !== base?.[d.name] ? clampTweak(d, v) : d.default];
    }),
  );
}

/** The values in table order, for ws_tweak(i, v). */
export function tweakTable(defs: readonly TweakDef[] = [], values: TweakValues = {}): number[] {
  return defs.map((d) => clampTweak(d, values[d.name] ?? d.default));
}

/** How a value of a tweak or a table column reads: its label, or the number (divided by 10^decimals) and unit. */
export function formatTweak(def: Omit<TweakDef, "default">, value: number): string {
  const label = def.labels?.[value - def.min];
  if (label !== undefined) return label;
  const d = def.decimals ?? 0;
  const n = d > 0 ? (value / 10 ** d).toFixed(d) : String(value);
  return def.unit ? `${n} ${def.unit}` : n;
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

/** plug.json with the tape's grid as its "pattern", right after "tape"; none when the grid is empty. */
export function bakePattern(manifest: EngineManifest, steps: readonly number[]): EngineManifest {
  const pattern = stepsPattern(steps);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(manifest)) {
    if (k === "pattern") continue;
    out[k] = v;
    if (k === "tape" && pattern.length) out.pattern = pattern;
  }
  if (pattern.length && !("pattern" in out)) out.pattern = pattern;
  return out as unknown as EngineManifest;
}

/** plug.json as the repository writes it (biome's style; a table's rows one line each). */
export function manifestJson(manifest: EngineManifest): string {
  return prettyJson(manifest);
}

export interface Snapshot {
  name: string;
  /** ms since the epoch */
  at: number;
  tweaks: TweakValues;
  /** The tables' values, for an engine with tables. */
  tables?: TableValues;
}

/** Snapshot names are lowercase, like every name in the lab, with single spaces. */
export function snapshotName(name: string): string {
  return name.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Saved snapshots with their names lowercased (older ones kept capitals); of two that now share a name, the first.
 * Snapshots hold tweaks and tables only: the sound's bytes older ones kept are dropped.
 */
export function normaliseSnapshots(list: readonly Snapshot[]): Snapshot[] {
  const seen = new Set<string>();
  const out: Snapshot[] = [];
  for (const x of list) {
    const name = snapshotName(x.name);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const keep: Snapshot = { name, at: x.at, tweaks: x.tweaks };
    if (x.tables && typeof x.tables === "object") keep.tables = x.tables;
    out.push(name === x.name && !("params" in x) ? x : keep);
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
