import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { utf8 } from "../../src/bytes.ts";
import { crc32 } from "../../src/crc32.ts";
import { engineCheck } from "../../src/firmware/check.ts";
import { engineClean, renameTest, TEST_CONTENT } from "../../src/firmware/clean.ts";
import { ConsoleDevice } from "../../src/firmware/device.ts";
import {
  type CleanupPlan,
  checkReads,
  editRegistry,
  judgeEngines,
  loadPlan,
  SLOT_DAT,
  serialOf,
  storePlan,
} from "../../src/firmware/engines.ts";
import { engineCheckZip, engineCleanZip } from "../../src/firmware/engines-zip.ts";
import { RefusedError } from "../../src/firmware/errors.ts";
import { FakeConsole, type FakeOptions } from "../../src/firmware/fake-console.ts";
import type { KnownOs } from "../../src/firmware/known.ts";
import { parseListing, planReads } from "../../src/firmware/listing.ts";
import {
  baseAllowedFrames,
  deleteFrame,
  frameKey,
  renameFrame,
  STAGED_UPLOADS,
  TEST_UPLOADS,
  uploadedNames,
} from "../../src/firmware/protocol.ts";
import { stageCleanup, stageTest } from "../../src/firmware/stage.ts";
import { sha256Hex } from "../../src/hash.ts";
import { rejection, rig } from "../helpers.ts";

// A made-up unit: TE's analoga (another build) and saw (unregistered), zoon's supasaw, and unofficial dub
// (registered, files), kit (registered, no file) and wave (files only, an inbox copy too).

type Doc = { engines: object[]; plugs: object[] };

/** As system/content/settings/plugs.json is written: 4-space indent, no final newline. */
const pyJson = (doc: Doc) => JSON.stringify(doc, null, 4);

/** As the OS writes user/settings/plugs.json (jsoncpp's styled writer: tabs, `"key" : value`). */
function cppJson(doc: Doc): string {
  const obj = (o: object, ind: string) =>
    `${ind}{\n${Object.entries(o)
      .map(([k, v]) => `${ind}\t${JSON.stringify(k)} : ${JSON.stringify(v)}`)
      .join(",\n")}\n${ind}}`;
  const arr = (key: string, items: object[]) =>
    `\t${JSON.stringify(key)} : \n\t[\n${items.map((i) => obj(i, "\t\t")).join(",\n")}\n\t]`;
  return `{\n${arr("engines", doc.engines)},\n${arr("plugs", doc.plugs)}\n}\n`;
}

const eng = (name: string, memoryslot: number) => ({ memoryslot, path: `engines/${name}.engine`, version: 1 });
const plug = (id: number, name: string, samples = "") => ({
  engine: name ? `engines/${name}.engine` : "",
  flags: 0,
  id,
  samples,
  version: 1,
});

const systemDoc: Doc = {
  engines: [eng("dub", 2), eng("analoga", 27), eng("kit", 1)],
  plugs: [plug(10, "analoga"), plug(15, "dub"), plug(42, "kit"), plug(146, "")],
};
const userDoc: Doc = {
  engines: [eng("analoga", 27), eng("kit", 1), eng("dub", 2), eng("supasaw", 20)],
  plugs: [plug(10, "analoga"), plug(15, "dub"), plug(42, "kit"), plug(146, ""), plug(62907, "supasaw")],
};
const without = (doc: Doc, engines: string[], plugs: number[]): Doc => ({
  engines: doc.engines.filter((e) => !engines.includes((e as { path: string }).path)),
  plugs: doc.plugs.filter((p) => !plugs.includes((p as { id: number }).id)),
});
const paths = (doc: Doc) => doc.engines.map((e) => (e as { path: string }).path);

const slots = (ids: number[]) =>
  JSON.stringify({ tracks: [{ index: 0, packs: ids.map((id, i) => ({ id, slot: i + 1 })) }] });
function slotDat(ids: number[]): Uint8Array {
  const out = new Uint8Array(642);
  out[0] = 1;
  ids.forEach((id, i) => {
    new DataView(out.buffer).setUint32(2 + i * 4, id, true);
  });
  return out;
}

const ldr = Uint8Array.from({ length: 3000 }, (_, i) => (i * 7) & 0xff);
const knownOs: KnownOs[] = [
  { version: "9.9.9-test", size: ldr.length, crc32: crc32(ldr), sha256: await sha256Hex(ldr) },
];
const bin = (n: number, fill: number) => new Uint8Array(n).fill(fill);
const text = (data: Uint8Array | undefined) => new TextDecoder().decode(data);

