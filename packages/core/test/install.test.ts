import { describe, expect, it } from "vitest";
import { OpzConflictError, OpzRefusedError } from "../src/errors.ts";
import { DEMO_MASTER_PLUG, DEMO_USER_SAMPLES, userSamplePlugId } from "../src/fake/demo.ts";
import { getCell } from "../src/formats/settings.ts";
import { outdatedEngines, planInstall, runInstall } from "../src/install.ts";
import { readSnapshot } from "../src/restore.ts";
import { TRACK_MASTER, TRACK_TAPE } from "../src/tracks.ts";
import { addForeignEngine, bundle, rig } from "./helpers.ts";

const lead = () => bundle("zoo_lead");
const kick = () => bundle("zoo_kick", { kind: "drum", memoryslot: 56 }, { id: 62003, trackmask: 0x001 });
const echo = () => bundle("zoo_echo", { kind: "fx", memoryslot: 87 }, { id: 62002, trackmask: 0x300, flags: 1 });
const squash = () =>
  bundle("zoo_squash", { kind: "fx", master: true, memoryslot: 86 }, { id: 62004, trackmask: 0x800, flags: 0 });

describe("planInstall / runInstall", () => {
  it("installs an engine and places it, with a plug move and an emptied slot, in one slot-map write", async () => {
    const r = rig();
    const snapshot = await readSnapshot(r.opz);
    const plan = planInstall(snapshot, [
      { track: 5, slot: 3, target: { kind: "engine", bundle: lead() } },
      { track: 6, slot: 3, target: { kind: "engine", bundle: lead() } },
      { track: 8, slot: 8, target: { kind: "engine", bundle: echo() } },
      { track: 4, slot: 10, target: { kind: "plug", plugId: 3 } },
      { track: 7, slot: 10, target: { kind: "empty" } },
    ]);
    expect(plan.problems).toEqual([]);
    expect(plan.engines.map((b) => b.manifest.name)).toEqual(["zoo_lead", "zoo_echo"]);
    expect(plan.changes.map((c) => `${c.track}:${c.slot} ${c.before.name} -> ${c.after.name || "empty"}`)).toEqual([
      "4:10 bow -> uranus",
      "5:3 uranus -> zoo_lead plug",
      "6:3 uranus -> zoo_lead plug",
      "7:10 bow -> empty",
      "8:8  -> zoo_echo plug",
    ]);
    const syncs = r.fake.syncCount;
    const result = await runInstall(r.opz, plan);
    expect(result).toEqual({
      installed: ["zoo_lead", "zoo_echo"],
      added: ["zoo_lead", "zoo_echo"],
      skipped: [],
      restartNeeded: false,
      slotsWritten: true,
    });
    expect(r.fake.syncCount).toBe(syncs + 2);
    const map = r.fake.slotMap();
    expect([
      getCell(map, 5, 3),
      getCell(map, 6, 3),
      getCell(map, 8, 8),
      getCell(map, 4, 10),
      getCell(map, 7, 10),
    ]).toEqual([62001, 62001, 62002, 3, null]);
    // a second plan with the same engine needs no install
    const again = planInstall(await readSnapshot(r.opz), [
      { track: 7, slot: 10, target: { kind: "engine", bundle: lead() } },
    ]);
    expect(again.engines).toEqual([]);
    expect((await runInstall(r.opz, again)).installed).toEqual([]);
  });

  it("keeps engines and samples on their tracks, and master and tape slot 1 alone", async () => {
    const r = rig();
    const snapshot = await readSnapshot(r.opz);
    const plan = planInstall(snapshot, [
      { track: 0, slot: 2, target: { kind: "engine", bundle: lead() } },
      { track: 8, slot: 9, target: { kind: "engine", bundle: lead() } },
      { track: 5, slot: 1, target: { kind: "engine", bundle: kick() } },
      { track: 1, slot: 1, target: { kind: "engine", bundle: kick() } },
      { track: 4, slot: 1, target: { kind: "engine", bundle: echo() } },
      { track: 11, slot: 2, target: { kind: "engine", bundle: echo() } },
      { track: 11, slot: 1, target: { kind: "empty" } },
      { track: 10, slot: 1, target: { kind: "empty" } },
      { track: 9, slot: 9, target: { kind: "plug", plugId: 1 } },
      { track: 9, slot: 10, target: { kind: "plug", plugId: 99999 } },
      { track: 2, slot: 1, target: { kind: "plug", plugId: userSamplePlugId(DEMO_USER_SAMPLES[0].name) } },
      { track: 5, slot: 2, target: { kind: "plug", plugId: userSamplePlugId(DEMO_USER_SAMPLES[0].name) } },
      { track: 1, slot: 4, target: { kind: "plug", plugId: 101 } },
    ]);
    const text = plan.problems.join("\n");
    expect(text).toMatch(/kick slot 2: zoo_lead plug is a synth/);
    expect(text).toMatch(/fx 1 slot 9: zoo_lead plug is a synth/);
    expect(text).toMatch(/lead slot 1: zoo_kick plug is a drum engine/);
    expect(text).toMatch(/snare slot 1: zoo_kick plug is not made for the snare track/);
    expect(text).toMatch(/bass slot 1: zoo_echo plug is an effect: it goes on fx 1 or fx 2/);
    expect(text).toMatch(/master slot 2: zoo_echo plug is not made for the master track/);
    expect(text).toMatch(/master slot 1: master slot 1 keeps teenage engineering's chorus/);
    expect(text).toMatch(/tape slot 1: tape slot 1 keeps teenage engineering's tape/);
    expect(text).toMatch(/fx 2 slot 9: analog is not an effect/);
    expect(text).toMatch(/plug 99999 is not on your OP-Z/);
    expect(text).toMatch(/lead slot 2: your sample "my-kit" belongs on a drum track/);
    expect(text).not.toMatch(/perc slot 1/); // a copy of a drum sample on another drum track is fine
    expect(text).toMatch(/snare slot 4: te-kicks is a kick kit: it goes on the kick track/);
    await expect(runInstall(r.opz, plan)).rejects.toThrow(OpzRefusedError);
  });

  it("changes nothing on an OP-Z with engines zoon doesn't know", async () => {
    const r = rig();
    addForeignEngine(r);
    const plan = planInstall(await readSnapshot(r.opz), [{ track: 4, slot: 2, target: { kind: "plug", plugId: 3 } }]);
    expect(plan.problems).toHaveLength(1);
    expect(plan.problems[0]).toMatch(/^This OP-Z has engines zoon doesn't know \(dub\)/);
    await expect(runInstall(r.opz, plan)).rejects.toThrow(OpzRefusedError);
    expect(r.fake.syncCount).toBe(0);
  });

  it("replaces your sample in its last slot with a warning, unless the change moves it", async () => {
    const r = rig();
    const kit = userSamplePlugId(DEMO_USER_SAMPLES[0].name);
    const moved = planInstall(await readSnapshot(r.opz), [
      { track: 3, slot: 4, target: { kind: "plug", plugId: 110 } }, // TeFX
      { track: 3, slot: 5, target: { kind: "plug", plugId: kit } },
    ]);
    expect(moved).toMatchObject({ problems: [], warnings: [], releasedSamples: [] });
    const plan = planInstall(await readSnapshot(r.opz), [{ track: 3, slot: 4, target: { kind: "empty" } }]);
    expect(plan.problems).toEqual([]);
    expect(plan.releasedSamples).toEqual([kit]);
    expect(plan.warnings).toEqual([
      'Your sample "my-kit" is in no slot now: the OP-Z deletes it the next time it goes into content mode.',
    ]);
    await runInstall(r.opz, plan);
    expect(getCell(r.fake.slotMap(), 3, 4)).toBeNull();
    expect(r.fake.plugs().plugs.some((p) => p.id === kit)).toBe(true); // the plug and its file stay until content mode
  });

  it("allows tape effects and TE's effects on tape slots 2–10 and refuses engines that clash with the device", async () => {
    const r = rig();
    const snapshot = await readSnapshot(r.opz);
    const tapeEcho = bundle("zoo_echo", { kind: "fx", tape: true, memoryslot: 87 }, { id: 62002, trackmask: 0x300 });
    const ok = planInstall(snapshot, [
      { track: TRACK_TAPE, slot: 2, target: { kind: "engine", bundle: tapeEcho } },
      { track: TRACK_TAPE, slot: 3, target: { kind: "plug", plugId: 30 } },
      { track: TRACK_TAPE, slot: 4, target: { kind: "plug", plugId: 32 } },
    ]);
    expect(ok.problems).toEqual([]);
    const fxOnly = planInstall(snapshot, [{ track: TRACK_TAPE, slot: 2, target: { kind: "engine", bundle: echo() } }]);
    expect(fxOnly.problems).toEqual(["tape slot 2: zoo_echo plug is not made for the tape track."]);
    const clash = planInstall(snapshot, [
      { track: 5, slot: 1, target: { kind: "engine", bundle: bundle("zoo_x", { memoryslot: 27 }) } },
      {
        track: 5,
        slot: 2,
        target: { kind: "engine", bundle: bundle("zoo_y", { caution: "froze an OP-Z" }, { id: 62009 }) },
      },
    ]);
    expect(clash.problems.join("\n")).toMatch(/memory slot 27, which engines\/analoga.engine uses/);
    expect(clash.problems.join("\n")).toMatch(/not offered for a real OP-Z: froze an OP-Z/);
    const demo = planInstall(
      snapshot,
      [{ track: 5, slot: 2, target: { kind: "engine", bundle: bundle("zoo_y", { caution: "x" }, { id: 62009 }) } }],
      {
        allowCaution: true,
      },
    );
    expect(demo.problems).toEqual([]);
  });

  it("allows master effects on master slots 2–10 only, and TE's chorus nowhere else", async () => {
    const r = rig();
    const snapshot = await readSnapshot(r.opz);
    const ok = planInstall(snapshot, [
      { track: TRACK_MASTER, slot: 2, target: { kind: "engine", bundle: squash() } },
      { track: TRACK_MASTER, slot: 3, target: { kind: "plug", plugId: DEMO_MASTER_PLUG } },
    ]);
    expect(ok.problems).toEqual([]);
    const bad = planInstall(snapshot, [
      { track: 8, slot: 9, target: { kind: "engine", bundle: squash() } },
      { track: TRACK_TAPE, slot: 2, target: { kind: "engine", bundle: squash() } },
      { track: TRACK_MASTER, slot: 4, target: { kind: "plug", plugId: 30 } },
      { track: 9, slot: 10, target: { kind: "plug", plugId: DEMO_MASTER_PLUG } },
    ]);
    const text = bad.problems.join("\n");
    expect(text).toMatch(/fx 1 slot 9: zoo_squash plug is made for the master track/);
    expect(text).toMatch(/tape slot 2: zoo_squash plug is made for the master track/);
    expect(text).toMatch(/master slot 4: delay can't go on the master track/);
    expect(text).toMatch(/fx 2 slot 10: chorus only goes on the master track/);
  });

  it("keeps TE's delay off fx 2: its buffer only fits fx 1 and tape", async () => {
    const r = rig();
    const plan = planInstall(await readSnapshot(r.opz), [
      { track: 9, slot: 7, target: { kind: "plug", plugId: 30 } },
      { track: 9, slot: 8, target: { kind: "plug", plugId: 31 } },
      { track: 8, slot: 7, target: { kind: "plug", plugId: 31 } },
    ]);
    expect(plan.problems).toEqual(["fx 2 slot 7: delay can't go on fx 2: its 2 MB buffer only fits fx 1 and tape."]);
  });

  it("refuses to write if the slots changed on the device since the snapshot", async () => {
    const r = rig();
    const snapshot = await readSnapshot(r.opz);
    const plan = planInstall(snapshot, [{ track: 4, slot: 10, target: { kind: "plug", plugId: 3 } }]);
    const other = planInstall(snapshot, [{ track: 4, slot: 9, target: { kind: "plug", plugId: 3 } }]);
    await runInstall(r.opz, other);
    await expect(runInstall(r.opz, plan)).rejects.toThrow(OpzConflictError);
  });

  it("updates an engine already in its slot: picked again, or as an update, with no slot change", async () => {
    const r = rig();
    await runInstall(
      r.opz,
      planInstall(await readSnapshot(r.opz), [{ track: 5, slot: 3, target: { kind: "engine", bundle: lead() } }]),
    );
    const v2 = bundle("zoo_lead", { engine_version: 2 }, { version: 2 });
    const snapshot = await readSnapshot(r.opz);
    expect(outdatedEngines(snapshot.settings.plugsFile, [lead(), v2, kick()]).map((o) => [o.from, o.to])).toEqual([
      [1, 2],
    ]);

    const again = planInstall(snapshot, [{ track: 5, slot: 3, target: { kind: "engine", bundle: v2 } }]);
    expect(again.problems).toEqual([]);
    expect(again.changes).toEqual([]);
    expect(again.updates).toEqual([{ name: "zoo_lead", plugId: 62001, from: 1, to: 2 }]);

    const update = planInstall(snapshot, [], { updates: [v2] });
    expect(update.problems).toEqual([]);
    expect(update.changes).toEqual([]);
    expect(update.engines.map((b) => b.manifest.plug.version)).toEqual([2]);
    const result = await runInstall(r.opz, update);
    expect(result).toMatchObject({ installed: ["zoo_lead"], added: [], restartNeeded: true, slotsWritten: false });
    expect(r.fake.plugs().plugs.find((p) => p.id === 62001)?.version).toBe(2);
    expect(getCell(r.fake.slotMap(), 5, 3)).toBe(62001);

    const after = await readSnapshot(r.opz);
    expect(planInstall(after, [], { updates: [v2] }).engines).toEqual([]);
    expect(planInstall(after, [], { updates: [lead()] }).warnings.join()).toMatch(/newer version of zoo_lead \(2\)/);
    expect(planInstall(after, [], { updates: [echo()] }).problems.join()).toMatch(/zoo_echo is not on your OP-Z/);
  });
});
