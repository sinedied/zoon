import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { planDiskBake, runDiskBake, USER_PRESETS_APPLEDOUBLE } from "../src/bake.ts";
import { bytesEqual, fromHex, readU32le, utf8, writeU32le } from "../src/bytes.ts";
import { readDiskFile, removeDiskFile, writeDiskFile } from "../src/disk.ts";
import type { Preset } from "../src/engine/index.ts";
import { OpzConflictError, OpzRefusedError, OpzVerifyError } from "../src/errors.ts";
import { FakeDisk } from "../src/fake/disk.ts";
import {
  bakeUserPresets,
  emptyUserPresets,
  parseUserPresets,
  storedUserPresets,
  USER_PRESETS,
  USER_PRESETS_RECORD,
  USER_PRESETS_RECORDS,
} from "../src/formats/userpresets.ts";
import { bundle, rejection, rig } from "./helpers.ts";

const RECORD = (n: number) => 2 + n * USER_PRESETS_RECORD;
const values = (v: number) => Array.from({ length: 18 }, (_, i) => (v + i) & 0xff);
const presets: Preset[] = [
  { slot: 0, index: 0, name: "init", values: values(10) },
  { slot: 1, index: 13, name: "a name longer than eleven", default_octave: 2, values: values(100) },
  { slot: 3, index: 4, name: "low", default_octave: -4, values: values(200) },
];

/** A store with a TE plug's hand-stored preset (record 0) and an op-zoo plug listed without presets (record 1). */
function storeWithRecords(): Uint8Array {
  const data = emptyUserPresets();
  data.set(utf8("factory"), RECORD(0));
  data.fill(1, RECORD(0) + 12, RECORD(0) + 30);
  data[RECORD(0) + 1736] = 1;
  data[RECORD(0) + 1744] = 1;
  writeU32le(data, RECORD(0) + 1752, 10);
  writeU32le(data, RECORD(1) + 1752, 62005);
  data.fill(0xaa, RECORD(2) + 100, RECORD(2) + 140); // leftovers in a free record
  return data;
}

function outside(a: Uint8Array, b: Uint8Array, record: number): boolean {
  const at = RECORD(record);
  return bytesEqual(a.subarray(0, at), b.subarray(0, at)) && bytesEqual(a.subarray(at + 1756), b.subarray(at + 1756));
}

