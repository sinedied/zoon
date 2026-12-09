import catalog from "virtual:zoon-catalog";
import {
  demoState,
  FakeOpz,
  Opz,
  type Progress,
  planRestore,
  quickBackup,
  runRestore,
  setCell,
  VirtualClock,
} from "@zoon/core";
import { describe, expect, it } from "vitest";
import { restoreStages } from "../src/flows/restore.ts";
import { applySounds } from "../src/flows/sounds.ts";
import { AppController } from "../src/state/app.ts";
import { phaseLine as phase, projectsStage, settingsStage, Tracker, WEIGHT } from "../src/state/progress.ts";

/** A released synth from the app's catalog. */
const synth = catalog.find((e) => e.manifest.kind === "synth")!;

/** Feeds every event to the tracker and keeps each value it shows. */
function follow(tracker: Tracker) {
  const values: number[] = [];
  const onProgress = (p: Progress) => {
    tracker.feed(p);
    values.push(tracker.value);
  };
  return { values, onProgress };
}

const nonDecreasing = (values: number[]) => values.every((v, i) => i === 0 || v >= values[i - 1]);

describe("progress", () => {
  it("puts a repeated read on the next stage instead of going back", () => {
    const t = new Tracker([settingsStage(), settingsStage("verify"), settingsStage()]);
    const read = (phase: string, file: string, done: number) => ({ phase, file, done, total: done ? 10 : 0 });
    t.feed(read("read-settings", "settings/plugs.json", 10));
    t.feed(read("read-settings", "settings/slotConfiguration.json", 10));
    expect(t.value).toBeCloseTo(1 / 3);
    t.feed(read("verify", "settings/plugs.json", 10));
    expect(t.value).toBeCloseTo(0.5);
    t.feed(read("rollback", "settings/slotConfiguration.json", 5));
    expect(t.value).toBeCloseTo(0.5);
    t.feed(read("verify", "settings/slotConfiguration.json", 10));
    t.feed(read("read-settings", "settings/plugs.json", 0));
    expect(t.value).toBeCloseTo(2 / 3);
    t.feed(read("read-settings", "settings/slotConfiguration.json", 10));
    expect(t.value).toBe(1);
  });

  it("fills once while a backup reads the ten projects", async () => {
    const opz = new Opz(new FakeOpz(demoState(), { clock: new VirtualClock() }).transport());
    const { values, onProgress } = follow(new Tracker([settingsStage(), projectsStage(10, "read")]));
    await quickBackup(opz, { app: "test", onProgress });
    expect(nonDecreasing(values)).toBe(true);
    expect(values.at(-1)).toBe(1);
    expect(new Set(values).size).toBeGreaterThan(12);
  });

  it("fills once through a restore of the slots and two projects", async () => {
    const fake = new FakeOpz(demoState(), { clock: new VirtualClock() });
    const opz = new Opz(fake.transport());
    const backup = await quickBackup(opz, { app: "test" });
    const before = await opz.readSettings();
    await opz.writeSlotMap(setCell(before.slotMap, 4, 3, null), before.slotConfiguration);
    const project = fake.project(2).slice();
    project[200] ^= 1;
    await opz.writeProject(2, project, { allowOlderVersion: true });

    const settings = await opz.readSettings();
    const plan = planRestore({ settings, projects: new Map(), active: null }, backup, {
      slots: true,
      projects: [2, 5],
      engines: true,
    });
    const tracker = new Tracker(restoreStages(plan));
    const { values, onProgress } = follow(tracker);
    const result = await runRestore(opz, plan, { onProgress });
    // project 5 is identical, so the OP-Z skips it: it still counts, and the bar reaches the final read's stage
    const total = restoreStages(plan).reduce((n, s) => n + s.weight, 0);
    expect(tracker.value).toBeCloseTo(1 - WEIGHT.settings / total);
    await opz.readSettings(onProgress);
    expect(result.ok).toBe(true);
    expect(nonDecreasing(values)).toBe(true);
    expect(values.at(-1)).toBe(1);
  });

  it("names what the device does in plain words", () => {
    expect(phase({ phase: "read-project", file: "projects/project07.opz", done: 0, total: 1 })).toBe(
      "reading project 7",
    );
    expect(phase({ phase: "install", file: "engines/supasaw.engine", done: 0, total: 1 })).toBe("sending supasaw");
    expect(phase({ phase: "verify", file: "settings/slotConfiguration.json", done: 0, total: 0 })).toBe(
      "checking the slot map",
    );
  });
});

describe("changing slots in one tap", () => {
  it("reads, installs, writes the slot and checks, with a bar that only moves forward", async () => {
    const app = new AppController();
    await app.connectDemo();
    const values: number[] = [];
    const stop = app.store.subscribe((s) => s.job && values.push(s.job.progress));
    const ok = await applySounds(app, [{ track: 4, slot: 3, target: { kind: "engine", entry: synth } }]);
    stop();
    expect(ok).toBe(true);
    expect(app.state.job).toMatchObject({ status: "done", progress: 1, phase: "slots changed and checked" });
    expect(nonDecreasing(values)).toBe(true);
    expect(values.filter((v) => v > 0 && v < 1).length).toBeGreaterThan(3);
    expect(app.state.device?.settings.slotMap.tracks[4].packs[2].id).toBe(synth.manifest.plug.id);
  }, 15_000); // the demo OP-Z runs in real time: two pushes, each done 1.5 s after its last part (session.ts SETTLE)

  it("writes nothing when the plan finds a problem, and says why", async () => {
    const app = new AppController();
    await app.connectDemo();
    const ok = await applySounds(app, [
      { track: 3, slot: 4, target: { kind: "empty" } },
      { track: 3, slot: 4, target: { kind: "empty" } },
    ]);
    expect(ok).toBe(false);
    expect(app.state.job).toMatchObject({ status: "error", error: expect.stringMatching(/Nothing was changed/) });
  });
});
