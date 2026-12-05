import { describe, expect, it } from "vitest";
import { bytesEqual, utf8 } from "../src/bytes.ts";
import { crc32 } from "../src/crc32.ts";
import { getDir, listDir, readDiskFile, removeDiskFile, writeDiskFile } from "../src/disk.ts";
import { OpzTimeoutError } from "../src/errors.ts";
import { demoAiff } from "../src/fake/aiff.ts";
import {
  DEMO_TAPE_PLUG,
  DEMO_USER_SAMPLES,
  demoState,
  isDemoBackup,
  isDemoPlugs,
  userSamplePlugId,
} from "../src/fake/demo.ts";
import { FakeDisk } from "../src/fake/disk.ts";
import { FakeOpz } from "../src/fake/opz.ts";
import { parseProject, projectPath } from "../src/formats/project.ts";
import { getCell, setCell, slotMapProblems, unassignedUserSamples } from "../src/formats/settings.ts";
import { emptyUserPresets } from "../src/formats/userpresets.ts";
import { FileSession } from "../src/session.ts";
import { decodePlayState, readPlayState } from "../src/statesync.ts";
import { realClock, VirtualClock } from "../src/transport.ts";
import { rig } from "./helpers.ts";

describe("demo state", () => {
  it("is a consistent factory-like OP-Z", () => {
    const fake = new FakeOpz(demoState(), { clock: new VirtualClock() });
    const map = fake.slotMap();
    const plugs = fake.plugs();
    expect(slotMapProblems(map, plugs, map)).toEqual([]);
    expect(unassignedUserSamples(map, plugs)).toEqual([]);
    for (let t = 0; t < 4; t++) for (let s = 1; s <= 3; s++) expect(getCell(map, t, s)).not.toBeNull();
    expect(getCell(map, 0, 4)).toBeNull(); // TE's kits in drum slots 1–3 only
    for (let t = 4; t < 8; t++) for (let s = 1; s <= 10; s++) expect(getCell(map, t, s)).not.toBeNull();
    expect(getCell(map, 8, 7)).toBeNull();
    expect(map.tracks.find((t) => t.index === 9)?.packs.map((p) => p.id)).not.toContain(30); // delay: fx 1 only
    expect(getCell(map, 10, 1)).toBe(DEMO_TAPE_PLUG);
    expect(getCell(map, 3, 4)).toBe(crc32(utf8("samplepacks/user/my-kit.aif")));
    expect(getCell(map, 5, 10)).toBe(crc32(utf8("samplepacks/user/my-sample.aif")));
    const users = plugs.plugs.filter((p) => p.flags & 2);
    expect(users.map((p) => p.engine).sort()).toEqual([
      "engines/sampleplayergain.engine",
      "engines/synthsampler.engine",
    ]);
    for (const u of users) expect(fake.files.has(u.samples)).toBe(true);
    const used = Array.from(
      { length: 10 },
      (_, i) => parseProject(fake.project(i + 1)).patterns.filter((p) => p.used).length,
    );
    expect(used).toEqual([2, 3, 1, 4, 1, 2, 0, 0, 0, 0]);
    expect(fake.active).toEqual({ project: 1, pattern: 1 });
    expect(new TextDecoder().decode(demoAiff(1).subarray(0, 4))).toBe("FORM");
    for (const engine of plugs.engines) expect(fake.files.has(engine.path)).toBe(false); // no TE material
  });

  it("is recognised in a backup, and a real factory pack list is not", () => {
    const fake = new FakeOpz(demoState(), { clock: new VirtualClock() });
    expect(isDemoBackup({ files: fake.files })).toBe(true);
    const plugs = fake.plugs();
    // TE's kits under TE's own ids (121, 125, 134…) are a real OP-Z's
    const real = plugs.plugs.map((p) => (p.id >= 101 && p.id <= 112 ? { ...p, id: p.id + 40 } : p));
    expect(isDemoPlugs({ ...plugs, plugs: real })).toBe(false);
    // an earlier demo's made-up packs still are the demo's
    const old = [1, 2, 3].map((s) => ({ ...plugs.plugs[0]!, id: 100 + s, samples: `samplepacks/demo-kick-${s}.aif` }));
    expect(isDemoPlugs({ ...plugs, plugs: old })).toBe(true);
    // and so is one with the red kits it had in slot 2
    const red = plugs.plugs.map((p) => ({ ...p, samples: p.samples.replace(/Alain(Kicks|Snares|Perc|FX)/, "red$1") }));
    expect(red.some((p) => p.samples === "samplepacks/redKicks.aif")).toBe(true);
    expect(isDemoPlugs({ ...plugs, plugs: red.filter((p) => !/(Te|Cuckoo)/.test(p.samples)) })).toBe(true);
    expect(isDemoBackup({ files: new Map() })).toBe(false);
  });
});