function unit(over: Record<string, Uint8Array | string> = {}): Record<string, Uint8Array | string> {
  return {
    "os.ldr": ldr,
    "os.crc32": String(crc32(ldr)),
    "system/content/engines/analoga.engine": bin(300, 1),
    "system/content/engines/saw.engine": bin(100, 2),
    "system/content/engines/dub.engine": bin(500, 3),
    "system/content/engines/wave.engine": bin(200, 4),
    "system/content/settings/plugs.json": pyJson(systemDoc),
    "system/content/settings/slotConfiguration.json": slots([10]),
    "user/engines/analoga.engine": bin(300, 1),
    "user/engines/saw.engine": bin(100, 2),
    "user/engines/dub.engine": bin(500, 3),
    "user/engines/wave.engine": bin(200, 4),
    "user/engines/supasaw.engine": bin(400, 5),
    "user/inbox/engines/wave.engine": bin(200, 4),
    "user/inbox/engines/supasaw.engine": bin(400, 5),
    "user/settings/plugs.json": cppJson(userDoc),
    "user/settings/slotConfiguration.json": slots([10, 62907]),
    [SLOT_DAT]: slotDat([10, 62907]),
    "user/projects/project01.opz": bin(50, 9),
    "tmp/system.log": "booted\n",
    ...over,
  };
}

const serialInfo = { 7: "serial:FAKE0001;hardware_revision:6;dsp_serial:1\n" };
const noWait = async () => {};

function fakeConsole(files: Record<string, Uint8Array | string>, options: FakeOptions = {}) {
  return new FakeConsole({ files, info: serialInfo, ...options });
}

async function judge(files = unit()) {
  const fake = fakeConsole(files);
  const listing = parseListing(fake.listing());
  const read = new Map(checkReads(listing).map((n) => [n, fake.file(n)!]));
  return judgeEngines({ listing, files: read });
}

describe("console write frames", () => {
  it("delete an unofficial engine file and rename a staged registry, nothing else", () => {
    const name = "user/engines/dub.engine";
    expect(frameKey(deleteFrame(name))).toBe(
      `c0 01 29 00 00 00 18 ${Array.from(utf8(name), (b) => b.toString(16)).join(" ")} 00`,
    );
    const staged = uploadedNames(STAGED_UPLOADS.user).file;
    const rename = renameFrame(staged, "user/settings/plugs.json");
    expect(rename.subarray(0, 7)).toEqual(Uint8Array.of(0xc0, 0x01, 0x37, 0, 0, 0, staged.length + 26));
    expect(text(rename.subarray(7))).toBe(`${staged}\0user/settings/plugs.json\0`);
    for (const refused of [
      "user/engines/analoga.engine",
      "system/content/engines/saw.engine",
      "user/settings/plugs.json",
      "system/content/settings/plugs.json",
      "os.ldr",
      "user/projects/project01.opz",
      "user/engines/sub/x.engine",
      "user/engines/../x.engine",
      "user/samplepacks/x.engine",
    ]) {
      expect(() => deleteFrame(refused), refused).toThrow(RefusedError);
    }
    expect(() => renameFrame(staged, "system/content/settings/plugs.json")).toThrow(RefusedError);
    expect(() => renameFrame("user/settings/plugs.json", staged)).toThrow(RefusedError);
    expect(() => renameFrame("user/engines/dub.engine", "user/engines/x.engine")).toThrow(RefusedError);
  });

  it("reach the console only once a run allows them, for files in the device's listing", async () => {
    const fake = fakeConsole(unit());
    const dev = new ConsoleDevice({ link: fake, clock: fake.clock, log: () => {} });
    const frame = deleteFrame("user/engines/dub.engine");
    await expect(dev.send(frame)).rejects.toThrow(RefusedError);
    const listing = parseListing(fake.listing());
    expect(() => dev.allowWritesForThisRun({ deletes: ["user/engines/gone.engine"] }, listing)).toThrow(RefusedError);
    dev.allowWritesForThisRun({ deletes: ["user/engines/dub.engine"] }, listing);
    await dev.send(frame);
    expect(baseAllowedFrames().has(frameKey(frame))).toBe(false);
  });
});