describe("bakeUserPresets", () => {
  it("starts from an empty store when there is none, and the OS would load every preset", () => {
    const bake = bakeUserPresets(null, [{ plugId: 62001, name: "zoo", presets }]);
    expect(bake.changed).toBe(true);
    expect(bake.plugs).toEqual([{ plugId: 62001, name: "zoo", baked: 3, skipped: null }]);
    expect(bake.data.length).toBe(351202);
    expect(parseUserPresets(bake.data)).toEqual({ plugIds: [62001], userPresets: 3 });
    expect(storedUserPresets(bake.data).get(62001)).toEqual([
      { slot: 0, index: 0, name: "init", defaultOctave: -1, values: values(10) },
      { slot: 1, index: 13, name: "a name long", defaultOctave: 2, values: values(100) },
      { slot: 3, index: 4, name: "low", defaultOctave: -4, values: values(200) },
    ]);
    const at = RECORD(0);
    expect([bake.data[at + 1736], bake.data[at + 1738 + 1], bake.data[at + 1742]]).toEqual([1, 0x20, 0x10]);
    expect([bake.data[at + 1744], bake.data[at + 1746 + 1], bake.data[at + 1750]]).toEqual([1, 0x20, 0x10]);
    expect(bake.data[at + 3 * 434 + 4 * 31 + 30]).toBe(0xfc);
  });

  it("takes the first free record, zeroed, and leaves every other byte as it was", () => {
    const before = storeWithRecords();
    const bake = bakeUserPresets(before, [{ plugId: 62001, presets }]);
    expect(bake.plugs[0]).toMatchObject({ name: "plug 62001", baked: 3, skipped: null });
    expect(outside(bake.data, before, 2)).toBe(true);
    expect(readU32le(bake.data, RECORD(2) + 1752)).toBe(62001);
    expect(bake.data.subarray(RECORD(2) + 100, RECORD(2) + 140).every((b) => b === 0)).toBe(true);
    expect(parseUserPresets(bake.data)).toEqual({ plugIds: [10, 62005, 62001], userPresets: 4 });
    expect(bytesEqual(before, storeWithRecords())).toBe(true);
  });

  it("skips a plug the store already has, byte for byte, and one without presets", () => {
    const before = storeWithRecords();
    writeU32le(before, RECORD(5) + 1752, 62002);
    before[RECORD(5) + 1744] = 0b10; // the user stored a preset on white key 2
    const bake = bakeUserPresets(before, [
      { plugId: 62005, name: "listed", presets },
      { plugId: 62002, name: "stored", presets },
      { plugId: 62003, name: "empty", presets: [] },
    ]);
    expect(bake.changed).toBe(false);
    expect(bytesEqual(bake.data, before)).toBe(true);
    expect(bake.plugs.map((p) => [p.name, p.baked, p.skipped])).toEqual([
      ["listed", 0, "the OP-Z's preset store already lists it, it stays as it is"],
      ["stored", 0, "presets you stored for it on the OP-Z stay as they are"],
      ["empty", 0, "it has no presets"],
    ]);
  });

  it("skips once no record is free", () => {
    const full = emptyUserPresets();
    for (let n = 0; n < USER_PRESETS_RECORDS; n++) writeU32le(full, RECORD(n) + 1752, 1000 + n);
    const bake = bakeUserPresets(full, [{ plugId: 62001, presets }]);
    expect(bake.changed).toBe(false);
    expect(bake.plugs[0].skipped).toMatch(/preset store is full \(200 sounds\)/);
  });

  it("refuses a store the OP-Z could not have written", () => {
    const entries = [{ plugId: 62001, presets }];
    const v2 = emptyUserPresets();
    v2[0] = 2;
    const twice = storeWithRecords();
    writeU32le(twice, RECORD(7) + 1752, 10);
    const bits = storeWithRecords();
    bits[RECORD(1) + 1745] = 0x40;
    for (const [data, why] of [
      [emptyUserPresets().subarray(1), /must be 351202 bytes/],
      [new Uint8Array(351203), /must be 351202 bytes/],
      [v2, /version is 2/],
      [twice, /plug 10 has two records/],
      [bits, /mask bits past index 13/],
    ] as const) {
      expect(() => bakeUserPresets(data, entries)).toThrow(OpzRefusedError);
      expect(() => bakeUserPresets(data, entries)).toThrow(why);
    }
  });

  it("refuses plugs that are not op-zoo's, a plug listed twice, and broken presets", () => {
    expect(() => bakeUserPresets(null, [{ plugId: 10, presets }])).toThrow(/not an op-zoo plug/);
    expect(() => bakeUserPresets(null, [{ plugId: 61016, presets }])).toThrow(OpzRefusedError);
    expect(() =>
      bakeUserPresets(null, [
        { plugId: 62001, presets },
        { plugId: 62001, presets },
      ]),
    ).toThrow(/listed twice/);
    const bad = [{ ...presets[0], values: [1, 2, 3] }];
    expect(() => bakeUserPresets(null, [{ plugId: 62001, presets: bad }])).toThrow(/needs 18 values.*Nothing was/);
    const octave = [{ ...presets[0], default_octave: 9 }];
    expect(() => bakeUserPresets(null, [{ plugId: 62001, presets: octave }])).toThrow(/default octave/);
  });

  it("writes a new record as op-free's proven bake does", () => {
    type Sparse = { size: number; runs: [number, string][] };
    type Engine = { manifest: { plug: { id: number } }; presets: Preset[] };
    const v = JSON.parse(readFileSync(new URL("./vectors/userpresets.json", import.meta.url), "utf8")) as {
      cases: { name: string; before: Sparse; after: Sparse }[];
      engines: Record<string, Engine>;
    };
    const expand = (s: Sparse) => {
      const out = new Uint8Array(s.size);
      for (const [at, hex] of s.runs) out.set(fromHex(hex), at);
      return out;
    };
    const c = v.cases.find((x) => x.name === "bake")!;
    const before = expand(c.before);
    const after = expand(c.after);
    // vperc (61017, op-free's range) had no record: op-free gave it record 2. The same bake under an op-zoo id.
    const vperc = v.engines.vperc;
    expect(readU32le(after, RECORD(2) + 1752)).toBe(vperc.manifest.plug.id);
    const bake = bakeUserPresets(before, [{ plugId: 62001, presets: vperc.presets }]);
    const expected = before.slice();
    expected.set(after.subarray(RECORD(2), RECORD(3)), RECORD(2));
    writeU32le(expected, RECORD(2) + 1752, 62001);
    expect(bytesEqual(bake.data, expected)).toBe(true);
  });
});

