import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  pickPlugId,
  pickSlot,
  plugIdRefusal,
  readAllocations,
  recordAllocation,
  slotRefusal,
  usedResources,
} from "../../src/engine/allocations.ts";
import { paths } from "../../src/engine/util.ts";
import { fakeRoot, removeScratch } from "./helpers.ts";

const root = fakeRoot("alloc");
afterAll(() => removeScratch(root));

describe("allocation table", () => {
  it("starts empty and records rows", () => {
    expect(readAllocations(root)).toEqual([]);
    recordAllocation({ slot: 58, engine: "fuzz", plugId: 62900, kind: "fx", status: "scaffolded" }, root);
    recordAllocation({ slot: 26, engine: "bass", plugId: 62901, kind: "synth", status: "scaffolded" }, root);
    expect(readAllocations(root)).toEqual([
      { slot: 58, engine: "fuzz", plugId: 62900, kind: "fx", status: "scaffolded" },
      { slot: 26, engine: "bass", plugId: 62901, kind: "synth", status: "scaffolded" },
    ]);
    const text = readFileSync(paths(root).slotsTable, "utf8");
    expect(text).toContain("| 58 | 5 KB | `fuzz` | 62900 | fx | scaffolded |");
    expect(text.endsWith("\n")).toBe(true);
  });

  it("counts table rows and engines/*/plug.json as used", () => {
    writeFileSync(join(root, "engines", "x.txt"), "");
    const used = usedResources(root);
    expect([...used.slots.keys()].sort()).toEqual([26, 58]);
    expect(used.ids.get(62901)).toBe("bass");
  });

  it("does not reserve inactive engines", () => {
    const dir = join(root, "dev", "engines", "inactive", "parked");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "plug.json"), JSON.stringify({ name: "parked", memoryslot: 57, plug: { id: 62950 } }));
    const used = usedResources(root);
    expect(used.slots.has(57)).toBe(false);
    expect(used.ids.has(62950)).toBe(false);
  });
});

describe("picking", () => {
  it("takes zoon's slots top down and skips used ones", () => {
    const used = new Map<number, string>();
    expect(pickSlot(used, 5)).toBe(87);
    used.set(87, "a");
    expect(pickSlot(used, 5)).toBe(86);
    expect(pickSlot(used, 10)).toBe(57);
    used.set(57, "b");
    expect(pickSlot(used, 10)).toBe(56);
    expect(pickSlot(used, 50)).toBe(7);
    used.set(7, "c");
    expect(pickSlot(used, 50)).toBe(6);
  });

  it("leaves a slot TE's unreleased engines share to a name that loads after theirs", () => {
    const used = new Map<number, string>([7, 6, 5, 2, 1].map((s) => [s, "x"] as const));
    expect(pickSlot(used, 50, "kit")).toBeNull();
    expect(pickSlot(used, 50, "zap")).toBe(3);
    expect(slotRefusal(3, used, "kit")).toMatch(/unreleased lead on some units: it loads after kit/);
    expect(slotRefusal(3, used, "lead2")).toBeNull();
    expect(slotRefusal(17, used, "echo")).toMatch(/fmedit2/);
    const tenKb = new Map<number, string>(
      [
        57, 56, 55, 54, 53, 52, 51, 50, 49, 48, 47, 46, 45, 44, 43, 42, 41, 40, 39, 38, 37, 36, 35, 34, 33, 32, 31, 30,
        29, 28, 26, 25, 24, 23, 22, 21, 20, 19, 15, 14, 12, 11,
      ].map((s) => [s, "x"] as const),
    );
    expect(pickSlot(tenKb, 10, "zap")).toBe(8);
  });

  it("refuses TE, used, aliasing and the other range's slots", () => {
    const used = new Map([[87, "fuzz"]]);
    expect(slotRefusal(87, used)).toMatch(/taken by fuzz/);
    expect(slotRefusal(61, used)).toMatch(/teenage engineering/);
    expect(slotRefusal(84, used)).toBeNull();
    expect(slotRefusal(95, used)).toMatch(/the community's/);
    expect(slotRefusal(255, used, undefined, "community")).toBeNull();
    expect(slotRefusal(256, used)).toMatch(/aliases slot 0/);
    expect(slotRefusal(0, used)).toMatch(/never use it/);
    expect(slotRefusal(25, used)).toBeNull();
  });

  it("picks plug ids in order from 62900, then from 62000, never a sample plug's", () => {
    const used = new Map([[62900, "a"]]);
    expect(pickPlugId(used)).toBe(62901);
    const full = new Map(Array.from({ length: 50 }, (_, i) => [62900 + i, "x"] as const));
    expect(pickPlugId(full)).toBe(62000);
    expect(plugIdRefusal(62900, used)).toMatch(/taken by a/);
    expect(plugIdRefusal(61000, used)).toMatch(/outside zoon's range 62000–62999/);
    expect(plugIdRefusal(62950, used)).toMatch(/is a sample plug's/);
    expect(plugIdRefusal(62005, used)).toBeNull();
  });
});
