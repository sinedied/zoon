import { describe, expect, it, vi } from "vitest";
import { backupFromZip, backupToZip } from "../src/backup/zip.ts";
import { OpzRefusedError } from "../src/errors.ts";
import { getCell, setCell } from "../src/formats/settings.ts";
import { neededTePacks, planRestore, quickBackup, runRestore } from "../src/index.ts";
import { matchTeDownload, TE_DOWNLOADS, type TeDownload, teDownload } from "../src/tedownloads.ts";
import { rejection, rig } from "./helpers.ts";

// TE's files can't be in the repo: a file of the right size stands for one, its hash given here
const fakeHashes = vi.hoisted(() => new Map<Uint8Array, string>());
vi.mock("../src/hash.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/hash.ts")>();
  return { ...real, sha256Hex: async (data: Uint8Array) => fakeHashes.get(data) ?? real.sha256Hex(data) };
});

const snares = teDownload(151)!;

/** A stand-in for the owner's download of TE's file. */
function download(d: TeDownload): Uint8Array {
  const data = new Uint8Array(d.size).map((_, i) => (i * 31 + d.plugId) & 0xff);
  fakeHashes.set(data, d.sha256);
  return data;
}

/** The first empty slot of `track`. */
function freeSlot(map: Parameters<typeof getCell>[0], track: number): number {
  for (let s = 1; s <= 10; s++) if (getCell(map, track, s) === null) return s;
  throw new Error(`no free slot on track ${track}`);
}

describe("TE's downloadable packs", () => {
  it("recognises a pack only by its exact bytes", async () => {
    expect(await matchTeDownload(download(snares))).toBe(snares);
    expect(await matchTeDownload(new Uint8Array(snares.size))).toBeNull();
    expect(await matchTeDownload(new Uint8Array(10))).toBeNull();
    expect(TE_DOWNLOADS.map((d) => d.plugId)).toEqual([150, 151, 152, 153]);
  });

  it("adds a pack and its plug as TE's app does, and skips it once there", async () => {
    const { fake, opz } = rig();
    const data = download(snares);
    expect(await opz.installTePacks([{ download: snares, data }])).toEqual({ installed: ["rdmt snares"], skipped: [] });
    expect(fake.files.get("samplepacks/redmountSnares.aif")).toEqual(data);
    const plug = (await opz.readSettings()).plugsFile.plugs.find((p) => p.id === 151);
    expect(plug).toEqual({
      id: 151,
      engine: "engines/sampleplayergain.engine",
      samples: "samplepacks/redmountSnares.aif",
      flags: 0,
      version: 20,
    });
    const syncs = fake.syncCount;
    expect(await opz.installTePacks([{ download: snares, data }])).toEqual({ installed: [], skipped: ["rdmt snares"] });
    expect(fake.syncCount).toBe(syncs);
  });

  it("refuses a file that is not TE's", async () => {
    const { fake, opz } = rig();
    const e = await rejection(opz.installTePacks([{ download: snares, data: new Uint8Array(snares.size) }]));
    expect(e).toBeInstanceOf(OpzRefusedError);
    expect(e.message).toMatch(/the file given for rdmt snares is not TE's/);
    expect(fake.syncCount).toBe(0);
  });

  it("puts a missing pack back in a restore, before the slot that uses it", async () => {
    const before = rig();
    await before.opz.installTePacks([{ download: snares, data: download(snares) }]);
    const s = await before.opz.readSettings();
    const slot = freeSlot(s.slotMap, 1);
    await before.opz.writeSlotMap(setCell(s.slotMap, 1, slot, 151), s.slotConfiguration);
    const backup = await backupFromZip(backupToZip(await quickBackup(before.opz, { app: "test", projects: false })));

    const { fake, opz } = rig();
    const settings = await opz.readSettings();
    expect(neededTePacks(settings.plugsFile, backup).map((d) => d.name)).toEqual(["rdmt snares"]);
    expect(neededTePacks(settings.plugsFile, backup, { slots: false, projects: [] })).toEqual([]);
    const without = planRestore({ settings, projects: new Map(), active: null }, backup, { projects: [] });
    expect(without.warnings.join()).toMatch(/rdmt snares is not on the OP-Z, so this slot stays as it is/);

    const parts = { projects: [], tePacks: [{ download: snares, data: download(snares) }] };
    const plan = planRestore({ settings, projects: new Map(), active: null }, backup, parts);
    expect(plan.blocked).toEqual([]);
    expect(plan.tePacks.map((p) => p.download.plugId)).toEqual([151]);
    const result = await runRestore(opz, plan);
    expect(result).toMatchObject({ ok: true, applied: { tePacks: ["rdmt snares"], slots: true } });
    expect(fake.files.has("samplepacks/redmountSnares.aif")).toBe(true);
    expect(getCell((await opz.readSettings()).slotMap, 1, slot)).toBe(151);
  });
});
