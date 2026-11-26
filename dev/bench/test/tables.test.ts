import { type EngineManifest, type TableDef, validateManifest } from "@zoon/core";
import { describe, expect, it } from "vitest";
import {
  bakeTables,
  cellIndex,
  changedCells,
  changedInRow,
  clampCell,
  defaultTables,
  keyRow,
  mergeTables,
  tableCells,
} from "../src/model/tables.ts";
import { formatTweak, manifestJson } from "../src/model/tweaks.ts";

const KIT: TableDef = {
  name: "kit",
  follow: "key",
  rows: Array.from({ length: 24 }, (_, i) => `key ${i + 1}`),
  columns: [
    { name: "model", min: 0, max: 2, labels: ["kick", "snare", "hat"] },
    { name: "decay", min: 10, max: 30000, step: 10, unit: "ms", decimals: 1 },
  ],
  values: Array.from({ length: 24 }, (_, i) => [i % 3, 100 + 10 * i]),
};
const ZONES: TableDef = {
  name: "zones",
  rows: ["a", "b"],
  columns: [{ name: "cents", min: -1200, max: 1200 }],
  values: [[0], [-300]],
};
const DEFS = [KIT, ZONES];

describe("tables", () => {
  it("clamps a cell to its column and snaps it to the step", () => {
    expect(clampCell(KIT.columns[1]!, 30005)).toBe(30000);
    expect(clampCell(KIT.columns[1]!, 104)).toBe(100);
    expect(clampCell(KIT.columns[1]!, 0)).toBe(10);
    expect(clampCell(KIT.columns[1]!, Number.NaN, 250)).toBe(250);
  });

  it("starts from plug.json and keeps saved values only for a table of the same shape", () => {
    const d = defaultTables(DEFS);
    expect(d.zones).toEqual([[0], [-300]]);
    d.zones![0]![0] = 5;
    expect(ZONES.values[0]![0]).toBe(0);
    const saved = { kit: KIT.values.map((r, i) => (i === 3 ? [2, 99999] : r)), zones: [[1, 2]], gone: [[1]] };
    const merged = mergeTables(DEFS, saved);
    expect(merged.kit![3]).toEqual([2, 30000]);
    expect(merged.zones).toEqual([[0], [-300]]);
    expect(Object.keys(merged)).toEqual(["kit", "zones"]);
  });

  it("moves the cells still at their base (never edited) with plug.json, and keeps the edited ones", () => {
    const base = { zones: [[0], [-300]] };
    const saved = { zones: [[0], [450]] };
    const now = [{ ...ZONES, values: [[100], [-600]] }];
    expect(mergeTables(now, saved, base).zones).toEqual([[100], [450]]);
    expect(mergeTables(now, saved).zones).toEqual([[0], [450]]);
  });

  it("lays the cells out table after table, row by row, as the live table", () => {
    const values = defaultTables(DEFS);
    values.zones![1]![0] = 700;
    const cells = tableCells(DEFS, values);
    expect(cells).toHaveLength(24 * 2 + 2);
    expect(cells.slice(0, 4)).toEqual([0, 100, 1, 110]);
    expect(cells.slice(-2)).toEqual([0, 700]);
    expect(cellIndex(DEFS, "kit", 1, 1)).toBe(3);
    expect(cellIndex(DEFS, "zones", 1, 0)).toBe(49);
    expect(cellIndex(DEFS, "zones", 2, 0)).toBe(-1);
    expect(cellIndex(DEFS, "nope", 0, 0)).toBe(-1);
  });

  it("counts the changes, in all and in a row", () => {
    const values = defaultTables(DEFS);
    expect(changedCells(DEFS, values)).toBe(0);
    values.kit![5]![1] = 990;
    values.zones![0]![0] = 1;
    expect(changedCells(DEFS, values)).toBe(2);
    expect(changedInRow(KIT, values, 5)).toBe(1);
    expect(changedInRow(KIT, values, 4)).toBe(0);
  });

  it("follows the drum key: (note − 53) mod 24, octaves included", () => {
    expect(keyRow(53)).toBe(0);
    expect(keyRow(76)).toBe(23);
    expect(keyRow(77)).toBe(0);
    expect(keyRow(29 + 4)).toBe(4);
  });

  it("shows decimals and units", () => {
    expect(formatTweak(KIT.columns[1]!, 2205)).toBe("220.5 ms");
    expect(formatTweak(KIT.columns[0]!, 1)).toBe("snare");
  });

  it("bakes the values into plug.json, each row on one line", () => {
    const manifest = {
      name: "tablekit",
      kind: "drum",
      summary: "A kit.",
      memoryslot: 24,
      engine_version: 1,
      plug: { id: 62903, version: 1, name: "tablekit", trackmask: 15, flags: 8, parameter_names: ["pitch", "shape"] },
      presets: "presets.json",
      tables: DEFS,
    } as EngineManifest;
    const values = defaultTables(DEFS);
    values.kit![0]![1] = 4321;
    const baked = bakeTables(manifest, values);
    expect(baked.tables![0]!.values[0]).toEqual([0, 4320]);
    expect(baked.tables![1]).toEqual(ZONES);
    expect(validateManifest(baked).errors).toEqual([]);
    const json = manifestJson(baked);
    expect(json).toContain("\n        [0, 4320],\n        [1, 110],\n");
    expect(JSON.parse(json)).toEqual(baked);
    expect(bakeTables({ ...manifest, tables: undefined }, values).tables).toBeUndefined();
  });
});
