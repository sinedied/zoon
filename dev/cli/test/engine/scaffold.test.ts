import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { validateManifest, validatePresets } from "@op-zoo/core";
import { afterAll, describe, expect, it } from "vitest";
import { readAllocations } from "../../src/engine/allocations.ts";
import { planScaffold, scaffold } from "../../src/engine/scaffold.ts";
import { fakeRoot, removeScratch } from "./helpers.ts";

const root = fakeRoot("scaffold");
afterAll(() => removeScratch(root));
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));

describe("opz new", () => {
  it("scaffolds a synth with the first test id and the 5 KB slot", () => {
    const plan = planScaffold({ name: "bass_one", kind: "synth" }, root);
    expect(plan).toMatchObject({ name: "bass_one", kind: "synth", slot: 58, classKb: 5, plugId: 62900 });
    const files = scaffold(plan, root);
    const dir = join(root, "engines", "bass_one");
    for (const f of [
      "bass_one.c",
      "plug.json",
      "presets.json",
      "README.md",
      "tests/basic.scn",
      "tests/golden/basic.sha256",
    ]) {
      expect(existsSync(join(dir, f)), f).toBe(true);
      if (!f.endsWith(".sha256")) expect(files).toContain(join(dir, f));
    }
    expect(existsSync(join(dir, "engine.c"))).toBe(false);
    const m = json(join(dir, "plug.json"));
    expect(m).toMatchObject({ name: "bass_one", kind: "synth", memoryslot: 58, plug: { id: 62900, name: "bass_one" } });
    expect(validateManifest(m)).toEqual({ errors: [], warnings: [] });
    expect(validatePresets(json(join(dir, "presets.json")), "synth").errors).toEqual([]);
    expect(readFileSync(join(dir, "bass_one.c"), "utf8")).toContain("bass_one — a synth");
    const readme = readFileSync(join(dir, "README.md"), "utf8");
    expect(readme).toContain("| Slot | 58 (5 KB) |");
    expect(readme).toContain("| Plug id | 62900 |");
    expect(readme).not.toMatch(/my_engine|@SLOT@|@PLUG_ID@/);
    expect(readAllocations(root)).toEqual([
      { slot: 58, engine: "bass_one", plugId: 62900, kind: "synth", status: "scaffolded" },
    ]);
  });

  it("falls back to the 10 KB class when the 5 KB one is full", () => {
    const plan = planScaffold({ name: "kick_one", kind: "drum" }, root);
    expect(plan).toMatchObject({ slot: 26, classKb: 10, plugId: 62901 });
    scaffold(plan, root);
    expect(json(join(root, "engines", "kick_one", "plug.json")).plug.trackmask).toBe(15);
  });

  it("honours --size and --slot, and records nothing on a dry run", () => {
    expect(planScaffold({ name: "big", kind: "fx", size: 50 }, root)).toMatchObject({ slot: 1, classKb: 50 });
    expect(planScaffold({ name: "big", kind: "fx", size: 10 }, root)).toMatchObject({ slot: 25 });
    expect(planScaffold({ name: "big", kind: "fx", slot: 8 }, root)).toMatchObject({ slot: 8, classKb: 10 });
    expect(() => planScaffold({ name: "big", kind: "fx", size: 5 }, root)).toThrow(/no free slot left/);
    expect(readAllocations(root)).toHaveLength(2);
  });

  it("refuses taken, teenage engineering, op-free and unproven slots", () => {
    expect(() => planScaffold({ name: "x1", kind: "fx", slot: 58 }, root)).toThrow(/taken by bass_one/);
    expect(() => planScaffold({ name: "x1", kind: "fx", slot: 61 }, root)).toThrow(/teenage engineering/);
    expect(() => planScaffold({ name: "x1", kind: "fx", slot: 86 }, root)).toThrow(/op-free/);
    expect(() => planScaffold({ name: "x1", kind: "fx", slot: 92 }, root)).toThrow(/not proven safe/);
    expect(() => planScaffold({ name: "x1", kind: "fx", slot: 25, size: 5 }, root)).toThrow(/10 KB class/);
  });

  it("refuses bad, reserved and existing names, bad kinds and taken ids", () => {
    expect(() => planScaffold({ name: "Bass", kind: "synth" }, root)).toThrow(/lowercase/);
    expect(() => planScaffold({ name: "delay", kind: "fx" }, root)).toThrow(/teenage engineering/);
    expect(() => planScaffold({ name: "sampleplayergain", kind: "drum" }, root)).toThrow(/teenage engineering/);
    expect(() => planScaffold({ name: "swirl", kind: "fx" }, root)).toThrow(/op-free/);
    expect(() => planScaffold({ name: "bass_one", kind: "synth" }, root)).toThrow(/already exists/);
    expect(() => planScaffold({ name: "pad", kind: "keys" }, root)).toThrow(/--kind/);
    expect(() => planScaffold({ name: "pad", kind: "synth", plugId: 62900 }, root)).toThrow(/taken by bass_one/);
    expect(planScaffold({ name: "pad", kind: "synth", plugId: 62042 }, root).plugId).toBe(62042);
  });

  it("can create the engine in another folder", () => {
    const plan = planScaffold({ name: "elsewhere", kind: "fx", into: join(root, "lab") }, root);
    expect(plan.dest).toBe(join(root, "lab", "elsewhere"));
    scaffold(plan, root);
    expect(existsSync(join(root, "lab", "elsewhere", "elsewhere.c"))).toBe(true);
    expect(readAllocations(root).map((a) => a.engine)).toContain("elsewhere");
  });
});
