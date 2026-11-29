/**
 * Tables (plug.json "tables", dev/sdk/include/opz_tweak.h): live values, the row a table shows, the cells as the
 * engine's WebAssembly build lays them out, and baking them back into plug.json. Pure: no DOM, no storage.
 */

import type { ColumnDef, EngineManifest, TableDef } from "@zoon/core";
import { FIRST_KEY, KEY_COUNT } from "@zoon/core/play/keys.ts";

/** Each table's rows of values, by table name. */
export type TableValues = Record<string, number[][]>;

/** A column's value snapped to its step and clamped to its range; `fallback` for a value that isn't a number. */
export function clampCell(col: ColumnDef, value: number, fallback = col.min): number {
  if (!Number.isFinite(value)) return fallback;
  const step = col.step && col.step > 0 ? col.step : 1;
  const snapped = col.min + Math.round((value - col.min) / step) * step;
  return Math.max(col.min, Math.min(col.max, Math.round(snapped)));
}

/** plug.json's values, copied. */
export function defaultTables(defs: readonly TableDef[] = []): TableValues {
  return Object.fromEntries(defs.map((t) => [t.name, t.values.map((r) => [...r])]));
}

/**
 * Saved values for the tables that still have the same shape (clamped to their columns' current ranges), plug.json's
 * for the others: a table whose rows or columns changed starts again from plug.json. `base`: the values the saved
 * ones were set against; a cell still at its base was never edited and takes plug.json's value now, so a cell changed
 * in plug.json reaches it. Without a base every saved cell stays.
 */
export function mergeTables(defs: readonly TableDef[] = [], saved: TableValues = {}, base?: TableValues): TableValues {
  return Object.fromEntries(
    defs.map((t) => {
      const rows = saved[t.name];
      const fits =
        Array.isArray(rows) &&
        rows.length === t.rows.length &&
        rows.every((r) => Array.isArray(r) && r.length === t.columns.length);
      return [
        t.name,
        fits
          ? rows.map((r, i) =>
              r.map((v, j) =>
                Number(v) === base?.[t.name]?.[i]?.[j]
                  ? t.values[i]![j]!
                  : clampCell(t.columns[j]!, Number(v), t.values[i]![j]),
              ),
            )
          : t.values.map((r) => [...r]),
      ];
    }),
  );
}

/** Every table's cells, table after table, row by row: the live table's layout (OPZ_TABLE_<NAME>_OFFSET). */
export function tableCells(defs: readonly TableDef[] = [], values: TableValues = {}): number[] {
  const out: number[] = [];
  for (const t of defs) {
    const rows = values[t.name];
    t.values.forEach((r, i) => {
      r.forEach((d, j) => {
        out.push(clampCell(t.columns[j]!, rows?.[i]?.[j] ?? d, d));
      });
    });
  }
  return out;
}

/** The index of one cell in `tableCells`, or −1 when the table, row or column doesn't exist. */
export function cellIndex(defs: readonly TableDef[], table: string, row: number, col: number): number {
  let offset = 0;
  for (const t of defs) {
    if (t.name === table) {
      if (row < 0 || row >= t.rows.length || col < 0 || col >= t.columns.length) return -1;
      return offset + row * t.columns.length + col;
    }
    offset += t.rows.length * t.columns.length;
  }
  return -1;
}

/** How many cells differ from plug.json, per table and in all. */
export function changedCells(defs: readonly TableDef[] = [], values: TableValues = {}): number {
  let n = 0;
  for (const t of defs) {
    t.values.forEach((r, i) => {
      r.forEach((d, j) => {
        if ((values[t.name]?.[i]?.[j] ?? d) !== d) n++;
      });
    });
  }
  return n;
}

/** How many cells of one row differ from plug.json. */
export function changedInRow(def: TableDef, values: TableValues, row: number): number {
  return (def.values[row] ?? []).filter((d, j) => (values[def.name]?.[row]?.[j] ?? d) !== d).length;
}

/** The row a "key" table shows for a note: the drum key, (note − 53) mod 24. */
export function keyRow(note: number): number {
  return (((note - FIRST_KEY) % KEY_COUNT) + KEY_COUNT) % KEY_COUNT;
}

/** plug.json with the values as the tables' values. */
export function bakeTables(manifest: EngineManifest, values: TableValues): EngineManifest {
  if (!manifest.tables) return manifest;
  return {
    ...manifest,
    tables: manifest.tables.map((t) => ({
      ...t,
      values: t.values.map((r, i) => r.map((d, j) => clampCell(t.columns[j]!, values[t.name]?.[i]?.[j] ?? d, d))),
    })),
  };
}