describe("editRegistry", () => {
  for (const [style, fmt] of [
    ["the factory's 4-space JSON", pyJson],
    ["the OS's jsoncpp JSON", cppJson],
  ] as const) {
    it(`cuts entries out of ${style}, keeping every other byte`, () => {
      for (const [engines, plugs] of [
        [["engines/dub.engine"], [15]],
        [["engines/supasaw.engine"], [62907]],
        [
          ["engines/analoga.engine", "engines/supasaw.engine"],
          [10, 146],
        ],
      ] as const) {
        const out = editRegistry(utf8(fmt(userDoc)), { engines: new Set(engines), plugs: new Set(plugs) });
        expect(text(out.data)).toBe(fmt(without(userDoc, [...engines], [...plugs])));
        expect(out.removedEngines).toEqual(paths(userDoc).filter((p) => (engines as readonly string[]).includes(p)));
        expect(out.removedPlugs).toEqual([...plugs]);
      }
    });
  }

  it("empties an array and refuses what isn't JSON", () => {
    const all = new Set(userDoc.plugs.map((p) => (p as { id: number }).id));
    const out = editRegistry(utf8(pyJson(userDoc)), { engines: new Set(), plugs: all });
    expect(text(out.data)).toBe(pyJson({ engines: userDoc.engines, plugs: [] }));
    expect(() => editRegistry(utf8('{"engines": [1, 2'), { engines: new Set(), plugs: new Set() })).toThrow();
    expect(() => editRegistry(Uint8Array.of(0x7b, 0xff, 0x7d), { engines: new Set(), plugs: new Set() })).toThrow();
  });
});

describe("judgeEngines", () => {
  it("finds the unofficial engines in system/content and user, and plans their cleanup", async () => {
    const r = await judge();
    const kinds = Object.fromEntries(r.engines.map((e) => [e.name, e.kind]));
    expect(kinds).toEqual({
      kit: "unofficial",
      dub: "unofficial",
      wave: "unofficial",
      supasaw: "zoon",
      analoga: "official",
      saw: "official",
    });
    const notes = Object.fromEntries(r.engines.map((e) => [e.name, e.notes]));
    expect(notes.kit).toEqual([]);
    expect(notes.wave).toEqual(["not registered"]);
    expect(notes.analoga[0]).toMatch(/^system: another build than the reference/);
    expect(notes.saw.join()).toMatch(/another build/);
    expect(r.systemClean).toBe(false);
    expect(r.refusals).toEqual([]);
    expect(r.plan.edits.map((e) => [e.registry, e.removedEngines, e.removedPlugs])).toEqual([
      ["system", ["engines/dub.engine", "engines/kit.engine"], [15, 42]],
      ["user", ["engines/kit.engine", "engines/dub.engine"], [15, 42]],
    ]);
    expect(text(r.plan.edits[1].after)).toBe(
      cppJson(without(userDoc, ["engines/kit.engine", "engines/dub.engine"], [15, 42])),
    );
    expect(r.plan.deletes.map((d) => d.name).sort()).toEqual([
      "system/content/engines/dub.engine",
      "system/content/engines/wave.engine",
      "user/engines/dub.engine",
      "user/engines/wave.engine",
      "user/inbox/engines/wave.engine",
    ]);
  });

  it("keeps TE's unreleased engines registered in their own slots, not another tool's of the same name", async () => {
    const te = (engines: object[] = [], plugs: object[] = []): Doc => ({
      engines: [eng("analoga", 27), eng("dxfm", 2), eng("lead", 3), ...engines],
      plugs: [plug(10, "analoga"), plug(15, "dxfm"), plug(16, "lead"), ...plugs],
    });
    const zoon = te([eng("supasaw", 20)], [plug(62907, "supasaw")]);
    const files = unit({
      "system/content/settings/plugs.json": pyJson(te()),
      "user/settings/plugs.json": cppJson(zoon),
      "system/content/engines/dxfm.engine": bin(500, 3),
      "user/engines/swirl.engine": bin(200, 4),
    });
    for (const n of Object.keys(files)) if (/\/(dub|wave)\.engine$/.test(n)) delete files[n];
    const r = await judge(files);
    const unreleased = r.engines.filter((e) => e.unreleased);
    expect(Object.fromEntries(unreleased.map((e) => [e.name, e.kind]))).toEqual({
      dxfm: "official",
      lead: "official",
      swirl: "official",
    });
    expect(r.engines.filter((e) => e.kind === "unofficial")).toEqual([]);
    expect([r.plan.edits, r.plan.deletes]).toEqual([[], []]);
    const other = cppJson({
      engines: [...zoon.engines, eng("swirl", 56)],
      plugs: [...zoon.plugs, plug(61001, "swirl")],
    });
    const r2 = await judge({ ...files, "user/settings/plugs.json": other });
    expect(r2.engines.find((e) => e.name === "swirl")?.kind).toBe("unofficial");
  });

  it("calls system/content clean when only user/ holds unofficial engines", async () => {
    const files = unit({
      "system/content/settings/plugs.json": pyJson(
        without(systemDoc, ["engines/dub.engine", "engines/kit.engine"], [15, 42]),
      ),
    });
    delete files["system/content/engines/dub.engine"];
    delete files["system/content/engines/wave.engine"];
    const r = await judge(files);
    expect(r.systemClean).toBe(true);
    expect(r.plan.edits.map((e) => e.registry)).toEqual(["user"]);
  });

  it("refuses a plug in a slot, in either slot map or the .dat, and warns of a sample left behind", async () => {
    const r = await judge(
      unit({
        "user/settings/slotConfiguration.json": slots([10, 15]),
        [SLOT_DAT]: slotDat([10, 0, 42]),
        "user/settings/plugs.json": cppJson({
          ...userDoc,
          plugs: [...userDoc.plugs, plug(16, "dub", "samplepacks/x.aif")],
        }),
      }),
    );
    expect(r.refusals).toEqual([
      "Plug 15 sits in kick slot 2 of the current slot map.",
      "Plug 42 sits in kick slot 3 of the current slot map (.dat).",
    ]);
    expect(r.warnings).toEqual(["Plug 16's sample (samplepacks/x.aif) stays on the OP-Z: only the plug goes."]);
  });

  it("keeps a plan through storePlan and loadPlan, and refuses a tampered one", async () => {
    const { plan } = await judge();
    const stored = storePlan(plan, { createdAt: new Date(0), serial: "FAKE0001" });
    const back = await loadPlan(JSON.stringify(stored));
    expect(back.serial).toBe("FAKE0001");
    expect(back.plan.edits.map((e) => e.after)).toEqual(plan.edits.map((e) => e.after));
    expect(back.plan.deletes).toEqual(plan.deletes);
    const bad = { ...stored, deletes: [{ name: "user/settings/plugs.json", size: 1, sha256: "" }] };
    await expect(loadPlan(JSON.stringify(bad))).rejects.toThrow(/not an engine file/);
    const forged = { ...stored, edits: [{ ...stored.edits[0], after: btoa("{}") }] };
    await expect(loadPlan(JSON.stringify(forged))).rejects.toThrow(/hash/);
  });

  it("reads the serial of a 0x07 reply", () => {
    expect(serialOf(utf8("serial:X3CLATAG;hardware_revision:6;dsp_serial:830000215203928731"))).toBe("X3CLATAG");
    expect(serialOf(utf8("unit: FAKE0001\n"))).toBeNull();
    expect(serialOf(null)).toBeNull();
  });
});