describe("FakeOpz", () => {
  it("drops deeper paths but still completes the sync", async () => {
    const clock = new VirtualClock();
    const fake = new FakeOpz(demoState(), { clock });
    const s = new FileSession(fake.transport(), { clock });
    await s.open();
    // bypass the host's own refusal to see the device rule
    const sent = await s.push([{ path: "samplepacks/ok.aif", data: Uint8Array.of(1, 2) }]);
    expect(sent.requested).toEqual(["samplepacks/ok.aif"]);
    expect(fake.files.has("samplepacks/ok.aif")).toBe(true);
    expect(fake.syncCount).toBe(1);
  });

  it("imports patch.json: engine and plug, tracks only if listed, version rule, keeps the file", () => {
    const fake = new FakeOpz(demoState(), { clock: new VirtualClock() });
    const entry = (version: number, tracks: number[]) => ({
      engine: { path: "engines/zoo.engine", memoryslot: 57, version: 1 },
      plug: { id: 62001, version, engine: "engines/zoo.engine", samples: "", flags: 0, presets: [] },
      tracks,
    });
    fake.importPatch({ auto_import: [entry(1, [])] });
    expect(fake.plugs().plugs.find((p) => p.id === 62001)?.version).toBe(1);
    expect(fake.slotMap().tracks.some((t) => t.packs.some((p) => p.id === 62001))).toBe(false);
    fake.importPatch({ auto_import: [entry(1, [8])] });
    expect(fake.log).toContain("plug 62001 skipped (version 1 <= 1)");
    expect(getCell(fake.slotMap(), 8, 7)).toBe(62001);
    fake.importPatch({ plugs: [{ id: 62001, version: 1, engine: "engines/zoo.engine", presets: [] }] });
    expect(fake.log.filter((l) => l === "imported plug 62001 v1")).toHaveLength(2);
  });

  it("goes quiet in content mode and models the user-sample cleanup", async () => {
    const { fake, opz } = rig();
    fake.enterContentMode();
    expect(fake.mode).toBe("content");
    await expect(opz.readSettings()).rejects.toThrow(OpzTimeoutError);
    const plugs = fake.plugs();
    const map = fake.slotMap();
    fake.writeSettings(plugs, setCell(map, 3, 4, null));
    expect(fake.leaveContentMode()).toEqual(["samplepacks/user/my-kit.aif"]);
    expect(fake.mode).toBe("normal");
    expect(fake.plugs().plugs.some((p) => p.samples.endsWith("my-kit.aif"))).toBe(false);
  });

  it("works on real time too (the demo)", async () => {
    const fake = new FakeOpz(demoState(), { clock: realClock, latencyMs: 0 });
    const s = new FileSession(fake.transport(), { clock: realClock });
    await s.open();
    expect(bytesEqual(await s.pull("settings/plugs.json"), fake.files.get("settings/plugs.json")!)).toBe(true);
    await s.close();
  });
});

describe("StateSync play state", () => {
  it("decodes $07", () => {
    const p = new Uint8Array(20);
    p.set([1, (4 << 4) | 6, 0, 4], 16);
    expect(decodePlayState(p)).toEqual({ project: 5, pattern: 7 });
    p[19] = 10;
    expect(decodePlayState(p)).toBeNull();
    expect(decodePlayState(new Uint8Array(19))).toBeNull();
  });

  it("reads the active project and stops cleanly", async () => {
    const clock = new VirtualClock();
    const fake = new FakeOpz(demoState(), { clock });
    fake.active = { project: 10, pattern: 16 };
    const t = fake.transport();
    expect(await readPlayState(t, { clock })).toEqual({ project: 10, pattern: 16 });
    expect(fake.syncCount).toBe(0);
    // nothing to close: once the hellos stop, the OP-Z ends the session and the next read gets a fresh burst
    clock.advance(6);
    fake.active = { project: 2, pattern: 1 };
    expect(await readPlayState(t, { clock })).toEqual({ project: 2, pattern: 1 });
  });

  it("times out on a silent OP-Z", async () => {
    const clock = new VirtualClock();
    const fake = new FakeOpz(demoState(), { clock });
    fake.inject({ kind: "silent" });
    await expect(readPlayState(fake.transport(), { clock })).rejects.toThrow(OpzTimeoutError);
  });
});

