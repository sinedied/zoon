import { describe, expect, it } from "vitest";
import { addDiskToBackup } from "../src/backup/disk.ts";
import type { Backup } from "../src/backup/manifest.ts";
import { quickBackup } from "../src/backup/quick.ts";
import { bytesEqual } from "../src/bytes.ts";
import type { DeviceSettings } from "../src/device.ts";
import { OpzRefusedError, OpzVerifyError } from "../src/errors.ts";
import { DEMO_USER_SAMPLES, userSamplePlugId } from "../src/fake/demo.ts";
import { FakeDisk } from "../src/fake/disk.ts";
import { getTrackPlug, projectPath, setTrackPlug } from "../src/formats/project.ts";
import {
  getCell,
  parsePlugs,
  parseSlotMap,
  SLOT_CONFIGURATION,
  serializeSlotMap,
  setCell,
} from "../src/formats/settings.ts";
import {
  planDiskRestore,
  planRestore,
  readSnapshot,
  runDiskRestore,
  runRestore,
  snapshotFromBackup,
} from "../src/restore.ts";
import { addForeignEngine, bundle, rejection, rig } from "./helpers.ts";

const NOW = () => new Date("2026-11-03T12:00:00.000Z");
const SAMPLE_1 = userSamplePlugId(DEMO_USER_SAMPLES[0].name); // my-kit, sample slot 4
const SAMPLE_2 = userSamplePlugId("my-sample-2.aif");
const SAMPLE_3 = userSamplePlugId("my-sample-3.aif");

/** The demo with two more of the user's samples on the sample track, in slots 9 and 10. */
function samplesRig(): ReturnType<typeof rig> {
  const r = rig();
  r.fake.addUserSample("my-sample-2.aif", new Uint8Array(64).fill(2), 3, 9);
  r.fake.addUserSample("my-sample-3.aif", new Uint8Array(64).fill(3), 3, 10);
  return r;
}

/** The settings as the fake holds them, without a MIDI session (the fake may be in content mode). */
function settingsOf(r: ReturnType<typeof rig>): DeviceSettings {
  const slotConfiguration = r.fake.files.get(SLOT_CONFIGURATION)!;
  const plugs = r.fake.files.get("settings/plugs.json")!;
  return { slotConfiguration, plugs, slotMap: parseSlotMap(slotConfiguration), plugsFile: parsePlugs(plugs) };
}

async function backupOf(
  r: ReturnType<typeof rig>,
  engines = new Map<number, ReturnType<typeof bundle>>(),
): Promise<Backup> {
  return quickBackup(r.opz, { app: "test", engines: (id) => engines.get(id), now: NOW });
}