describe("planReads", () => {
  it("skips lost+found/, which the bootloader won't open", () => {
    const plan = planReads(parseListing("/yaffs2/lost+found/obj454: 579584 \n/yaffs2/os.ldr: 10 \n"));
    expect(plan.reads.map((f) => f.name)).toEqual(["os.ldr"]);
    expect(plan.skipped).toEqual([
      { name: "lost+found/obj454", reason: "in lost+found/, which the bootloader won't open" },
    ]);
  });
});

describe("engineCheck", () => {
  it("reads the OS, the registries, the slot maps and every engine file, and writes nothing", async () => {
    const fake = fakeConsole(unit());
    const result = await engineCheck({ link: fake, clock: fake.clock, knownOs, wait: noWait });
    expect(result.error).toBeNull();
    expect(fake.violations).toEqual([]);
    expect(fake.writes).toEqual([]);
    expect(result.serial).toBe("FAKE0001");
    expect(result.os?.version).toBe("9.9.9-test");
    expect([result.pageWritesBefore, result.pageWritesAfter]).toEqual([163, 163]);
    expect(fake.reads).not.toContain("user/projects/project01.opz");
    expect(fake.reads).toContain("user/inbox/engines/supasaw.engine");
    expect(result.report?.refusals).toEqual([]);
    expect(result.report?.plan.deletes).toHaveLength(5);
  });

  it("saves the reads, the report and the plan as one zip", async () => {
    const fake = fakeConsole(unit());
    const result = await engineCheck({ link: fake, clock: fake.clock, knownOs, wait: noWait });
    const at = new Date(2026, 11, 11, 17, 13);
    const { name, zip } = engineCheckZip(result, { createdAt: at, tool: "test" });
    expect(name).toBe("opz-engines-2026-12-11-1713");
    const files = unzipSync(zip);
    expect(Object.keys(files)).toEqual(
      expect.arrayContaining([
        `${name}/report.json`,
        `${name}/plan.json`,
        `${name}/listing.txt`,
        `${name}/files/user/settings/plugs.json`,
      ]),
    );
    const stored = new TextDecoder().decode(files[`${name}/plan.json`]);
    expect((await loadPlan(stored)).serial).toBe("FAKE0001");
  });

  it("refuses the cleanup on an OS zoon doesn't know", async () => {
    const fake = fakeConsole(unit());
    const result = await engineCheck({ link: fake, clock: fake.clock, knownOs: [], wait: noWait });
    expect(result.report?.refusals[0]).toMatch(/isn't a version zoon knows/);
  });
});

describe("stageCleanup", () => {
  async function staged() {
    const { plan } = await judge();
    const r = rig(undefined, { identity: { serial: "FAKE0001", firmware: "1.2.45+" } });
    r.fake.files.set("settings/plugs.json", utf8(cppJson(userDoc)));
    return { plan, ...r };
  }

  it("puts the edited registries on the OP-Z as the two staged files, proven by the skip probe", async () => {
    const { plan, fake, opz } = await staged();
    const result = await stageCleanup(opz, plan, "FAKE0001");
    expect(result.pushed.sort()).toEqual([STAGED_UPLOADS.system, STAGED_UPLOADS.user]);
    expect(fake.files.get(STAGED_UPLOADS.system)).toEqual(plan.edits[0].after);
    expect(fake.files.get(STAGED_UPLOADS.user)).toEqual(plan.edits[1].after);
    expect(fake.files.get("settings/plugs.json")).toEqual(utf8(cppJson(userDoc)));
  });

  it("refuses another unit, or a plugs.json that changed since the check", async () => {
    const a = await staged();
    expect((await rejection(stageCleanup(a.opz, a.plan, "OTHER001"))).message).toMatch(/this OP-Z is FAKE0001/);
    const b = await staged();
    b.fake.files.set(
      "settings/plugs.json",
      utf8(cppJson({ ...userDoc, plugs: [...userDoc.plugs, plug(99, "analoga")] })),
    );
    expect((await rejection(stageCleanup(b.opz, b.plan, "FAKE0001"))).message).toMatch(/changed since the check/);
    expect(b.fake.files.has(STAGED_UPLOADS.user)).toBe(false);
  });

  it("stages the rename test's two files", async () => {
    const { fake, opz } = rig();
    await stageTest(opz);
    expect(text(fake.files.get(TEST_UPLOADS.a))).toBe(TEST_CONTENT.a);
    expect(text(fake.files.get(TEST_UPLOADS.b))).toBe(TEST_CONTENT.b);
  });
});

/** The unit after the staging: the edited registries in user/settings/ and the file service's inbox copies. */
function stagedUnit(plan: CleanupPlan, over: Record<string, Uint8Array | string> = {}) {
  const files = unit(over);
  for (const e of plan.edits) {
    const names = uploadedNames(STAGED_UPLOADS[e.registry]);
    files[names.file] = e.after;
    files[names.inbox] = e.after;
  }
  return files;
}

async function clean(
  files: Record<string, Uint8Array | string>,
  plan: CleanupPlan,
  options: FakeOptions = {},
  serial = "FAKE0001",
) {
  const fake = fakeConsole(files, options);
  const result = await engineClean({
    link: fake,
    clock: fake.clock,
    plan,
    serial,
    experimental: true,
    knownOs,
    wait: noWait,
  });
  return { fake, result };
}

describe("engineClean", () => {
  it("renames the staged registries into place, then deletes the unofficial files and the inbox copies", async () => {
    const { plan } = await judge();
    const { fake, result } = await clean(stagedUnit(plan), plan);
    expect(result.error).toBeNull();
    expect(fake.violations).toEqual([]);
    expect(result.problems).toEqual([]);
    expect(fake.writes).toEqual([
      `rename ${uploadedNames(STAGED_UPLOADS.system).file} -> system/content/settings/plugs.json`,
      `rename ${uploadedNames(STAGED_UPLOADS.user).file} -> user/settings/plugs.json`,
      ...plan.deletes.map((d) => `delete ${d.name}`),
      `delete ${uploadedNames(STAGED_UPLOADS.system).inbox}`,
      `delete ${uploadedNames(STAGED_UPLOADS.user).inbox}`,
    ]);
    expect(fake.file("system/content/settings/plugs.json")).toEqual(plan.edits[0].after);
    expect(fake.file("user/settings/plugs.json")).toEqual(plan.edits[1].after);
    for (const d of plan.deletes) expect(fake.file(d.name)).toBeUndefined();
    expect(fake.file("user/engines/supasaw.engine")).toBeDefined();
    expect(text(result.backups.get("user/settings/plugs.json"))).toBe(cppJson(userDoc));
    expect(result.backups.get("user/engines/dub.engine")).toEqual(bin(500, 3));
    const { name, zip } = engineCleanZip(result, { createdAt: new Date(2026, 11, 11, 17, 40), tool: "test" });
    expect(unzipSync(zip)[`${name}/backups/user/engines/dub.engine`]).toEqual(bin(500, 3));
    expect(result.pageWritesAfter).toBe(163 + 2 + plan.deletes.length + 2);
  });

  it("goes on when the OS rewrote plugs.json with the same entries, and refuses new ones", async () => {
    const { plan } = await judge();
    const same = await clean(stagedUnit(plan, { "user/settings/plugs.json": pyJson(userDoc) }), plan);
    expect(same.result.error).toBeNull();
    expect(same.result.log.join("\n")).toMatch(/rewritten since the check, with the same entries/);
    const changed = cppJson({ ...userDoc, plugs: [...userDoc.plugs, plug(99, "analoga")] });
    const other = await clean(stagedUnit(plan, { "user/settings/plugs.json": changed }), plan);
    expect(other.result.error?.message).toMatch(/changed since the check/);
    expect(other.fake.writes).toEqual([]);
  });

  it("refuses another unit, a missing staged file, a changed engine file, and an unproven run", async () => {
    const { plan } = await judge();
    const unitOther = await clean(stagedUnit(plan), plan, {}, "OTHER001");
    expect(unitOther.result.error?.message).toMatch(/this OP-Z is FAKE0001/);
    const notStaged = await clean(unit(), plan);
    expect(notStaged.result.error?.message).toMatch(/stage the plan again/);
    const changed = await clean(stagedUnit(plan, { "user/engines/dub.engine": bin(500, 8) }), plan);
    expect(changed.result.error?.message).toMatch(/dub.engine changed since the check/);
    for (const r of [unitOther, notStaged, changed]) expect(r.fake.writes).toEqual([]);
    const fake = fakeConsole(stagedUnit(plan));
    const unproven = await engineClean({ link: fake, plan, serial: "FAKE0001", knownOs, wait: noWait });
    expect(unproven.error?.message).toMatch(/aren't proven/);
    expect(fake.written).toEqual([]);
  });

  it("stops before any delete when a rename leaves the target as it was", async () => {
    const { plan } = await judge();
    const { fake, result } = await clean(stagedUnit(plan), plan, { renameKeepsTarget: true });
    expect(result.error).toMatchObject({ step: "rename" });
    expect(result.error?.message).toMatch(/left .* in place/);
    expect(fake.writes).toHaveLength(1);
    expect(text(fake.file("system/content/settings/plugs.json"))).toBe(pyJson(systemDoc));
  });
});

describe("renameTest", () => {
  const testFiles = () => {
    const files: Record<string, string> = {};
    for (const [key, upload] of Object.entries(TEST_UPLOADS)) {
      const names = uploadedNames(upload);
      files[names.file] = TEST_CONTENT[key as "a" | "b"];
      files[names.inbox] = TEST_CONTENT[key as "a" | "b"];
    }
    return files;
  };

  it("renames A over B, reads B back, then deletes every test file", async () => {
    const fake = fakeConsole({ ...testFiles(), "tmp/system.log": "x" });
    const t = await renameTest({ link: fake, clock: fake.clock, wait: noWait });
    expect(t.error).toBeNull();
    expect(fake.violations).toEqual([]);
    expect([t.renameReplaces, t.deleted]).toEqual([true, true]);
    expect(fake.listing()).toBe("/yaffs2/tmp/\n/yaffs2/tmp/system.log: 1 \n");
    expect([t.pageWritesBefore, t.pageWritesAfter]).toEqual([163, 167]);
  });

  it("tells a rename that leaves its target, and still deletes both", async () => {
    const fake = fakeConsole(testFiles(), { renameKeepsTarget: true, noWriteReplies: true });
    const t = await renameTest({ link: fake, clock: fake.clock, wait: noWait });
    expect([t.renameReplaces, t.deleted]).toEqual([false, true]);
  });
});
