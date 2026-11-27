import { backupToZip, demoState, FakeOpz, Opz, quickBackup, VirtualClock } from "@zoon/core";
import { describe, expect, it, vi } from "vitest";
import { restoreBackup } from "../src/flows/restore.ts";
import { AppController } from "../src/state/app.ts";

describe("the demo OP-Z's backups", () => {
  it("live in memory, go with the demo, and never go on a real OP-Z", async () => {
    const app = new AppController();
    await app.connectDemo();
    const record = await app.backupNow(false);
    expect(record).not.toBeNull();
    expect(app.state.backups.map((b) => b.id)).toEqual([record!.id]);

    // as if a real OP-Z were connected: its restore refuses the demo's backup and writes nothing
    app.store.set({ connection: { status: "on", via: "usb", name: "OP-Z" } });
    expect(await restoreBackup(app, record!, { slots: true, projects: [] })).toBe(false);
    expect(app.state.job?.error).toMatch(/backup of the demo OP-Z.*Nothing was changed/);

    await app.disconnect();
    expect(app.state.backups).toEqual([]);
  });

  it("can't be added to a real OP-Z's backups", async () => {
    const opz = new Opz(new FakeOpz(demoState(), { clock: new VirtualClock() }).transport());
    const zip = backupToZip(await quickBackup(opz, { app: "test", projects: false }));
    const app = new AppController();
    const toast = vi.spyOn(app, "toast");
    expect(await app.importBackup(new File([zip as Uint8Array<ArrayBuffer>], "zoon-demo.zip"))).toBeNull();
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/backup of the demo OP-Z/), "error");
  });
});