describe("planRestore + runRestore", () => {
  it("puts slots and projects back, the open project last, unchanged projects skipped", async () => {
    const r = rig();
    const backup = await backupOf(r);
    // the user changes things on the device
    const map = setCell(setCell(r.fake.slotMap(), 4, 1, 5), 8, 9, 33);
    r.fake.files.set(SLOT_CONFIGURATION, serializeSlotMap(map));
    for (const n of [1, 2, 5]) r.fake.files.set(projectPath(n), setTrackPlug(r.fake.project(n), 4, 7, [1]));
    r.fake.active = { project: 2, pattern: 1 };

    const snapshot = await readSnapshot(r.opz);
    const plan = planRestore(snapshot, backup);
    expect(plan.blocked).toEqual([]);
    expect(plan.slotChanges.map((c) => [c.track, c.slot, c.before.plugId, c.after.plugId])).toEqual([
      [4, 1, 5, 1],
      [8, 9, 33, null],
    ]);
    expect(plan.slotChanges[0].after.name).toBe("analog");
    expect(plan.projects.filter((p) => p.changed).map((p) => p.n)).toEqual([1, 5, 2]);
    expect(plan.projects.at(-1)).toMatchObject({ n: 2, isActive: true, changed: true });
    expect(plan.warnings.join()).toMatch(/Project 2 is open on your OP-Z: it is restored last/);
    expect(plan.engines).toEqual([]);

    const lines: string[] = [];
    const result = await runRestore(r.opz, plan, { log: (l) => lines.push(l) });
    expect(result).toEqual({
      ok: true,
      applied: { tePacks: [], engines: [], slots: true, projects: [1, 5, 2] },
      restartNeeded: false,
    });
    expect(lines.at(-1)).toBe("restore: writing project 2");
    for (let n = 1; n <= 10; n++) expect(bytesEqual(r.fake.project(n), backup.files.get(projectPath(n))!)).toBe(true);
    expect(getCell(r.fake.slotMap(), 4, 1)).toBe(1);
  });

  it("restores only the chosen parts, and uses the pre-restore backup as the snapshot", async () => {
    const r = rig();
    const backup = await backupOf(r);
    r.fake.files.set(projectPath(3), setTrackPlug(r.fake.project(3), 4, 7, [1]));
    r.fake.files.set(SLOT_CONFIGURATION, serializeSlotMap(setCell(r.fake.slotMap(), 4, 1, 5)));
    const safety = await backupOf(r);
    const plan = planRestore(snapshotFromBackup(safety), backup, { slots: false, projects: [3] });
    expect(plan.slotChanges).toEqual([]);
    expect(plan.projects.map((p) => [p.n, p.changed])).toEqual([[3, true]]);
    const result = await runRestore(r.opz, plan);
    expect(result.applied).toEqual({ tePacks: [], engines: [], slots: false, projects: [3] });
    expect(getCell(r.fake.slotMap(), 4, 1)).toBe(5);
  });

  it("re-installs zoon engines from the backup before placing them", async () => {
    const r = rig();
    const zoo = bundle("zoo_lead");
    await r.opz.install([zoo]);
    let s = await r.opz.readSettings();
    await r.opz.writeSlotMap(setCell(s.slotMap, 5, 2, 62001), s.slotConfiguration);
    const backup = await backupOf(r, new Map([[62001, zoo]]));
    // a factory reset: the plug is gone, the slot is back to TE's sound
    const plugs = r.fake.plugs();
    plugs.plugs = plugs.plugs.filter((p) => p.id !== 62001);
    plugs.engines = plugs.engines.filter((e) => e.path !== "engines/zoo_lead.engine");
    r.fake.writeSettings(plugs, setCell(r.fake.slotMap(), 5, 2, 2));
    r.fake.files.delete("engines/zoo_lead.engine");

    const plan = planRestore(await readSnapshot(r.opz), backup);
    expect(plan.engines.map((b) => b.manifest.name)).toEqual(["zoo_lead"]);
    expect(plan.slotChanges[0]).toMatchObject({ track: 5, slot: 2, after: { plugId: 62001, name: "zoo_lead plug" } });
    const result = await runRestore(r.opz, plan);
    expect(result.ok).toBe(true);
    expect(result.applied.engines).toEqual(["zoo_lead"]);
    expect(getCell(r.fake.slotMap(), 5, 2)).toBe(62001);
    s = await r.opz.readSettings();
    expect(s.plugsFile.plugs.some((p) => p.id === 62001)).toBe(true);
    // without the engine part, the cell stays and says why
    r.fake.writeSettings(plugs, setCell(r.fake.slotMap(), 5, 2, 2));
    const noEngines = planRestore(await readSnapshot(r.opz), backup, { engines: false });
    expect(noEngines.slotChanges).toEqual([]);
    expect(noEngines.warnings.join()).toMatch(/zoo_lead is not on the OP-Z; restore the engines too/);
  });

  it("skips cells of samples the OP-Z lost, and never orphans the samples it has", async () => {
    const r = samplesRig();
    const backup = await backupOf(r);
    // sample 1 is gone from the device; sample 2 moved to slot 5 and a new sample took slot 9
    r.fake.enterContentMode();
    const plugs = r.fake.plugs();
    plugs.plugs = plugs.plugs.filter((p) => p.id !== SAMPLE_1);
    let map = setCell(r.fake.slotMap(), 3, 4, null);
    map = setCell(map, 3, 5, SAMPLE_2);
    r.fake.writeSettings(plugs, map);
    const added = r.fake.addUserSample("fresh.aif", new Uint8Array(64).fill(1), 3, 9);
    r.fake.leaveContentMode();

    const plan = planRestore(await readSnapshot(r.opz), backup);
    expect(plan.blocked).toEqual([]);
    const warnings = plan.warnings.join("\n");
    expect(warnings).toMatch(/sample slot 4: your sample "my-kit" is not on the OP-Z any more/);
    expect(warnings).toMatch(
      /Your sample "fresh" moves to sample slot 4: the backup puts another plug in sample slot 9/,
    );
    expect(getCell(plan.nextSlotMap, 3, 4)).toBe(added.id);
    expect(getCell(plan.nextSlotMap, 3, 9)).toBe(SAMPLE_2);
    expect(getCell(plan.nextSlotMap, 3, 5)).toBeNull();
    const result = await runRestore(r.opz, plan);
    expect(result.ok).toBe(true);
    expect(r.fake.leaveContentMode()).toEqual([]); // nothing would be deleted by content mode
  });

  it("blocks when a current sample would have no free slot left", async () => {
    const r = rig();
    let full = r.fake.slotMap();
    for (let t = 0; t < 4; t++) {
      for (let s = 1; s <= 10; s++) if (getCell(full, t, s) === null) full = setCell(full, t, s, 101 + 3 * t);
    }
    r.fake.writeSettings(r.fake.plugs(), full);
    const backup = await backupOf(r);
    r.fake.enterContentMode();
    r.fake.addUserSample("fresh.aif", new Uint8Array(64).fill(1), 3, 1);
    r.fake.leaveContentMode();
    // the backup fills every drum slot
    const plan = planRestore(await readSnapshot(r.opz), backup);
    expect(plan.blocked.join()).toMatch(/Your sample "fresh" would be left without a slot/);
    const e = await rejection(runRestore(r.opz, plan));
    expect(e).toBeInstanceOf(OpzRefusedError);
    expect(r.fake.syncCount).toBe(0);
  });

  it("writes the project open at run time last, even if another one was open when planned", async () => {
    const r = rig();
    const backup = await backupOf(r);
    for (const n of [3, 6, 8]) r.fake.files.set(projectPath(n), setTrackPlug(r.fake.project(n), 4, 7, [1]));
    const plan = planRestore(await readSnapshot(r.opz), backup);
    expect(plan.projects.filter((p) => p.changed).map((p) => p.n)).toEqual([3, 6, 8]);
    r.fake.active = { project: 3, pattern: 1 };
    const lines: string[] = [];
    const result = await runRestore(r.opz, plan, { log: (l) => lines.push(l) });
    expect(result.applied.projects).toEqual([6, 8, 3]);
  });

  it("stops at the first failure and reports what was applied", async () => {
    const r = rig();
    const backup = await backupOf(r);
    for (const n of [4, 6]) r.fake.files.set(projectPath(n), setTrackPlug(r.fake.project(n), 4, 7, [1]));
    const plan = planRestore(await readSnapshot(r.opz), backup);
    r.fake.inject({ kind: "refuse-write", path: projectPath(6), times: 2 }); // the write and the probe's
    const result = await runRestore(r.opz, plan);
    expect(result.ok).toBe(false);
    expect(result.failedAt).toBe("project 6");
    expect(result.applied.projects).toEqual([4]);
    expect(result.error).toBeInstanceOf(OpzVerifyError);
    expect(getTrackPlug(r.fake.project(6), 1, 4)).toBe(7);
  });
});

