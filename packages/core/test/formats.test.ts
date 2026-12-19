import { describe, expect, it } from "vitest";
import { fromUtf8 } from "../src/bytes.ts";
import type { EngineManifest } from "../src/engine/index.ts";
import { OpzFormatError, OpzRefusedError } from "../src/errors.ts";
import { DEMO_USER_SAMPLES, demoState, userSamplePlugId } from "../src/fake/demo.ts";
import {
  buildPatch,
  buildPresetsPush,
  bundleProblems,
  deviceInstallProblems,
  presetProblems,
} from "../src/formats/patch.ts";
import {
  defaultPattern,
  emptyProjectLike,
  getTrackPlug,
  makeDemoProject,
  OLD_PROJECT_SIZE,
  PROJECT_SIZE,
  parseProject,
  projectDownloadId,
  projectNumber,
  projectPath,
  projectProblems,
  setTrackPlug,
  usedPatterns,
} from "../src/formats/project.ts";
import {
  diffSlotMaps,
  parsePlugs,
  parseSlotMap,
  plugName,
  plugOrigin,
  sameSlots,
  serializeSlotMap,
  setCell,
  slotClash,
  slotGrid,
  slotMapProblems,
  unassignedUserSamples,
  unknownEngines,
  unknownEnginesProblem,
} from "../src/formats/settings.ts";
import {
  emptyUserPresets,
  parseUserPresets,
  USER_PRESETS_SIZE,
  userPresetsProblems,
} from "../src/formats/userpresets.ts";
import { kitTracks, teDisplayName, tePack } from "../src/tesounds.ts";
import { plugSlotProblem } from "../src/trackrules.ts";
import { bundle } from "./helpers.ts";

const demo = demoState();
const files = demo.files as Map<string, Uint8Array>;
const slotMap = parseSlotMap(files.get("settings/slotConfiguration.json")!);
const plugs = parsePlugs(files.get("settings/plugs.json")!);

