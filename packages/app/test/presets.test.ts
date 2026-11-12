import {
  type Backup,
  bytesEqual,
  DISK_PREFIX,
  demoState,
  FakeDisk,
  FakeOpz,
  Opz,
  parseUserPresets,
  quickBackup,
  USER_PRESETS,
  VirtualClock,
} from "@op-zoo/core";
import { describe, expect, it, vi } from "vitest";
import { pickDisk } from "../src/flows/disk.ts";
import {
  cancelKeepPresets,
  keepLines,
  keepPresetsEntries,
  prepareKeepPresets,
  runKeepPresets,
} from "../src/flows/presets.ts";
import { executeInstall, prepareInstall } from "../src/flows/sounds.ts";
import type { BackupRecord } from "../src/services/backup-db.ts";
import { bundleFromCatalog } from "../src/services/catalog.ts";
import { DEMO_CATALOG } from "../src/services/demo.ts";
import { AppController } from "../src/state/app.ts";

const drift = DEMO_CATALOG[0];
const DRIFT_ID = drift.manifest.plug.id;

/** An app on the demo OP-Z with the safety backup off (the backup library needs IndexedDB). */
async function demoApp(): Promise<AppController> {
  const app = new AppController();
  app.store.set({ safetyBackup: false });
  await app.connectDemo();
  return app;
}

describe("keep presets after a restart", () => {
  it("offers a new engine's presets, bakes them on the demo's disk, and the demo loads them at every start", async () => {
    const app = await demoApp();
    const edit = { track: 4, slot: 3, target: { kind: "engine" as const, entry: drift } };
    const prepared = await prepareInstall(app, [edit]);
    const outcome = await executeInstall(app, prepared);
    expect(outcome).toMatchObject({ ok: true, added: ["demo_drift"] });
    const entries = keepPresetsEntries(prepared.plan, outcome.added);
    expect(entries.map((e) => [e.plugId, e.name, e.presets.length])).toEqual([[DRIFT_ID, "drift", 4]]);

    const disk = await pickDisk(app, "readwrite");
    expect(app.demo?.inContentMode).toBe(true);
    const keep = await prepareKeepPresets(app, disk!, entries, null);
    expect(keep?.backupId).toBeNull();
    expect(keepLines(keep!.plan)).toEqual([{ text: "drift: 4 presets kept after a restart.", skipped: false }]);
    expect(await runKeepPresets(app, keep!)).toBe(true);
    expect(app.state.job).toMatchObject({ status: "done", phase: /demo OP-Z took them/ });

    const fake = app.demo!.fake;
    expect(app.demo?.inContentMode).toBe(false);
    expect(fake.mode).toBe("normal");
    expect(parseUserPresets(fake.files.get(USER_PRESETS)!)).toEqual({ plugIds: [DRIFT_ID], userPresets: 4 });
    expect(fake.presets.get(DRIFT_ID)?.map((p) => [p.slot, p.index, p.name])).toEqual([
      [0, 0, "drift"],
      [1, 0, "drift"],
      [2, 0, "drift"],
      [3, 0, "drift"],
    ]);
    fake.restart();
    expect(fake.presets.get(DRIFT_ID)).toHaveLength(4);

    // the same engine again is not new: nothing to offer
    const again = await prepareInstall(app, [{ ...edit, slot: 4 }]);
    const second = await executeInstall(app, again);
    expect(second.added).toEqual([]);
    expect(keepPresetsEntries(again.plan, second.added)).toEqual([]);
  });

  it("with the safety backup on, saves a full backup with the store as it was, and puts it back on a bad read-back", async () => {
    const fake = new FakeOpz(demoState(), { clock: new VirtualClock() });
    const opz = new Opz(fake.transport());
    const bundle = bundleFromCatalog(drift);
    const installed = await opz.install([bundle], { allowCaution: true });
    const usbPart = await quickBackup(opz, { app: "test", label: "before keeping presets" });
    const disk = new FakeDisk(fake);
    const original = disk.files.get(USER_PRESETS)!.slice();

    const app = new AppController();
    const stored: Backup[] = [];
    vi.spyOn(app, "storeBackup").mockImplementation(async (b) => {
      stored.push(b);
      return { id: "full-1" } as BackupRecord;
    });
    const keep = await prepareKeepPresets(
      app,
      disk,
      keepPresetsEntries({ engines: [bundle] }, installed.added),
      usbPart,
    );
    expect(keep?.backupId).toBe("full-1");
    expect(stored[0].manifest.kind).toBe("full");
    expect(bytesEqual(stored[0].files.get(`${DISK_PREFIX}${USER_PRESETS}`)!, original)).toBe(true);

    disk.inject({ kind: "corrupt-write", path: USER_PRESETS });
    expect(await runKeepPresets(app, keep!)).toBe(false);
    expect(app.state.job?.error).toMatch(/previous one was put back/);
    expect(bytesEqual(disk.files.get(USER_PRESETS)!, original)).toBe(true);
    expect(disk.ejected).toBe(false);
  });

  it("cancelling ejects the demo's disk without writing", async () => {
    const app = await demoApp();
    const before = app.demo!.fake.files.get(USER_PRESETS)!.slice();
    await pickDisk(app, "readwrite");
    expect(app.demo?.inContentMode).toBe(true);
    cancelKeepPresets(app);
    expect(app.demo?.inContentMode).toBe(false);
    expect(bytesEqual(app.demo!.fake.files.get(USER_PRESETS)!, before)).toBe(true);
  });

  it("updates the demo's older tick where it is: no slot change, a restart, no presets to offer", async () => {
    const app = await demoApp();
    const tick = DEMO_CATALOG[1];
    const prepared = await prepareInstall(app, [], undefined, [tick]);
    expect(prepared.plan.problems).toEqual([]);
    expect(prepared.plan.changes).toEqual([]);
    expect(prepared.plan.updates).toEqual([{ name: "demo_tick", plugId: tick.manifest.plug.id, from: 1, to: 2 }]);
    const outcome = await executeInstall(app, prepared);
    expect(outcome).toEqual({ ok: true, restart: true, added: [] });
    expect(keepPresetsEntries(prepared.plan, outcome.added)).toEqual([]);
    expect(app.demo!.fake.plugs().plugs.find((p) => p.id === tick.manifest.plug.id)?.version).toBe(2);
  });
});