describe("an OP-Z with engines zoon doesn't know", () => {
  it("is backed up, but never restored over MIDI or through the disk", async () => {
    const r = rig();
    addForeignEngine(r);
    const backup = await backupOf(r);
    expect(backup.manifest.summary.projects).toHaveLength(10);
    const plan = planRestore(await readSnapshot(r.opz), backup);
    expect(plan.blocked[0]).toMatch(/engines zoon doesn't know \(dub\).*factory reset it before using zoon/);
    await expect(runRestore(r.opz, plan)).rejects.toThrow(OpzRefusedError);
    const settings = await r.opz.readSettings();
    const disk = await planDiskRestore(new FakeDisk(r.fake), backup, settings);
    expect(disk.blocked).toEqual([plan.blocked[0]]);
    expect(r.fake.syncCount).toBe(0);
  });
});

describe("disk restore (full restore, content mode)", () => {
  it("brings lost samples, config and projects back through the disk, then the slots over MIDI", async () => {
    const r = samplesRig();
    const quick = await backupOf(r);
    await r.opz.textCommand("restart-into-content");
    const full = await addDiskToBackup(quick, new FakeDisk(r.fake));
    r.fake.leaveContentMode();

    // disaster: samples 1 and 2 deleted (out of their slots, then content mode cleaned up), config changed
    const plugs = r.fake.plugs();
    r.fake.writeSettings(plugs, setCell(setCell(r.fake.slotMap(), 3, 4, null), 3, 9, null));
    r.fake.enterContentMode();
    r.fake.leaveContentMode();
    expect(r.fake.plugs().plugs.some((p) => p.id === SAMPLE_1)).toBe(false);
    r.fake.files.set("config/general.json", new TextEncoder().encode('{"backlit_keys":true}'));
    r.fake.files.set(projectPath(7), setTrackPlug(r.fake.project(7), 4, 7));

    // MIDI plan first: the lost samples' cells are skipped
    const before = planRestore(await readSnapshot(r.opz), full);
    expect(before.warnings.filter((w) => /not on the OP-Z any more/.test(w))).toHaveLength(2);

    // disk part
    const settings = await r.opz.readSettings();
    await r.opz.textCommand("restart-into-content");
    const disk = new FakeDisk(r.fake);
    const plan = await planDiskRestore(disk, full, settings);
    expect(plan.blocked).toEqual([]);
    expect(plan.writes.map((w) => [w.kind, w.path])).toEqual([
      ["user-sample", "samplepacks/4-sample/04/my-kit.aif"],
      ["user-sample", "samplepacks/4-sample/09/my-sample-2.aif"],
      ["config", "config/general.json"],
      ["project", projectPath(7)],
    ]);
    expect(plan.writes[0].replaces).toEqual([]);
    expect(plan.unchanged).toContain("samplepacks/4-sample/10/my-sample-3.aif");
    const progress: number[] = [];
    const result = await runDiskRestore(disk, plan, { onProgress: (p) => progress.push(p.done) });
    expect(result.written).toHaveLength(4);
    expect(result.removed).toEqual([]);
    expect(progress.at(-1)).toBe(4);
    const report = disk.eject();
    expect(report.newSamples.map((s) => s.id).sort()).toEqual([SAMPLE_1, SAMPLE_2].sort());
    expect(report.removedSamples).toEqual([]);

    // then the MIDI part has nothing left to skip
    const after = planRestore(await readSnapshot(r.opz), full);
    expect(after.warnings.filter((w) => /not on the OP-Z any more/.test(w))).toEqual([]);
    expect(after.slotChanges).toEqual([]);
    expect(after.projects.filter((p) => p.changed)).toEqual([]);
    expect(getCell(r.fake.slotMap(), 3, 4)).toBe(SAMPLE_1);
    expect(r.fake.files.get("config/general.json")).toEqual(full.files.get("disk/config/general.json"));
  });

  it("counts a sample in several slots: overwriting all of them is refused", async () => {
    const r = samplesRig();
    // the backup has my-sample-2 in sample slot 9 and my-sample-3 in slot 10
    const quick = await backupOf(r);
    await r.opz.textCommand("restart-into-content");
    const full = await addDiskToBackup(quick, new FakeDisk(r.fake));
    r.fake.leaveContentMode();
    // now a new sample sits in slots 9 and 10 (the second shows as ~x.aif); 2 and 3 are gone
    r.fake.enterContentMode();
    const plugs = r.fake.plugs();
    plugs.plugs = plugs.plugs.filter((p) => p.id !== SAMPLE_2 && p.id !== SAMPLE_3);
    r.fake.writeSettings(plugs, r.fake.slotMap());
    const x = r.fake.addUserSample("x.aif", new Uint8Array(64).fill(3), 3, 9);
    r.fake.writeSettings(r.fake.plugs(), setCell(r.fake.slotMap(), 3, 10, x.id));
    r.fake.leaveContentMode();
    const disk = new FakeDisk(r.fake);
    expect(disk.files.has("samplepacks/4-sample/10/~x.aif")).toBe(true);
    const plan = await planDiskRestore(disk, full, settingsOf(r));
    expect(plan.blocked).toHaveLength(1);
    expect(plan.blocked[0]).toMatch(/sample slot 9 holds your sample "x"/);
  });

  it("refuses to push a current sample out of every slot, and rolls a bad write back", async () => {
    const r = rig();
    const quick = await backupOf(r);
    await r.opz.textCommand("restart-into-content");
    const full = await addDiskToBackup(quick, new FakeDisk(r.fake));
    r.fake.leaveContentMode();
    // a new sample now sits where my-kit was in the backup, and my-sample-1 is gone
    r.fake.enterContentMode();
    const plugs = r.fake.plugs();
    plugs.plugs = plugs.plugs.filter((p) => p.id !== SAMPLE_1);
    r.fake.writeSettings(plugs, r.fake.slotMap());
    r.fake.addUserSample("fresh.aif", new Uint8Array(64).fill(1), 3, 4);
    r.fake.files.delete("samplepacks/user/my-kit.aif");
    r.fake.leaveContentMode();
    const settings = await r.opz.readSettings();
    const disk = new FakeDisk(r.fake);
    const plan = await planDiskRestore(disk, full, settings);
    expect(plan.blocked.join()).toMatch(/sample slot 4 holds your sample "fresh"/);
    await expect(runDiskRestore(disk, plan)).rejects.toThrow(OpzRefusedError);

    const ok = { ...plan, blocked: [], writes: plan.writes.filter((w) => w.kind === "config" || w.kind === "project") };
    ok.writes.push({ path: "config/midi.json", data: new TextEncoder().encode("{}"), kind: "config", replaces: [] });
    disk.inject({ kind: "corrupt-write", path: "config/midi.json" });
    const original = disk.files.get("config/midi.json")!.slice();
    const e = await rejection(runDiskRestore(disk, ok));
    expect(e).toBeInstanceOf(OpzVerifyError);
    expect(e.message).toMatch(/put back as it was/);
    expect(disk.files.get("config/midi.json")).toEqual(original);
  });
});
