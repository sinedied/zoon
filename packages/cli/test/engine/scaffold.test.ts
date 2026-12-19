import { existsSync, mkdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { readmeDescription, readmeStatus, validateManifest, validatePresets } from "@zoon/core";
import { afterAll, describe, expect, it } from "vitest";
import { readAllocations } from "../../src/engine/allocations.ts";
import { readEngineStatus } from "../../src/engine/engine-status.ts";
import { defaultRange, planScaffold, scaffold } from "../../src/engine/scaffold.ts";
import { fakeCommunity, fakeRoot, removeScratch } from "./helpers.ts";

const root = fakeRoot("scaffold");
afterAll(() => removeScratch(root));
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));

describe("opz new", () => {
  it("scaffolds a synth with the first free plug id and the 5 KB slot", () => {
    const plan = planScaffold({ name: "bass_one", kind: "synth" }, root);
    expect(plan).toMatchObject({ name: "bass_one", kind: "synth", slot: 87, classKb: 5, plugId: 62900 });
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
    expect(m).toMatchObject({ name: "bass_one", kind: "synth", memoryslot: 87, plug: { id: 62900, name: "bass_one" } });
    expect(validateManifest(m)).toEqual({ errors: [], warnings: [] });
    expect(validatePresets(json(join(dir, "presets.json")), "synth").errors).toEqual([]);
    expect(readFileSync(join(dir, "bass_one.c"), "utf8")).toContain("bass_one — a synth");
    const readme = readFileSync(join(dir, "README.md"), "utf8");
    expect(readme).toContain("# bass_one\n");
    expect(readmeStatus(readme)).toBe("in development");
    expect(readmeDescription(readme)).toMatch(/^A synth for the bass, lead, arp and chord tracks/);
    expect(readme).not.toMatch(/my_engine|@SLOT@|@PLUG_ID@/);
    expect(readAllocations(root)).toEqual([
      { slot: 87, engine: "bass_one", plugId: 62900, kind: "synth", status: "scaffolded" },
    ]);
    expect(readEngineStatus(root)).toEqual([{ engine: "bass_one", kind: "synth", status: "in development", cpu: "" }]);
    expect(files).toContain(join(root, "engines", "README.md"));
  });

  it("takes the next 5 KB slot for the next engine", () => {
    const plan = planScaffold({ name: "kick_one", kind: "drum" }, root);
    expect(plan).toMatchObject({ slot: 86, classKb: 5, plugId: 62901 });
    scaffold(plan, root);
    expect(json(join(root, "engines", "kick_one", "plug.json")).plug.trackmask).toBe(15);
  });

  it("honours --size and --slot, and records nothing on a dry run", () => {
    expect(planScaffold({ name: "big", kind: "fx", size: 50 }, root)).toMatchObject({ slot: 7, classKb: 50 });
    expect(planScaffold({ name: "big", kind: "fx", size: 10 }, root)).toMatchObject({ slot: 57 });
    expect(planScaffold({ name: "big", kind: "fx", slot: 8 }, root)).toMatchObject({ slot: 8, classKb: 10 });
    expect(planScaffold({ name: "big", kind: "fx", size: 5 }, root)).toMatchObject({ slot: 85 });
    expect(readAllocations(root)).toHaveLength(2);
  });

  it("refuses taken, teenage engineering, aliasing and the community's slots", () => {
    expect(() => planScaffold({ name: "x1", kind: "fx", slot: 87 }, root)).toThrow(/taken by bass_one/);
    expect(() => planScaffold({ name: "x1", kind: "fx", slot: 61 }, root)).toThrow(/teenage engineering/);
    expect(planScaffold({ name: "x1", kind: "fx", slot: 84 }, root)).toMatchObject({ slot: 84 });
    expect(() => planScaffold({ name: "x1", kind: "fx", slot: 92 }, root)).toThrow(/the community's/);
    expect(() => planScaffold({ name: "x1", kind: "fx", slot: 256 }, root)).toThrow(/aliases slot 0/);
    expect(() => planScaffold({ name: "x1", kind: "fx", slot: 25, size: 5 }, root)).toThrow(/10 KB class/);
  });

  it("refuses bad, reserved and existing names, bad kinds and taken ids", () => {
    expect(() => planScaffold({ name: "Bass", kind: "synth" }, root)).toThrow(/lowercase/);
    expect(() => planScaffold({ name: "delay", kind: "fx" }, root)).toThrow(/teenage engineering/);
    expect(() => planScaffold({ name: "sampleplayergain", kind: "drum" }, root)).toThrow(/teenage engineering/);
    expect(planScaffold({ name: "twirl", kind: "fx" }, root)).toMatchObject({ name: "twirl" });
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
    expect(readEngineStatus(root).map((r) => r.engine)).not.toContain("elsewhere");
  });

  it("does not allocate an inactive engine", () => {
    const inactive = join(root, "dev", "engines", "inactive");
    mkdirSync(inactive, { recursive: true });
    const plan = planScaffold({ name: "parked", kind: "fx", into: inactive }, root);
    scaffold(plan, root);
    expect(existsSync(join(inactive, "parked", "plug.json"))).toBe(true);
    expect(readAllocations(root).map((a) => a.engine)).not.toContain("parked");
    expect(readEngineStatus(root).map((r) => r.engine)).not.toContain("parked");
  });

  it("scaffolds a tape effect with --tape: tape bit only, a tape scenario and no FX1/FX2 goldens", () => {
    expect(() => planScaffold({ name: "tapesynth", kind: "synth", tape: true }, root)).toThrow(/only effects/);
    const plan = planScaffold({ name: "tape_one", kind: "fx", tape: true }, root);
    expect(plan.tape).toBe(true);
    scaffold(plan, root);
    const dir = join(root, "engines", "tape_one");
    const m = json(join(dir, "plug.json"));
    expect(m).toMatchObject({ kind: "fx", tape: true, plug: { trackmask: 0x400, flags: 0 } });
    expect(validateManifest(m)).toEqual({ errors: [], warnings: [] });
    const scn = readFileSync(join(dir, "tests", "basic.scn"), "utf8");
    expect(scn).toContain("track tape");
    expect(scn).toContain("tape_one:");
    expect(existsSync(join(dir, "tests", "extremes.scn"))).toBe(false);
    expect(existsSync(join(dir, "tests", "golden"))).toBe(false);
    expect(readEngineStatus(root).find((r) => r.engine === "tape_one")?.kind).toBe("tape fx");
  });

  it("scaffolds a master effect with --master from the master template: master bit only, a project's master bytes with P1 0", () => {
    expect(() => planScaffold({ name: "mastersynth", kind: "synth", master: true }, root)).toThrow(/only effects/);
    expect(() => planScaffold({ name: "both", kind: "fx", master: true, tape: true }, root)).toThrow(/one of them/);
    const plan = planScaffold({ name: "master_one", kind: "fx", master: true }, root);
    expect(plan.master).toBe(true);
    scaffold(plan, root);
    const dir = join(root, "engines", "master_one");
    const m = json(join(dir, "plug.json"));
    expect(m).toMatchObject({ kind: "fx", master: true, plug: { trackmask: 0x800, flags: 0 } });
    expect(validateManifest(m)).toEqual({ errors: [], warnings: [] });
    expect((json(join(dir, "presets.json")) as { values: number[] }[])[0].values.slice(0, 2)).toEqual([0, 0]);
    expect(readFileSync(join(dir, "tests", "bypass.scn"), "utf8")).toContain("track master");
    expect(readFileSync(join(dir, "master_one.c"), "utf8")).toContain("master_one");
    expect(readEngineStatus(root).find((r) => r.engine === "master_one")?.kind).toBe("master fx");
  });
});

describe("opz new --community", () => {
  const croot = fakeRoot("scaffold-community");
  afterAll(() => removeScratch(croot));

  it("needs the community's clone", () => {
    expect(() => planScaffold({ name: "early", kind: "synth", range: "community" }, croot)).toThrow(
      /npm run community/,
    );
  });

  it("takes the community's first slot and plug id, writes its rows there and links the engine", () => {
    fakeCommunity(croot);
    const plan = planScaffold({ name: "wobble", kind: "synth", range: "community", author: "some-one" }, croot);
    expect(plan).toMatchObject({ slot: 63, classKb: 5, plugId: 62500, dest: join(croot, "community/engines/wobble") });
    scaffold(plan, croot);
    const m = json(join(croot, "community/engines/wobble/plug.json"));
    expect(m).toMatchObject({ memoryslot: 63, plug: { id: 62500 }, author: "some-one" });
    expect(validateManifest(m)).toEqual({ errors: [], warnings: [] });
    expect(readlinkSync(join(croot, "engines/wobble"))).toBe(join("..", "community", "engines", "wobble"));
    expect(readAllocations(croot, "community")).toEqual([
      { slot: 63, engine: "wobble", plugId: 62500, kind: "synth", status: "scaffolded" },
    ]);
    expect(readAllocations(croot)).toEqual([]);
    expect(readEngineStatus(croot, "community").map((r) => r.engine)).toEqual(["wobble"]);
    expect(readEngineStatus(croot)).toEqual([]);
    expect(planScaffold({ name: "next", kind: "fx", range: "community", size: 10 }, croot)).toMatchObject({
      slot: 28,
      plugId: 62501,
    });
  });

  it("keeps each range to its own slots and plug ids, and names unique across both", () => {
    expect(() => planScaffold({ name: "a1", kind: "fx", range: "community", slot: 57 }, croot)).toThrow(
      /not one of the community's/,
    );
    expect(() => planScaffold({ name: "a1", kind: "fx", slot: 40 }, croot)).toThrow(/the community's/);
    expect(() => planScaffold({ name: "a1", kind: "fx", plugId: 62600 }, croot)).toThrow(/the community's/);
    expect(() => planScaffold({ name: "a1", kind: "fx", range: "community", plugId: 62920 }, croot)).toThrow(
      /not one of the community's/,
    );
    expect(() => planScaffold({ name: "a1", kind: "fx", range: "community", size: 50 }, croot)).toThrow(
      /no free slot left in the community's 50 KB range/,
    );
    expect(() => planScaffold({ name: "wobble", kind: "synth" }, croot)).toThrow(/already exists/);
    expect(() => planScaffold({ name: "wobble", kind: "synth", into: join(croot, "lab") }, croot)).toThrow(
      /already allocated/,
    );
    expect(planScaffold({ name: "zoonish", kind: "synth" }, croot)).toMatchObject({ slot: 87, plugId: 62900 });
    expect(() => planScaffold({ name: "a1", kind: "fx", range: "community", author: "-x" }, croot)).toThrow(/GitHub/);
  });

  it("defaults to the community's range without internal/", () => {
    expect(defaultRange(croot)).toBe("community");
    mkdirSync(join(croot, "internal"));
    expect(defaultRange(croot)).toBe("zoon");
  });
});
