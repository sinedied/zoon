import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { Preset } from "@zoon/core";
import { afterAll, describe, expect, it } from "vitest";
import {
  affected,
  buildKey,
  keysToRebuild,
  listEngines,
  listLoops,
  loopPath,
  parseBuildKey,
  ROOT,
  savePreset,
} from "../scripts/engine-plugin.ts";
import {
  buildQuery,
  buildTarget,
  type EngineInfo,
  engineGroups,
  engineQuery,
  fxEnginesFor,
  isMasterFx,
  isTapeFx,
  linkedEngine,
  offeredOn,
  startEngine,
} from "../src/model/engines.ts";

const work = mkdtempSync(join(tmpdir(), "zoon-lab-presets-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

function engine(name: string, kind: EngineInfo["kind"], trackmask = 0): EngineInfo {
  const dir = `engines/${name}`;
  return {
    id: dir,
    dir,
    name,
    kind,
    presets: [],
    manifest: {
      name,
      kind,
      summary: "",
      memoryslot: 0,
      engine_version: 1,
      plug: { name, id: 62000, version: 1, trackmask, flags: 0, parameter_names: ["p1", "p2"] },
      presets: "presets.json",
    },
  };
}

describe("the dev server's engine plugin", () => {
  it("lists active engines only", () => {
    const root = join(work, "root");
    const copy = (from: string, to: string) =>
      cpSync(join(ROOT, from), join(root, to), { recursive: true, filter: (f) => !f.includes("/build") });
    copy("dev/sdk/templates/synth", "engines/saw");
    copy("dev/sdk/templates/drum", "dev/sdk/templates/drum");
    copy("dev/sdk/templates/drum", "dev/engines/test/probe");
    copy("dev/sdk/templates/drum", "dev/engines/inactive/parked");
    mkdirSync(join(root, "engines/leftover/build"), { recursive: true });
    // a private engine linked from internal/ (opz internal), and a link whose engine is gone
    copy("dev/sdk/templates/synth", "internal/engines/priv");
    symlinkSync("../internal/engines/priv", join(root, "engines/priv"));
    symlinkSync("../internal/engines/gone", join(root, "engines/gone"));
    const list = listEngines(root);
    expect(list.map((e) => e.id)).toEqual(["engines/priv", "engines/saw"]);
    const saw = list[1]!;
    expect(saw.kind).toBe("synth");
    expect(saw.presets.length).toBeGreaterThan(0);
    expect(saw.dir).toBe(relative(ROOT, join(root, "engines/saw")));
    expect(listEngines().every((e) => e.id.startsWith("engines/"))).toBe(true);
  });

  it("gives each engine its status from the engines/README.md table, by its plug name", () => {
    const root = join(work, "status");
    const engine = (folder: string, name: string) => {
      cpSync(join(ROOT, "dev/sdk/templates/synth"), join(root, "engines", folder), {
        recursive: true,
        filter: (f) => !f.includes("/build"),
      });
      const plug = join(root, "engines", folder, "plug.json");
      writeFileSync(plug, JSON.stringify({ ...JSON.parse(readFileSync(plug, "utf8")), name }));
    };
    engine("rebound", "pingpong");
    engine("saw", "saw");
    engine("odd", "odd");
    engine("fresh", "fresh");
    writeFileSync(
      join(root, "engines/README.md"),
      [
        "# Engines",
        "",
        "| Engine | Kind | Status | CPU |",
        "|---|---|---|---|",
        "| `saw` | synth | released | 120 |",
        "| `pingpong` | fx | experimental | |",
        "| `odd` | synth | someday | |",
        "",
      ].join("\n"),
    );
    const status = Object.fromEntries(listEngines(root).map((e) => [e.id, e.status ?? null]));
    expect(status).toEqual({
      "engines/fresh": null,
      "engines/odd": null,
      "engines/rebound": "experimental",
      "engines/saw": "released",
    });
    // no table: no status
    rmSync(join(root, "engines/README.md"));
    expect(listEngines(root).every((e) => e.status === undefined)).toBe(true);
  });

  it("groups the engines by kind without an empty group", () => {
    expect(engineGroups([]).length).toBe(0);
    expect(engineGroups([engine("supasaw", "synth")]).map((g) => [g.kind, g.engines.map((x) => x.id)])).toEqual([
      ["synth", ["engines/supasaw"]],
    ]);
    const all = [engine("verb", "fx"), engine("kick", "drum"), engine("saw", "synth"), engine("pad", "synth")];
    expect(engineGroups(all).map((g) => [g.kind, g.engines.map((x) => x.id)])).toEqual([
      ["synth", ["engines/saw", "engines/pad"]],
      ["drum", ["engines/kick"]],
      ["fx", ["engines/verb"]],
    ]);
  });

  it("opens on the engine ?engine= links to, else the saved one, else the first listed", () => {
    expect(linkedEngine("?engine=supasaw")).toBe("engines/supasaw");
    expect(linkedEngine("?x=1&engine=engines/gater")).toBe("engines/gater");
    expect(linkedEngine("?engine=")).toBeNull();
    expect(linkedEngine("")).toBeNull();
    const all = [engine("verb", "fx"), engine("kick", "drum"), engine("saw", "synth")];
    expect(startEngine(all, "engines/kick", "engines/verb")?.id).toBe("engines/kick");
    expect(startEngine(all, "engines/gone", "engines/verb")?.id).toBe("engines/verb");
    expect(startEngine(all, null, "engines/gone")?.id).toBe("engines/saw");
    expect(startEngine([], "engines/kick", null)).toBeUndefined();
    expect(engineQuery("", "engines/saw")).toBe("?engine=saw");
    expect(engineQuery("?x=1&engine=kick", "engines/saw")).toBe("?x=1&engine=saw");
  });

  it("separates send, tape, and master FX with one entry per engine", () => {
    const fx = (name: string, trackmask?: number) => engine(name, "fx", trackmask);
    const tape = [fx("gater", 0x400), fx("rebound", 0x300), fx("any"), fx("both", 0x500), fx("push", 0x800)];
    expect(tape.map(isTapeFx)).toEqual([true, false, false, true, false]);
    expect(tape.map(isMasterFx)).toEqual([false, false, false, false, true]);
    expect(engineGroups(tape).map(({ kind, engines }) => [kind, engines.map((e) => e.name)])).toEqual([
      ["fx", ["rebound", "any"]],
      ["tape fx", ["gater", "both"]],
      ["master fx", ["push"]],
    ]);
    expect(isTapeFx({ ...tape[0]!, kind: "synth" })).toBe(false);
  });

  it("offers FX1/FX2 the effects their trackmask names, never a tape- or master-only one or the engine under test", () => {
    const fx = (name: string, trackmask?: number) => engine(name, "fx", trackmask);
    const all = [fx("gater", 0x400), fx("rebound", 0x300), fx("any"), fx("both", 0x500), fx("push", 0x800)];
    expect(fxEnginesFor(all, 8).map((e) => e.name)).toEqual(["rebound", "any", "both"]);
    expect(fxEnginesFor(all, 9).map((e) => e.name)).toEqual(["rebound", "any"]);
    expect(fxEnginesFor(all, 9, "engines/rebound").map((e) => e.name)).toEqual(["any"]);
    expect(fxEnginesFor(all, 10)).toEqual([]);
    expect(offeredOn({ ...all[2]!, kind: "synth" }, 8)).toBe(false);
  });

  it("builds an effect with a synth linked in under its own key, rebuilt when either changes", () => {
    expect(buildKey(buildTarget("engines/rebound"))).toBe("engines/rebound");
    const key = buildKey(buildTarget("engines/rebound", { source: "engines/supasaw" }));
    expect(key).toBe("engines/rebound+engines/supasaw");
    expect(parseBuildKey(key)).toEqual(buildTarget("engines/rebound", { source: "engines/supasaw" }));
    expect(parseBuildKey("engines/saw")).toEqual(buildTarget("engines/saw"));
    const keys = ["engines/saw", key, "engines/rebound"];
    expect(keysToRebuild(["engines/supasaw"], keys)).toEqual([key]);
    expect(keysToRebuild(["engines/rebound"], keys)).toEqual([key, "engines/rebound"]);
    expect(keysToRebuild(keys, keys)).toEqual(keys);
  });

  it("keys a build with zoon effects on FX1/FX2, rebuilt when one of them changes", () => {
    const t = buildTarget("engines/supasaw", { fx1: "engines/rebound", fx2: "engines/echo" });
    const key = buildKey(t);
    expect(key).toBe("engines/supasaw|fx1=engines/rebound|fx2=engines/echo");
    expect(parseBuildKey(key)).toEqual(t);
    const fx2 = buildTarget("engines/gater", { source: "engines/supasaw", fx2: "engines/rebound" });
    expect(buildKey(fx2)).toBe("engines/gater+engines/supasaw|fx2=engines/rebound");
    expect(parseBuildKey(buildKey(fx2))).toEqual(fx2);
    expect(buildQuery(fx2)).toBe("?engine=engines%2Fgater&source=engines%2Fsupasaw&fx2=engines%2Frebound");
    const keys = ["engines/supasaw", key, buildKey(fx2)];
    expect(keysToRebuild(["engines/rebound"], keys)).toEqual([key, buildKey(fx2)]);
    expect(keysToRebuild(["engines/echo"], keys)).toEqual([key]);
    expect(keysToRebuild(["engines/supasaw"], keys)).toEqual(keys);
  });

  it("knows what a saved file rebuilds", () => {
    const active = ["engines/saw", "engines/pad"];
    expect(affected(join(ROOT, "engines/saw/saw.c"), active)).toEqual({ ids: ["engines/saw"], rebuild: true });
    expect(affected(join(ROOT, "engines/saw/plug.json"), active)).toEqual({ ids: ["engines/saw"], rebuild: true });
    expect(affected(join(ROOT, "engines/saw/presets.json"), active)).toEqual({ ids: ["engines/saw"], rebuild: false });
    expect(affected(join(ROOT, "engines/saw/build/wasm/saw.wasm"), active)).toEqual({ ids: [], rebuild: false });
    expect(affected(join(ROOT, "engines/saw/tests/basic.scn"), active)).toEqual({ ids: [], rebuild: false });
    expect(affected(join(ROOT, "dev/sdk/templates/synth/engine.c"), active)).toEqual({ ids: [], rebuild: false });
    expect(affected(join(ROOT, "dev/engines/test/host_probe/host_probe.c"), active)).toEqual({
      ids: [],
      rebuild: false,
    });
    expect(affected(join(ROOT, "dev/sdk/include/opz_dsp.h"), active)).toEqual({ ids: active, rebuild: true });
    expect(affected(join(ROOT, "dev/sim/src/host.c"), active)).toEqual({ ids: active, rebuild: true });
    expect(affected(join(ROOT, "packages/app/src/main.ts"), active)).toEqual({ ids: [], rebuild: false });
  });

  it("writes presets into a copy of an engine, as the repository formats them", () => {
    const dir = join(work, "synth");
    cpSync(join(ROOT, "dev/sdk/templates/synth"), dir, { recursive: true, filter: (f) => !f.includes("/build") });
    const file = join(dir, "presets.json");
    const before = JSON.parse(readFileSync(file, "utf8")) as Preset[];
    const lead = before.find((p) => p.slot === 1 && p.index === 0)!;
    const values = new Array(18).fill(7);

    const over = savePreset(dir, { slot: 1, index: 0, values, default_octave: 1 });
    expect(over.preset).toMatchObject({ slot: 1, index: 0, name: lead.name, default_octave: 1, values });
    const added = savePreset(dir, { slot: 1, index: null, name: "  my new lead sound ", values, default_octave: 0 });
    expect(added.preset).toMatchObject({ slot: 1, index: 1, name: "my new lead" });
    const text = readFileSync(file, "utf8");
    expect(text).toContain('    "name": "my new lead",\n    "default_octave": 0,\n    "values": [7, 7, 7');
    expect(JSON.parse(text)).toHaveLength(before.length + 1);

    expect(() => savePreset(dir, { slot: 1, index: null, values, default_octave: 0 })).toThrow(/name/);
    expect(() => savePreset(dir, { slot: 1, index: 0, values: [1, 2], default_octave: 0 })).toThrow(
      /18 parameter bytes/,
    );
    writeFileSync(
      join(dir, "plug.json"),
      JSON.stringify({ ...JSON.parse(readFileSync(join(dir, "plug.json"), "utf8")), presets: "../x.json" }),
    );
    expect(() => savePreset(dir, { slot: 1, index: 0, values, default_octave: 0 })).toThrow(/inside the engine/);
  });

  it("lists the loops folder's sound files by name and serves only those", () => {
    const dir = join(work, "loops");
    mkdirSync(join(dir, "nested.wav"), { recursive: true });
    for (const f of ["10 beat.wav", "2 beat.AIF", "README.md", ".hidden.wav", "pad.aifc"])
      writeFileSync(join(dir, f), "x");
    expect(listLoops(dir)).toEqual(["2 beat.AIF", "10 beat.wav", "pad.aifc"]);
    expect(listLoops(join(work, "none"))).toEqual([]);
    expect(loopPath("10 beat.wav", dir)).toBe(join(dir, "10 beat.wav"));
    for (const name of ["README.md", ".hidden.wav", "nested.wav", "../loops/pad.aifc", "missing.wav", ""]) {
      expect(loopPath(name, dir)).toBeNull();
    }
  });
});