describe("FakeDisk", () => {
  it("shows the content-mode view of the device", async () => {
    const fake = new FakeOpz(demoState(), { clock: new VirtualClock() });
    fake.writeSettings(fake.plugs(), setCell(fake.slotMap(), 0, 10, 101)); // TeKicks twice
    const disk = new FakeDisk(fake);
    expect(fake.mode).toBe("content");
    expect((await listDir(disk)).map((e) => e.name)).toEqual([
      "bounces",
      "config",
      "projects",
      "rejected",
      "samplepacks",
    ]);
    const sample = await getDir(disk, "samplepacks/4-sample/04");
    expect((await listDir(sample!)).map((e) => e.name)).toEqual(["my-kit.aif"]);
    expect(await readDiskFile(disk, "samplepacks/1-kick/10/~TeKicks.aif")).toEqual(new Uint8Array(0));
    expect((await readDiskFile(disk, "samplepacks/1-kick/01/TeKicks.aif"))!.length).toBeGreaterThan(100);
    expect(await listDir((await getDir(disk, "samplepacks/5-bass/01"))!)).toEqual([]);
    expect(bytesEqual((await readDiskFile(disk, "config/userPresets.dat"))!, emptyUserPresets())).toBe(true);
    expect(bytesEqual((await readDiskFile(disk, projectPath(3)))!, fake.project(3))).toBe(true);
    expect(await readDiskFile(disk, "nope/x")).toBeNull();
    await expect(disk.getFileHandle("projects")).rejects.toMatchObject({ name: "TypeMismatchError" });
  });

  it("imports the disk on eject: projects, config, samples into slots, cleanup", async () => {
    const fake = new FakeOpz(demoState(), { clock: new VirtualClock() });
    const disk = new FakeDisk(fake);
    const project = fake.project(9).slice();
    project[4 + 516] = 99;
    await writeDiskFile(disk, projectPath(9), project);
    await writeDiskFile(disk, "config/general.json", utf8('{"backlit_keys":true}'));
    // a new sample in kick slot 2 (replacing a factory pack), the user's kit taken out of its slot
    await removeDiskFile(disk, "samplepacks/1-kick/02/AlainKicks.aif");
    await writeDiskFile(disk, "samplepacks/1-kick/02/new-kick.aif", demoAiff(77));
    await removeDiskFile(disk, "samplepacks/4-sample/04/my-kit.aif");
    const report = disk.eject();
    expect(fake.mode).toBe("normal");
    expect(report.projects).toEqual([9]);
    expect(report.config).toEqual(["config/general.json"]);
    const newId = crc32(utf8("samplepacks/user/new-kick.aif"));
    expect(report.newSamples).toEqual([{ id: newId, path: "samplepacks/user/new-kick.aif" }]);
    expect(report.slots).toEqual([
      { track: 0, slot: 2, before: 102, after: newId },
      { track: 3, slot: 4, before: userSamplePlugId(DEMO_USER_SAMPLES[0].name), after: null },
    ]);
    expect(report.removedSamples).toEqual(["samplepacks/user/my-kit.aif"]);
    expect(parseProject(fake.project(9)).tempo).toBe(99);
    expect(getCell(fake.slotMap(), 0, 2)).toBe(newId);
    expect(fake.plugs().plugs.find((p) => p.id === newId)).toMatchObject({
      flags: 2,
      engine: "engines/sampleplayergain.engine",
    });
    expect(() => disk.eject()).toThrow();
    await expect(readDiskFile(disk, "config/general.json")).rejects.toMatchObject({ name: "NotReadableError" });
  });

  it("can stand alone from a state and inject write faults", async () => {
    const disk = new FakeDisk();
    disk.inject({ kind: "corrupt-write", path: "config/midi.json" });
    await writeDiskFile(disk, "config/midi.json", utf8("{}"));
    expect(disk.files.get("config/midi.json")).not.toEqual(utf8("{}"));
    disk.inject({ kind: "fail-write", path: "config/dmx.json" });
    await expect(writeDiskFile(disk, "config/dmx.json", utf8("{}"))).rejects.toThrow();
    await expect(disk.removeEntry("projects")).rejects.toMatchObject({ name: "InvalidModificationError" });
    await disk.removeEntry("rejected");
    expect((await listDir(disk)).map((e) => e.name)).not.toContain("rejected");
  });
});
