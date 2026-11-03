import { describe, expect, it } from "vitest";
import { OpzConflictError, OpzRefusedError } from "../src/errors.ts";
import { DEMO_TAPE_PLUG, DEMO_USER_SAMPLES, userSamplePlugId } from "../src/fake/demo.ts";
import { getTrackPlug, projectPath, setTrackPlug, usedPatterns } from "../src/formats/project.ts";
import { getCell } from "../src/formats/settings.ts";
import { planInstall, planTapeFx, planTapeRevert, projectTapeState, runInstall, runTapeFx } from "../src/install.ts";
import { readSnapshot } from "../src/restore.ts";
import { TRACK_TAPE } from "../src/tracks.ts";
import { bundle, rejection, rig } from "./helpers.ts";

const lead = () => bundle("zoo_lead");
const kick = () => bundle("zoo_kick", { kind: "drum", memoryslot: 56 }, { id: 62003, trackmask: 0x001 });
const echo = () => bundle("zoo_echo", { kind: "fx", memoryslot: 87 }, { id: 62002, trackmask: 0x300, flags: 1 });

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
      "4:10 ministringshort -> fm003b",
      "5:3 fm003b -> zoo_lead plug",
      "6:3 fm003b -> zoo_lead plug",
      "7:10 ministringshort -> empty",
      "8:8  -> zoo_echo plug",
    ]);
    const syncs = r.fake.syncCount;
    const result = await runInstall(r.opz, plan);
    expect(result).toEqual({
      installed: ["zoo_lead", "zoo_echo"],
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

  it("keeps engines on their tracks, user samples locked, and master and tape slot 1 alone", async () => {
    const r = rig();
    const snapshot = await readSnapshot(r.opz);
    const plan = planInstall(snapshot, [
      { track: 0, slot: 2, target: { kind: "engine", bundle: lead() } },
      { track: 8, slot: 9, target: { kind: "engine", bundle: lead() } },
      { track: 5, slot: 1, target: { kind: "engine", bundle: kick() } },
      { track: 1, slot: 1, target: { kind: "engine", bundle: kick() } },
      { track: 4, slot: 1, target: { kind: "engine", bundle: echo() } },
      { track: 3, slot: DEMO_USER_SAMPLES[0].slot, target: { kind: "empty" } },
      { track: 11, slot: 2, target: { kind: "engine", bundle: echo() } },
      { track: 10, slot: 1, target: { kind: "empty" } },
      { track: 9, slot: 9, target: { kind: "plug", plugId: 1 } },
      { track: 9, slot: 10, target: { kind: "plug", plugId: 99999 } },
      { track: 2, slot: 1, target: { kind: "plug", plugId: userSamplePlugId(DEMO_USER_SAMPLES[1].name) } },
      { track: 5, slot: 2, target: { kind: "plug", plugId: userSamplePlugId(DEMO_USER_SAMPLES[2].name) } },
    ]);
    const text = plan.problems.join("\n");
    expect(text).toMatch(/kick slot 2: zoo_lead plug is a synth/);
    expect(text).toMatch(/fx 1 slot 9: zoo_lead plug is a synth/);
    expect(text).toMatch(/lead slot 1: zoo_kick plug is a drum sound/);
    expect(text).toMatch(/snare slot 1: zoo_kick plug is not made for the snare track/);
    expect(text).toMatch(/bass slot 1: zoo_echo plug is an effect: it goes on fx 1 or fx 2/);
    expect(text).toMatch(/sample slot 4 holds your sample "my-sample-1": your samples stay where they are/);
    expect(text).toMatch(/master slot 2: op-zoo does not change the master track/);
    expect(text).toMatch(/tape slot 1: tape slot 1 keeps teenage engineering's tape/);
    expect(text).toMatch(/fx 2 slot 9: analoga is not an effect/);
    expect(text).toMatch(/sound 99999 is not on your OP-Z/);
    expect(text).toMatch(/lead slot 2: your sample "my-sample-3" belongs on a drum track/);
    expect(text).not.toMatch(/perc slot 1/); // a copy of a drum sample on another drum track is fine
    await expect(runInstall(r.opz, plan)).rejects.toThrow(OpzRefusedError);
  });

  it("allows effects on tape slots 2–10 and refuses engines that clash with the device", async () => {
    const r = rig();
    const snapshot = await readSnapshot(r.opz);
    const ok = planInstall(snapshot, [{ track: TRACK_TAPE, slot: 2, target: { kind: "engine", bundle: echo() } }]);
    expect(ok.problems).toEqual([]);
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

  it("refuses to write if the slots changed on the device since the snapshot", async () => {
    const r = rig();
    const snapshot = await readSnapshot(r.opz);
    const plan = planInstall(snapshot, [{ track: 4, slot: 10, target: { kind: "plug", plugId: 3 } }]);
    const other = planInstall(snapshot, [{ track: 4, slot: 9, target: { kind: "plug", plugId: 3 } }]);
    await runInstall(r.opz, other);
    await expect(runInstall(r.opz, plan)).rejects.toThrow(OpzConflictError);
  });
});

describe("tape FX", () => {
  it("puts an effect on the tape track of the used patterns only, and reverts", async () => {
    const r = rig();
    let snapshot = await readSnapshot(r.opz);
    expect(projectTapeState(snapshot.projects.get(2)!, snapshot.settings.slotMap, snapshot.settings.plugsFile)).toEqual(
      {
        defaultPlugId: DEMO_TAPE_PLUG,
        replaced: false,
        plugIds: [],
        names: [],
        patterns: [],
      },
    );
    const plan = planTapeFx(snapshot, { project: 2, fx: echo() });
    expect(plan.problems).toEqual([]);
    expect(plan.engines.map((b) => b.manifest.name)).toEqual(["zoo_echo"]);
    expect(plan.slotChanges.map((c) => [c.track, c.slot, c.after.plugId])).toEqual([[TRACK_TAPE, 2, 62002]]);
    expect(plan.patterns).toEqual([1, 2, 3]);
    const result = await runTapeFx(r.opz, plan);
    expect(result).toEqual({ restartNeeded: false, slotsWritten: true, projectWritten: true });
    const project = r.fake.project(2);
    expect([1, 2, 3, 4].map((p) => getTrackPlug(project, p, TRACK_TAPE))).toEqual([62002, 62002, 62002, 0]);
    expect(getCell(r.fake.slotMap(), TRACK_TAPE, 2)).toBe(62002);

    snapshot = await readSnapshot(r.opz);
    const state = projectTapeState(project, snapshot.settings.slotMap, snapshot.settings.plugsFile, (id) =>
      id === 62002 ? echo().manifest : undefined,
    );
    expect(state).toMatchObject({ replaced: true, plugIds: [62002], names: ["zoo_echo plug"], patterns: [1, 2, 3] });

    // the same effect on another project reuses its tape slot
    const second = planTapeFx(
      snapshot,
      { project: 4, fx: 62002 },
      { catalog: (id) => (id === 62002 ? echo().manifest : undefined) },
    );
    expect(second.problems).toEqual([]);
    expect(second.engines).toEqual([]);
    expect(second.slotChanges).toEqual([]);
    expect(second.patterns).toEqual(usedPatterns(snapshot.projects.get(4)!));
    await runTapeFx(r.opz, second);

    snapshot = await readSnapshot(r.opz);
    const revert = planTapeRevert(snapshot, { project: 2 });
    expect(revert.problems).toEqual([]);
    expect(revert.patterns).toEqual([1, 2, 3]);
    await runTapeFx(r.opz, revert);
    expect([1, 2, 3].map((p) => getTrackPlug(r.fake.project(2), p, TRACK_TAPE))).toEqual([
      DEMO_TAPE_PLUG,
      DEMO_TAPE_PLUG,
      DEMO_TAPE_PLUG,
    ]);
    expect(getCell(r.fake.slotMap(), TRACK_TAPE, 2)).toBe(62002); // the effect stays available for project 4
  });

  it("refuses the open project, projects without used patterns, and non-effects", async () => {
    const r = rig();
    const snapshot = await readSnapshot(r.opz);
    expect(planTapeFx(snapshot, { project: 1, fx: echo() }).problems.join()).toMatch(/Project 1 is open on your OP-Z/);
    expect(planTapeFx(snapshot, { project: 8, fx: echo() }).problems.join()).toMatch(/no pattern with notes yet/);
    expect(planTapeFx(snapshot, { project: 2, fx: lead() }).problems.join()).toMatch(/not an effect.*tape track/);
    expect(planTapeFx(snapshot, { project: 2, fx: 1 }).problems.join()).toMatch(/analoga can't go on the tape track/);
    expect(planTapeFx(snapshot, { project: 2, fx: DEMO_TAPE_PLUG }).problems.join()).toMatch(/use the revert/);
    expect(planTapeFx(snapshot, { project: 2, fx: echo(), slot: 1 }).problems.join()).toMatch(/tape slot 1|2 to 10/);
    expect(planTapeFx({ ...snapshot, active: null }, { project: 2, fx: echo() }).problems.join()).toMatch(
      /did not say/,
    );
    expect(planTapeRevert(snapshot, { project: 1 }).problems.join()).toMatch(/is open/);
    await expect(runTapeFx(r.opz, planTapeFx(snapshot, { project: 1, fx: echo() }))).rejects.toThrow(OpzRefusedError);
  });

  it("re-checks the open project when it runs", async () => {
    const r = rig();
    const plan = planTapeFx(await readSnapshot(r.opz), { project: 2, fx: echo() });
    r.fake.active = { project: 2, pattern: 1 };
    const e = await rejection(runTapeFx(r.opz, plan));
    expect(e).toBeInstanceOf(OpzConflictError);
    expect(e.message).toMatch(/Project 2 is open on your OP-Z now/);
    expect(r.fake.syncCount).toBe(0);
  });

  it("says what stays on the OP-Z when a later step fails", async () => {
    const r = rig();
    const plan = planTapeFx(await readSnapshot(r.opz), { project: 2, fx: echo() });
    r.fake.inject({ kind: "refuse-write", path: projectPath(2) });
    const e = await rejection(runTapeFx(r.opz, plan));
    expect((e as OpzConflictError).deviceChange).toBe("partial");
    expect(e.message).toMatch(
      /did not take project 2 as written.*Already done and kept on your OP-Z: installed zoo_echo; the effect is in its tape slot\./,
    );
    expect(getCell(r.fake.slotMap(), TRACK_TAPE, 2)).toBe(62002);
  });

  it("refuses when the project changed on the device since it was read", async () => {
    const r = rig();
    const snapshot = await readSnapshot(r.opz);
    const plan = planTapeFx(snapshot, { project: 3, fx: echo() });
    r.fake.files.set(projectPath(3), setTrackPlug(r.fake.project(3), 4, 7, [1]));
    const e = await rejection(runTapeFx(r.opz, plan));
    expect(e).toBeInstanceOf(OpzConflictError);
    expect(r.fake.plugs().plugs.some((p) => p.id === 62002)).toBe(false);
  });
});