describe("settings", () => {
  it("parses, keeps unknown keys and serialises compactly", () => {
    const map = parseSlotMap('{"tracks":[{"index":0,"packs":[{"id":1,"slot":1,"extra":true}]}],"other":5}');
    expect(fromUtf8(serializeSlotMap(map))).toBe(
      '{"tracks":[{"index":0,"packs":[{"id":1,"slot":1,"extra":true}]}],"other":5}',
    );
    expect(() => parseSlotMap("{")).toThrow(OpzFormatError);
    expect(() => parseSlotMap('{"tracks":[{"index":"a","packs":[]}]}')).toThrow(/malformed/);
    expect(() => parsePlugs('{"plugs":[{"id":1}]}')).toThrow(OpzFormatError);
    expect(parsePlugs('{"plugs":[{"id":1,"engine":"engines/x.engine"}]}').plugs[0]).toMatchObject({
      samples: "",
      flags: 0,
    });
  });

  it("builds the slot grid with names and origins", () => {
    const grid = slotGrid(slotMap, plugs);
    expect(grid).toHaveLength(12);
    expect(grid.every((t) => t.length === 10)).toBe(true);
    expect(grid[0][0]).toMatchObject({ track: 0, slot: 1, plugId: 101, name: "te-kicks", origin: "te" });
    expect(grid[0][1]).toMatchObject({ name: "z-kicks", origin: "te" });
    expect(grid[3][3]).toMatchObject({ name: "my-kit", origin: "user-sample" });
    expect(grid[4][0]).toMatchObject({ name: "analog", origin: "te" });
    expect(grid[8][9]).toMatchObject({ plugId: null, name: "", origin: "empty" });
    expect(grid[10][0]).toMatchObject({ name: "tape" });
    expect(grid[9][0]).toMatchObject({ name: "rymd" });
    const catalog = (id: number) =>
      id === 62001 ? ({ name: "zoo", plug: { name: "Zoo Lead" } } as EngineManifest) : undefined;
    const withZoo = setCell(slotMap, 5, 1, 62001);
    expect(slotGrid(withZoo, plugs, catalog)[5][0]).toMatchObject({ name: "Zoo Lead", origin: "zoon", plug: null });
    expect(plugOrigin(5000, undefined)).toBe("other");
    // names older backups stored: TE's engine and pack files read as TE names them, guide names and other packs keep
    // theirs
    expect(
      ["fdnreverb", "reverb", "chorus2", "sampleplayergain", "TeKicks", "zVinyl", "demo-kick-1"].map(teDisplayName),
    ).toEqual(["reverb", "reverb", "chorus-80", "sampleplayergain", "te-kicks", "vinyl", "demo-kick-1"]);
  });

  it("names TE's packs and places its kits as TE's app does", () => {
    const pack = (id: number, samples: string) => ({
      id,
      engine: "engines/sampleplayergain.engine",
      samples,
      flags: 0,
      version: 1,
    });
    expect(plugName(150, pack(150, "samplepacks/redmountKicks.aif"))).toBe("rdmt kicks");
    expect(plugName(145, pack(145, "samplepacks/GrantFX.aif"))).toBe("nedavine fx");
    expect(tePack("CuckooC_keypawn.aif")?.name).toBe("cuckoo pawn");
    // a user sample with a TE pack's file name keeps its own
    expect(plugName(9000, pack(9000, "samplepacks/user/TeKicks.aif"))).toBe("TeKicks");
    // vinyl goes on perc and sample; a kit TE doesn't list goes by its name
    const vinyl = pack(71, "samplepacks/zVinyl.aif");
    expect([0, 1, 2, 3].map((t) => plugSlotProblem(vinyl, t, 5))).toEqual([
      "vinyl goes on the perc or sample track",
      "vinyl goes on the perc or sample track",
      null,
      null,
    ]);
    expect(kitTracks("samplepacks/opzk_kicks.aif")).toBe(1);
  });

  it("edits cells as copies and diffs maps", () => {
    const next = setCell(setCell(slotMap, 8, 9, 33), 4, 1, null);
    expect(diffSlotMaps(slotMap, next)).toEqual([
      { track: 4, slot: 1, before: 1, after: null },
      { track: 8, slot: 9, before: null, after: 33 },
    ]);
    expect(sameSlots(slotMap, parseSlotMap(serializeSlotMap(slotMap)))).toBe(true);
    expect(sameSlots(slotMap, next)).toBe(false);
    expect(() => setCell(slotMap, 12, 1, 1)).toThrow(RangeError);
    expect(() => setCell(slotMap, 0, 11, 1)).toThrow(RangeError);
  });

  it("finds the problems that make a slot map unsafe", () => {
    expect(slotMapProblems(slotMap, plugs, slotMap)).toEqual([]);
    const sample = userSamplePlugId(DEMO_USER_SAMPLES[0].name);
    expect(slotMapProblems(setCell(slotMap, 3, 4, 101), plugs, slotMap)[0]).toMatch(/my-kit.*without a slot/);
    expect(slotMapProblems(setCell(slotMap, 3, 4, 101), plugs, slotMap, { release: new Set([sample]) })).toEqual([]);
    expect(slotMapProblems(setCell(setCell(slotMap, 3, 4, 101), 3, 5, sample), plugs, slotMap)).toEqual([]);
    expect(slotMapProblems(setCell(slotMap, 0, 1, 777), plugs, slotMap)[0]).toMatch(/not on the OP-Z/);
    const dangling = setCell(slotMap, 0, 1, 777); // the device itself holds a cell naming a missing plug
    expect(slotMapProblems(setCell(dangling, 0, 2, 101), plugs, dangling)).toEqual([]);
    const twice = structuredClone(slotMap);
    twice.tracks[0].packs.push({ id: 101, slot: 1 });
    expect(slotMapProblems(twice, plugs, slotMap).join()).toMatch(/holds two plugs/);
    const bad = structuredClone(plugs);
    bad.plugs.push({ id: 62010, engine: "engines/zoo.engine", samples: "samplepacks/zoo.aif", flags: 0, version: 1 });
    bad.engines.push({ path: "engines/zoo.engine", memoryslot: 27, version: 1 });
    const problems = slotMapProblems(setCell(slotMap, 4, 1, 62010), bad, slotMap);
    expect(problems.join()).toMatch(/sample pack that is not on the OP-Z/);
    expect(problems.join()).toMatch(/shares memory slot 27 with engines\/analoga.engine/);
    expect(unassignedUserSamples(setCell(slotMap, 5, 10, null), plugs).map((p) => p.samples)).toEqual([
      "samplepacks/user/my-sample.aif",
    ]);
  });

  it("tells TE's and zoon's engines from unknown ones", () => {
    expect(unknownEngines(plugs)).toEqual([]); // TE's 20 engines, each in its slot
    expect(unknownEnginesProblem(plugs)).toBeNull();
    const withEngine = (path: string, memoryslot: number, id: number) => ({
      engines: [...plugs.engines, { path, memoryslot, version: 1 }],
      plugs: [...plugs.plugs, { id, engine: path, samples: "", flags: 1, version: 1 }],
    });
    // zoon's: a zoon plug id in a zoon slot, retired or test engines included
    expect(unknownEngines(withEngine("engines/supersaw.engine", 26, 62900))).toEqual([]);
    expect(unknownEngines(withEngine("engines/host_probe.engine", 58, 62901))).toEqual([]);
    // the probe identity alone, testing an unproven slot (H-16)
    expect(unknownEngines(withEngine("engines/host_probe.engine", 91, 62901))).toEqual([]);
    expect(unknownEngines(withEngine("engines/host_probe.engine", 91, 62950))).toHaveLength(1);
    // slot 90 is proven: the community's
    expect(unknownEngines(withEngine("engines/someones.engine", 90, 62500))).toEqual([]);
    // another tool's id range, a zoon id outside zoon's slots, a TE engine moved, an engine no plug plays
    const unknown = [
      withEngine("engines/dub.engine", 30, 61000),
      withEngine("engines/odd.engine", 95, 62950),
      withEngine("engines/ep.engine", 5, 62951),
      { ...plugs, engines: [...plugs.engines, { path: "engines/lone.engine", memoryslot: 31, version: 1 }] },
    ];
    for (const p of unknown) expect(unknownEngines(p)).toHaveLength(1);
    const many = unknown.reduce((all, p) => ({
      engines: [...new Set([...all.engines, ...p.engines])],
      plugs: [...new Set([...all.plugs, ...p.plugs])],
    }));
    expect(unknownEnginesProblem(many)).toBe(
      "This OP-Z has engines zoon doesn't know (dub, odd, ep and 1 more), from another tool. Their memory slots can " +
        "clash with zoon's and leave it unusable, so zoon won't change this OP-Z. Back it up, then factory reset it " +
        "before using zoon.",
    );
  });

  it("treats TE's unreleased engines in their own slots as TE's, sharing a slot only after them", () => {
    const te = { bode: [1, 42], dxfm: [2, 15], lead: [3, 16], fmedit2: [17, 67] } as const;
    const unit = {
      engines: [
        ...plugs.engines,
        ...Object.entries(te).map(([n, [memoryslot]]) => ({ path: `engines/${n}.engine`, memoryslot, version: 1 })),
      ],
      plugs: [
        ...plugs.plugs,
        ...Object.entries(te).map(([n, [, id]]) => ({
          id,
          engine: `engines/${n}.engine`,
          samples: "",
          flags: 0,
          version: 1,
        })),
      ],
    };
    expect(unknownEngines(unit)).toEqual([]);
    const moved = {
      ...unit,
      engines: unit.engines.map((e) => (e.path === "engines/dxfm.engine" ? { ...e, memoryslot: 5 } : e)),
    };
    expect(unknownEngines(moved).map((e) => e.path)).toEqual(["engines/dxfm.engine"]);
    // bonze loads after bode and keeps slot 1, buffer loads before dxfm and loses slot 2
    expect(deviceInstallProblems(bundle("bonze", { memoryslot: 1 }), unit)).toEqual([]);
    expect(deviceInstallProblems(bundle("buffer", { memoryslot: 2 }), unit)).toEqual([
      "buffer needs memory slot 2, which engines/dxfm.engine uses on your OP-Z",
    ]);
    const withBonze = {
      ...unit,
      engines: [...unit.engines, { path: "engines/bonze.engine", memoryslot: 1, version: 9 }],
    };
    expect(slotClash(withBonze, 1, "engines/bonze.engine")).toBeUndefined();
    expect(slotClash(withBonze, 1, "engines/bode.engine")?.path).toBe("engines/bonze.engine");
  });

  it("accepts the control tracks a real OP-Z lists, as long as the write leaves them alone", () => {
    const device = structuredClone(slotMap);
    for (const [index, id] of [
      [12, 146],
      [13, 147],
      [14, 148],
      [15, 149],
    ])
      device.tracks.push({ index, packs: [{ id, slot: 1 }] });
    expect(slotMapProblems(setCell(device, 4, 1, null), plugs, device)).toEqual([]);
    const changed = structuredClone(device);
    changed.tracks.find((t) => t.index === 14)!.packs = [{ id: 1, slot: 2 }];
    expect(slotMapProblems(changed, plugs, device)).toEqual(["Track 14 has no slots."]);
  });
});