describe("planDiskBake / runDiskBake", () => {
  const entry = { plugId: 62001, name: "zoo_lead", presets: bundle("zoo_lead").presets };

  it("bakes into the disk's store, reads it back, and the OP-Z loads the presets at every start", async () => {
    const r = rig();
    await r.opz.install([bundle("zoo_lead")]);
    expect(r.fake.presets.get(62001)).toHaveLength(1);
    const disk = new FakeDisk(r.fake);
    expect(r.fake.presets.get(62001)).toBeUndefined(); // content mode restarted it: patch presets are gone
    await writeDiskFile(disk, USER_PRESETS_APPLEDOUBLE, new Uint8Array(4096));
    const plan = await planDiskBake(disk, [entry]);
    expect(bytesEqual(plan.previous!, emptyUserPresets())).toBe(true);
    expect(plan.plugs).toEqual([{ plugId: 62001, name: "zoo_lead", baked: 1, skipped: null }]);
    const progress: string[] = [];
    const result = await runDiskBake(disk, plan, { onProgress: (p) => progress.push(`${p.phase} ${p.file}`) });
    expect(result).toEqual({ written: true, removed: [USER_PRESETS_APPLEDOUBLE], warnings: [] });
    expect(progress).toContain("verify config/userPresets.dat");
    expect(bytesEqual((await readDiskFile(disk, USER_PRESETS))!, plan.data)).toBe(true);
    expect(disk.eject().config).toEqual([USER_PRESETS]);
    expect(r.fake.files.has(USER_PRESETS_APPLEDOUBLE)).toBe(false);
    expect(r.fake.presets.get(62001)).toEqual([
      { slot: 0, index: 0, name: "init", defaultOctave: -1, values: entry.presets[0].values },
    ]);
    r.fake.restart();
    expect(r.fake.presets.get(62001)).toHaveLength(1);
  });

  it("starts from an empty store when the disk has none, and writes nothing when nothing changes", async () => {
    const r = rig();
    const disk = new FakeDisk(r.fake);
    await removeDiskFile(disk, USER_PRESETS);
    const plan = await planDiskBake(disk, [entry]);
    expect(plan.previous).toBeNull();
    expect((await runDiskBake(disk, plan)).written).toBe(true);
    expect(parseUserPresets((await readDiskFile(disk, USER_PRESETS))!).userPresets).toBe(1);
    const again = await planDiskBake(disk, [entry]);
    expect(again.changed).toBe(false);
    expect(again.plugs[0].skipped).toMatch(/stay as they are/);
    expect(await runDiskBake(disk, again)).toEqual({ written: false, removed: [], warnings: [] });
  });

  it("puts the previous store back when the write reads back differently", async () => {
    const disk = new FakeDisk(rig().fake);
    const before = disk.files.get(USER_PRESETS)!.slice();
    const plan = await planDiskBake(disk, [entry]);
    disk.inject({ kind: "corrupt-write", path: USER_PRESETS });
    const e = await rejection(runDiskBake(disk, plan));
    expect(e).toBeInstanceOf(OpzVerifyError);
    expect((e as OpzVerifyError).deviceChange).toBe("rolled-back");
    expect(bytesEqual(disk.files.get(USER_PRESETS)!, before)).toBe(true);

    await removeDiskFile(disk, USER_PRESETS);
    const fresh = await planDiskBake(disk, [entry]);
    disk.inject({ kind: "fail-write", path: USER_PRESETS });
    expect(((await rejection(runDiskBake(disk, fresh))) as OpzVerifyError).deviceChange).toBe("rolled-back");
    expect(disk.files.has(USER_PRESETS)).toBe(false);
  });

  it("writes nothing if the store changed since the plan, or on a folder that is not the OP-Z disk", async () => {
    const disk = new FakeDisk(rig().fake);
    const plan = await planDiskBake(disk, [entry]);
    const other = bakeUserPresets(null, [{ ...entry, plugId: 62002 }]).data;
    await writeDiskFile(disk, USER_PRESETS, other);
    await expect(runDiskBake(disk, plan)).rejects.toThrow(OpzConflictError);
    expect(bytesEqual(disk.files.get(USER_PRESETS)!, other)).toBe(true);
    const root = await disk.getDirectoryHandle("config");
    await expect(planDiskBake(root, [entry])).rejects.toThrow(/not the OP-Z disk/);
  });
});