describe("projects", () => {
  it("names project files and download ids", () => {
    expect(projectPath(1)).toBe("projects/project01.opz");
    expect(projectPath(10)).toBe("projects/project10.opz");
    expect(projectDownloadId(10)).toBe(12);
    expect(projectNumber("projects/project07.opz")).toBe(7);
    expect(projectNumber("projects/project11.opz")).toBeNull();
    expect(() => projectPath(0)).toThrow(RangeError);
  });

  it("makes an empty project like the OS and like a template", () => {
    const empty = emptyProjectLike();
    expect(empty.length).toBe(PROJECT_SIZE);
    expect(projectProblems(empty)).toEqual([]);
    const info = parseProject(empty);
    expect(info.version).toBe("73.7");
    expect(info.tempo).toBe(120);
    expect(info.patterns.every((p) => !p.used && p.noteCount === 0)).toBe(true);
    const old = new Uint8Array(OLD_PROJECT_SIZE);
    new DataView(old.buffer).setUint32(0, 72, true);
    old.set(empty.subarray(4, OLD_PROJECT_SIZE), 4);
    const like = emptyProjectLike(old);
    expect(like.length).toBe(OLD_PROJECT_SIZE);
    expect(parseProject(like).version).toBe("72.0");
    expect(projectProblems(like)).toEqual(["version 72.0: only 73.7 files are written"]);
    expect(projectProblems(like, { allowOlderVersions: true })).toEqual([]);
    expect(defaultPattern().length).toBe(21_392);
  });

  it("makes plausible device-written demo projects", () => {
    const p = makeDemoProject(7, { usedPatterns: 3, trackPlugs: [101, 111, 121, 131, 1, 1, 1, 1, 30, 30, 38, 39] });
    expect(projectProblems(p)).toEqual([]);
    const info = parseProject(p);
    expect(info.patterns.filter((x) => x.used).map((x) => x.n)).toEqual([1, 2, 3]);
    expect(info.patterns[0].tracks[0]).toEqual({ plugId: 101, stepCount: 16 });
    expect(info.patterns[0].tracks[10].plugId).toBe(38);
    expect(info.patterns[0].noteCount).toBeGreaterThanOrEqual(6);
    expect(usedPatterns(p)).toEqual([1, 2, 3]);
    expect(makeDemoProject(7, { usedPatterns: 3 })).toEqual(makeDemoProject(7, { usedPatterns: 3 }));
  });

  it("reads and sets track plugs without mutating", () => {
    const p = makeDemoProject(1, { usedPatterns: 2, trackPlugs: Array(12).fill(5) });
    const q = setTrackPlug(p, 10, 62005, [2]);
    expect(getTrackPlug(p, 2, 10)).toBe(5);
    expect(getTrackPlug(q, 2, 10)).toBe(62005);
    expect(getTrackPlug(q, 1, 10)).toBe(5);
    expect(getTrackPlug(setTrackPlug(p, 10, 9), 16, 10)).toBe(9);
    expect(() => setTrackPlug(p, 10, 0)).toThrow(RangeError);
    expect(() => getTrackPlug(p, 0, 10)).toThrow(RangeError);
    expect(() => getTrackPlug(p, 1, 16)).toThrow(RangeError);
  });

  it("finds what the OS would not have written", () => {
    const p = makeDemoProject(2, { usedPatterns: 1 });
    expect(projectProblems(new Uint8Array(5))[0]).toMatch(/not an OP-Z project file/);
    const bad = p.slice();
    new DataView(bad.buffer).setUint32(0, 99, true);
    expect(projectProblems(bad)[0]).toMatch(/Unknown OP-Z project version 99/);
    const steps = p.slice();
    steps[4 + 568 + 4] = 0; // pattern 1 kick: step count 0
    steps[4 + 516] = 250; // tempo
    expect(projectProblems(steps)).toEqual(["pattern 1 track 1: step count 0", "tempo 250"]);
    const micro = p.slice();
    const kickMicro = (step: number) => 4 + 568 + 192 + step * 55 * 8 + 6; // pattern 1 kick, slot 0
    micro[kickMicro(0)] = -3 & 0xff;
    micro[kickMicro(4)] = 95;
    expect(projectProblems(micro)).toEqual([]);
    micro[kickMicro(8)] = -97 & 0xff;
    micro[kickMicro(12)] = 96;
    const problems = projectProblems(micro);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/^pattern 1 track 1 step 9: note 53 velocity \d+ micro -97$/);
    expect(problems[1]).toMatch(/^pattern 1 track 1 step 13: note 53 velocity \d+ micro 96$/);
    expect(() => parseProject(new Uint8Array(3))).toThrow(OpzFormatError);
  });
});

describe("patch.json", () => {
  it("installs with empty tracks, device preset keys and a nonce", () => {
    const b = bundle("zoo_lead");
    b.manifest.plug.name = "Zoö";
    const text = fromUtf8(buildPatch([b], { nonce: 42 }));
    expect(text).toContain("\\u00f6");
    const doc = JSON.parse(text);
    expect(doc).toEqual({
      auto_import: [
        {
          engine: { path: "engines/zoo_lead.engine", memoryslot: 57, version: 1 },
          plug: {
            id: 62001,
            version: 1,
            name: "Zoö",
            engine: "engines/zoo_lead.engine",
            samples: "",
            trackmask: 0xf0,
            flags: 0,
            parameter_names: ["tone", "drive"],
            presets: [{ slot: 0, index: 0, name: "init", defaultOctave: -1, values: b.presets[0].values }],
          },
          tracks: [],
        },
      ],
      nonce: 42,
    });
  });

  it("refuses unsafe bundles and presets", () => {
    expect(bundleProblems(bundle("zoo_ok"))).toEqual([]);
    expect(() => buildPatch([bundle("tapetwo")])).toThrow(OpzRefusedError);
    expect(bundleProblems(bundle("zoo_x", {}, { flags: 2 })).join()).toMatch(/user-sample flag/);
    expect(bundleProblems(bundle("zoo_x", { memoryslot: 90 }))).toEqual([]);
    expect(bundleProblems(bundle("zoo_x", { memoryslot: 91 })).join()).toMatch(/memory slot 91/);
    expect(bundleProblems(bundle("host_probe", { memoryslot: 91 }, { id: 62901 }))).toEqual([]);
    expect(bundleProblems(bundle("host_probe", { memoryslot: 91 }, { id: 62902 })).join()).toMatch(/1\.\.90/);
    expect(bundleProblems(bundle("host_probe", { memoryslot: 256 }, { id: 62901 })).join()).toMatch(/1\.\.255/);
    expect(presetProblems([{ slot: 4, index: 14, name: "x", values: [1] }])).toHaveLength(3);
    expect(
      presetProblems([
        { slot: 0, index: 0, name: "a", values: Array(18).fill(0) },
        { slot: 0, index: 0, name: "b", values: Array(18).fill(0), default_octave: 9 },
      ]),
    ).toEqual(['preset "b": default octave must be -4..4', "two presets at slot 0 index 0"]);
  });

  it("re-sends presets through top-level plugs[]", () => {
    const plug = { id: 62001, engine: "engines/zoo.engine", samples: "", flags: 0, version: 3 };
    const doc = JSON.parse(fromUtf8(buildPresetsPush([{ plug, presets: bundle("zoo").presets }])));
    expect(doc.plugs[0]).toMatchObject({ id: 62001, version: 3, engine: "engines/zoo.engine", flags: 0 });
    expect(doc.plugs[0].presets[0].defaultOctave).toBe(-1);
    expect(() => buildPresetsPush([{ plug: { ...plug, id: 10 }, presets: [] }])).toThrow(OpzRefusedError);
  });
});

describe("userPresets.dat", () => {
  it("accepts the empty store and refuses damaged ones", () => {
    const empty = emptyUserPresets();
    expect(empty.length).toBe(USER_PRESETS_SIZE);
    expect(parseUserPresets(empty)).toEqual({ plugIds: [], userPresets: 0 });
    expect(userPresetsProblems(empty.subarray(1))[0]).toMatch(/must be 351202 bytes/);
    const v2 = empty.slice();
    v2[0] = 2;
    expect(userPresetsProblems(v2)[0]).toMatch(/version is 2/);
    const one = empty.slice();
    new DataView(one.buffer).setUint32(2 + 0x6d8, 62001, true);
    one[2 + 1744] = 0b101;
    expect(parseUserPresets(one)).toEqual({ plugIds: [62001], userPresets: 2 });
  });
});
