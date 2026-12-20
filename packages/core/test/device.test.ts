import { describe, expect, it } from "vitest";
import { bytesEqual, fromUtf8, utf8 } from "../src/bytes.ts";
import { Opz } from "../src/device.ts";
import { type EngineBundle, findGenome, genomeFromSerial } from "../src/engine/index.ts";
import { OpzConflictError, OpzRefusedError, OpzVerifyError } from "../src/errors.ts";
import { DEMO_USER_SAMPLES, demoState, userSamplePlugId } from "../src/fake/demo.ts";
import { FakeOpz } from "../src/fake/opz.ts";
import { projectPath, setTrackPlug } from "../src/formats/project.ts";
import { SLOT_CONFIGURATION, serializeSlotMap, setCell } from "../src/formats/settings.ts";
import { type DeviceIdentity, decodeIdentity, encodeIdentity } from "../src/statesync.ts";
import { VirtualClock } from "../src/transport.ts";
import { addForeignEngine, bundle, genomeBundle, rejection, rig } from "./helpers.ts";

describe("Opz reads", () => {
  it("reads settings, a project and the active project", async () => {
    const { fake, opz } = rig();
    fake.active = { project: 4, pattern: 2 };
    const s = await opz.readSettings();
    expect(bytesEqual(s.plugs, fake.files.get("settings/plugs.json")!)).toBe(true);
    expect(s.slotMap.tracks).toHaveLength(12);
    expect(s.plugsFile.plugs.length).toBeGreaterThan(30);
    expect(bytesEqual(await opz.readProject(3), fake.project(3))).toBe(true);
    expect(await opz.readActive()).toEqual({ project: 4, pattern: 2 });
  });

  it("waits out a live state session to read the play state", async () => {
    const { fake, opz, clock } = rig();
    await opz.readSettings(); // its hellos opened a state session: no new $07 until it expires
    fake.active = { project: 7, pattern: 16 };
    const start = clock.now();
    expect(await opz.readActive()).toEqual({ project: 7, pattern: 16 });
    expect(clock.now() - start).toBeGreaterThan(6);
  });

  it("runs operations one at a time", async () => {
    const { opz } = rig();
    const [a, b] = await Promise.all([opz.readSettings(), opz.readProject(1)]);
    expect(a.slotMap).toBeDefined();
    expect(b.length).toBe(342_848);
  });

  it("opens the next session at once while the OP-Z is still bound to it", async () => {
    const { opz, clock, logs } = rig();
    await opz.readSettings();
    const start = clock.now();
    await opz.readSettings();
    expect(clock.now() - start).toBeLessThan(2.5);
    expect(logs.filter((l) => l.includes("session open")).at(-1)).toMatch(/still bound/);
    clock.advance(5.5); // past the window: the binding may be gone, so the advert path, without a $52 to keep it
    await opz.readSettings();
    expect(logs.filter((l) => l.includes("session open")).at(-1)).toMatch(/advert/);
  });

  it("reads the settings again only when the OP-Z's state CRC says they changed", async () => {
    const r = rig();
    const { fake, opz, logs } = r;
    const pulls = () => logs.filter((l) => l.includes("pulled settings/")).length;
    await opz.readSettings();
    expect(pulls()).toBe(2);
    const again = await opz.readSettings();
    expect(pulls()).toBe(2);
    expect(logs.some((l) => l.includes("settings unchanged"))).toBe(true);
    expect(bytesEqual(again.plugs, fake.files.get("settings/plugs.json")!)).toBe(true);
    addForeignEngine(r); // another app changed plugs.json
    const changed = await opz.readSettings();
    expect(pulls()).toBe(4);
    expect(changed.plugsFile.plugs.some((p) => p.id === 61000)).toBe(true);
  });

  it("learns the OP-Z's OS and serial from its first read, and warns on another OS", async () => {
    const seen: DeviceIdentity[] = [];
    const clock = new VirtualClock();
    const fake = new FakeOpz(demoState(), { clock, identity: { serial: "Z1234567", firmware: "1.2.46" } });
    const logs: string[] = [];
    const opz = new Opz(fake.transport(), { log: (l) => logs.push(l), onIdentity: (i) => seen.push(i) });
    expect(opz.identity).toBeNull();
    await opz.readSettings();
    expect(opz.identity).toEqual({ serial: "Z1234567", firmware: "1.2.46" });
    expect(seen).toHaveLength(1);
    expect(logs).toContain("OP-Z: OS 1.2.46, serial Z1234567");
    expect(logs.some((l) => /warning: zoon is checked against OS 1\.2\.45; this OP-Z runs 1\.2\.46/.test(l))).toBe(
      true,
    );
    await opz.readActive(); // the burst again (a new state session): reported once
    expect(seen).toHaveLength(1);
  });

  it("decodes $11 as the device lays it out, and refuses other payloads", () => {
    const payload = encodeIdentity({ serial: "AB012345", firmware: "1.2.45" });
    expect(payload).toHaveLength(23);
    expect(payload[8]).toBe(0);
    expect(fromUtf8(payload.subarray(9, 15))).toBe("1.2.45");
    expect(decodeIdentity(payload)).toEqual({ serial: "AB012345", firmware: "1.2.45" });
    expect(decodeIdentity(payload.subarray(0, 22))).toBeNull();
    const garbled = payload.slice();
    garbled[10] = 0x07;
    expect(decodeIdentity(garbled)).toBeNull();
    // a stock unit's version carries a build suffix
    const stock = encodeIdentity({ serial: "AB012345", firmware: "1.2.45+" });
    expect(decodeIdentity(stock)).toEqual({ serial: "AB012345", firmware: "1.2.45" });
    expect(decodeIdentity(encodeIdentity({ serial: "AB012345", firmware: "1.2.45+0" }))?.firmware).toBe("1.2.45");
    expect(decodeIdentity(encodeIdentity({ serial: "AB012345", firmware: "+" }))).toBeNull();
  });

  it("installs in one session, the read-back always pulled", async () => {
    const { opz, logs, clock } = rig();
    await opz.readSettings();
    const start = clock.now();
    await opz.install([bundle("cached")]);
    expect(logs.filter((l) => l.includes("session open"))).toHaveLength(2);
    expect(logs.some((l) => l.includes("settings unchanged"))).toBe(true);
    expect(logs.filter((l) => l.includes("pulled settings/"))).toHaveLength(4);
    expect(clock.now() - start).toBeLessThan(6);
  });
});

describe("Opz.writeSlotMap", () => {
  it("writes, verifies, and leaves the rest alone", async () => {
    const { fake, opz } = rig();
    const s = await opz.readSettings();
    const next = setCell(s.slotMap, 8, 9, 33);
    await opz.writeSlotMap(next, s.slotConfiguration);
    expect(
      fake
        .slotMap()
        .tracks.find((t) => t.index === 8)!
        .packs.find((p) => p.slot === 9)?.id,
    ).toBe(33);
  });

  it("refuses when the device changed since it was read", async () => {
    const { fake, opz } = rig();
    const s = await opz.readSettings();
    fake.files.set(SLOT_CONFIGURATION, serializeSlotMap(setCell(fake.slotMap(), 4, 10, 2)));
    const e = await rejection(opz.writeSlotMap(setCell(s.slotMap, 8, 9, 33), s.slotConfiguration));
    expect(e).toBeInstanceOf(OpzConflictError);
    expect(e.message).toMatch(/changed since this app read them.*Nothing was changed/s);
    expect(fake.syncCount).toBe(0);
  });

  it("refuses to orphan a user sample unless released, or to use an unknown plug", async () => {
    const { fake, opz } = rig();
    const s = await opz.readSettings();
    const orphan = setCell(s.slotMap, 3, DEMO_USER_SAMPLES[0].slot, 101);
    const e = await rejection(opz.writeSlotMap(orphan, s.slotConfiguration));
    expect(e).toBeInstanceOf(OpzRefusedError);
    expect(e.message).toMatch(/my-kit.*without a slot/);
    await expect(opz.writeSlotMap(setCell(s.slotMap, 0, 1, 99999), s.slotConfiguration)).rejects.toThrow(
      /not on the OP-Z/,
    );
    expect(fake.syncCount).toBe(0);
    // moving the sample to another slot is fine, and so is a sample the user chose to replace
    const sample = userSamplePlugId(DEMO_USER_SAMPLES[0].name);
    const moved = setCell(setCell(s.slotMap, 3, 4, 101), 3, 5, sample);
    await opz.writeSlotMap(moved, s.slotConfiguration);
    expect(fake.syncCount).toBe(1);
    const after = await opz.readSettings();
    await opz.writeSlotMap(setCell(after.slotMap, 3, 5, null), after.slotConfiguration, { releaseSamples: [sample] });
    expect(fake.syncCount).toBe(2);
  });

  it("rolls back when the read-back differs", async () => {
    const { fake, opz, logs } = rig();
    const s = await opz.readSettings();
    fake.inject({
      kind: "corrupt-read",
      path: SLOT_CONFIGURATION,
      transform: (d) => utf8(fromUtf8(d).replace('"id":33,"slot":9', '"id":34,"slot":9')),
    });
    const e = await rejection(opz.writeSlotMap(setCell(s.slotMap, 8, 9, 33), s.slotConfiguration));
    // the check before the write took the settings just read (same state CRC): the read-back is the first pull
    expect(logs.some((l) => l.includes("settings unchanged"))).toBe(true);
    expect(e).toBeInstanceOf(OpzVerifyError);
    expect((e as OpzVerifyError).deviceChange).toBe("rolled-back");
    expect(e.message).toMatch(/previous one was put back/);
    expect(bytesEqual(fake.files.get(SLOT_CONFIGURATION)!, s.slotConfiguration)).toBe(true);
  });

  it("never claims nothing changed once the write went out", async () => {
    const { fake, opz } = rig();
    const s = await opz.readSettings();
    const e = await rejection(
      opz.writeSlotMap(setCell(s.slotMap, 8, 9, 33), s.slotConfiguration, {
        onProgress: (p) => {
          if (p.phase === "write" && p.file === "") fake.inject({ kind: "silent" }); // the sync job is done
        },
      }),
    );
    expect(fake.written.has(SLOT_CONFIGURATION)).toBe(true);
    expect((e as OpzVerifyError).code).toBe("timeout");
    expect((e as OpzVerifyError).deviceChange).toBe("unknown");
    expect(e.message).toMatch(/^The new slot layout was sent to your OP-Z, but it could not be read back/);
    expect(e.message).not.toMatch(/Nothing was changed/);
  });

  it("reports when the device refuses the file and the rollback can't be confirmed", async () => {
    const { fake, opz } = rig();
    const s = await opz.readSettings();
    fake.inject({ kind: "refuse-write", path: SLOT_CONFIGURATION });
    const e = await rejection(opz.writeSlotMap(setCell(s.slotMap, 8, 9, 33), s.slotConfiguration));
    expect(e).toBeInstanceOf(OpzVerifyError);
    expect((e as OpzVerifyError).deviceChange).toBe("rolled-back"); // nothing changed, the map reads as before
  });
});

describe("Opz.writeProject", () => {
  const pulled = (logs: string[], n: number) => logs.some((l) => l.includes(`pulled ${projectPath(n)}`));

  it("writes a project without reading it, checked by the skip probe", async () => {
    const { fake, opz, logs } = rig();
    const next = setTrackPlug(fake.project(2), 10, 62005, [1]);
    await opz.writeProject(2, next);
    expect(bytesEqual(fake.project(2), next)).toBe(true);
    expect(fake.syncCount).toBe(2);
    expect(pulled(logs, 2)).toBe(false);
    expect(logs).toContain("project 2 written and verified (skip probe: the OP-Z has its CRC)");
  });

  it("sends nothing more for a project the OP-Z already has", async () => {
    const { fake, opz, logs } = rig();
    await opz.writeProject(2, fake.project(2).slice());
    expect(fake.syncCount).toBe(1);
    expect(logs).toContain("project 2: nothing to change (the OP-Z has its CRC)");
  });

  it("reads back a project the skip probe had to write again", async () => {
    const { fake, opz, logs } = rig();
    const next = setTrackPlug(fake.project(2), 10, 62005, [1]);
    fake.inject({ kind: "refuse-write", path: projectPath(2) }); // the first write is lost
    await opz.writeProject(2, next);
    expect(bytesEqual(fake.project(2), next)).toBe(true);
    expect(pulled(logs, 2)).toBe(true);
    expect(logs).toContain("project 2 written and verified (read back)");
  });

  it("fails when the project read back is not the one written", async () => {
    const { fake, opz } = rig();
    const before = fake.project(2).slice();
    fake.inject({ kind: "refuse-write", path: projectPath(2), times: 2 });
    const e = await rejection(opz.writeProject(2, setTrackPlug(before, 10, 62005, [1])));
    expect(e).toBeInstanceOf(OpzVerifyError);
    expect((e as OpzVerifyError).deviceChange).toBe("unknown");
    expect(bytesEqual(fake.project(2), before)).toBe(true);
  });

  it("refuses a file the OS could not have written", async () => {
    const { fake, opz } = rig();
    const bad = fake.project(1).slice();
    bad[4 + 516] = 10; // tempo 10
    await expect(opz.writeProject(1, bad)).rejects.toThrow(OpzRefusedError);
    await expect(opz.writeProject(1, new Uint8Array(10))).rejects.toThrow(/not one the OP-Z could have written/);
    expect(fake.syncCount).toBe(0);
  });
});

describe("Opz.install", () => {
  it("installs engines in one sync job without touching the slots", async () => {
    const { fake, opz } = rig();
    const slots = fake.files.get(SLOT_CONFIGURATION)!;
    const a = bundle("zoo_lead");
    const b = bundle("zoo_echo", { kind: "fx", memoryslot: 87 }, { id: 62002, trackmask: 0x300, flags: 1 });
    const result = await opz.install([a, b]);
    expect(result).toEqual({
      installed: ["zoo_lead", "zoo_echo"],
      added: ["zoo_lead", "zoo_echo"],
      skipped: [],
      restartNeeded: false,
    });
    expect(fake.syncCount).toBe(1);
    expect(bytesEqual(fake.files.get("engines/zoo_lead.engine")!, a.engine)).toBe(true);
    const plugs = fake.plugs();
    expect(plugs.plugs.find((p) => p.id === 62002)).toMatchObject({ engine: "engines/zoo_echo.engine", version: 1 });
    expect(plugs.engines.find((e) => e.path === "engines/zoo_lead.engine")).toMatchObject({ memoryslot: 57 });
    expect(bytesEqual(fake.files.get(SLOT_CONFIGURATION)!, slots)).toBe(true);
    expect(fake.presets.get(62001)?.[0]).toMatchObject({ name: "init", defaultOctave: -1 });
  });

  it("installs several large engines in one sync job", async () => {
    const { clock, fake } = rig();
    // A stalled sync loops in virtual time and would never yield to the test timeout: fail it instead.
    const link = fake.transport();
    const opz = new Opz({
      clock,
      send: (m) => link.send(m),
      receive: (ms) => {
        if (clock.now() > 120) throw new Error("the install is still running after 120 s");
        return link.receive(ms);
      },
    });
    const sized = (b: EngineBundle, size: number): EngineBundle => ({
      ...b,
      engine: Uint8Array.from({ length: size }, (_, i) => (i * 31 + b.manifest.name.length) & 0xff),
    });
    const engines = [
      sized(bundle("zoo_lead"), 17_062),
      sized(bundle("zoo_kick", { kind: "drum", memoryslot: 56 }, { id: 62003, trackmask: 0x001 }), 9_898),
      sized(bundle("zoo_echo", { kind: "fx", memoryslot: 87 }, { id: 62002, trackmask: 0x300, flags: 1 }), 9_948),
    ];
    expect((await opz.install(engines)).installed).toEqual(["zoo_lead", "zoo_kick", "zoo_echo"]);
    expect(fake.syncCount).toBe(1);
    for (const b of engines)
      expect(bytesEqual(fake.files.get(`engines/${b.manifest.name}.engine`)!, b.engine)).toBe(true);
    expect(fake.log.filter((l) => l.startsWith("asking again"))).toEqual([]);
  });

  it("skips what is installed, and asks for a restart when an engine changes", async () => {
    const { opz } = rig();
    await opz.install([bundle("zoo_lead")]);
    expect(await opz.install([bundle("zoo_lead")])).toEqual({
      installed: [],
      added: [],
      skipped: ["zoo_lead"],
      restartNeeded: false,
    });
    const v2 = bundle("zoo_lead", { engine_version: 2 }, { version: 2 });
    expect(await opz.install([v2])).toEqual({
      installed: ["zoo_lead"],
      added: [],
      skipped: [],
      restartNeeded: true,
    });
  });

  it("tells a new plug from an update of one already on the OP-Z", async () => {
    const { opz } = rig();
    await opz.install([bundle("zoo_lead")]);
    const kick = bundle("zoo_kick", { kind: "drum", memoryslot: 56 }, { id: 62003, trackmask: 0x001 });
    const result = await opz.install([bundle("zoo_lead", {}, { version: 2 }), kick]);
    expect(result.installed).toEqual(["zoo_lead", "zoo_kick"]);
    expect(result.added).toEqual(["zoo_kick"]);
  });

  it("writes the OP-Z's own genome into a genome engine, its reference genome without a serial", async () => {
    const reference = Uint8Array.from({ length: 32 }, (_, i) => 0xa0 + i);
    const dna = genomeBundle("zoo_dna", reference);
    const { fake, opz } = rig();
    expect(await opz.install([dna])).toEqual({
      installed: ["zoo_dna"],
      added: ["zoo_dna"],
      skipped: [],
      restartNeeded: false,
    });
    const sent = fake.files.get("engines/zoo_dna.engine")!;
    expect(findGenome(sent)).toMatchObject({ genome: await genomeFromSerial("F0000001") });
    expect(findGenome(dna.engine)).toMatchObject({ genome: reference });

    const anonymous = rig(demoState(), { identity: { serial: "", firmware: "1.2.45+" } });
    const result = await anonymous.opz.install([dna]);
    expect(result.referenceGenome).toEqual(["zoo_dna"]);
    expect(bytesEqual(anonymous.fake.files.get("engines/zoo_dna.engine")!, dna.engine)).toBe(true);
    expect(anonymous.logs.some((l) => l.includes("zoo_dna gets its reference genome"))).toBe(true);

    const broken = { ...dna, engine: bundle("zoo_dna").engine };
    await expect(opz.install([broken])).rejects.toThrow(/zoo_dna: not a valid .engine file/);
  });

  it("re-imports after a failed import even though the device kept patch.json", async () => {
    const { fake, opz } = rig();
    await opz.install([bundle("zoo_lead")]);
    // the plug is lost on the device (e.g. removed); the same bundle must import again
    const plugs = fake.plugs();
    plugs.plugs = plugs.plugs.filter((p) => p.id !== 62001);
    fake.writeSettings(plugs, fake.slotMap());
    expect(fake.files.has("settings/patch.json")).toBe(true);
    expect((await opz.install([bundle("zoo_lead")])).installed).toEqual(["zoo_lead"]);
    expect(fake.plugs().plugs.some((p) => p.id === 62001)).toBe(true);
  });

  it("refuses unsafe bundles before sending anything", async () => {
    const { fake, opz } = rig();
    const cases: [EngineBundle, RegExp][] = [
      [bundle("analoga"), /teenage engineering engine name/],
      [bundle("zoo_x", {}, { id: 61000 }), /outside zoon's range/],
      [bundle("zoo_x", {}, { version: 128 }), /plug version must be 1..127/],
      [bundle("zoo_x", { memoryslot: 27 }), /memory slot 27, which engines\/analoga.engine uses/],
      [bundle("zoo_x", { caution: "froze an OP-Z" }), /not offered for a real OP-Z/],
      [bundle("Bad Name"), /not a valid engine name/],
    ];
    for (const [b, why] of cases) await expect(opz.install([b]), why.source).rejects.toThrow(why);
    await opz.install([bundle("zoo_a")]);
    await expect(opz.install([bundle("zoo_b")])).rejects.toThrow(/belongs to engines\/zoo_a.engine|memory slot 57/);
    // another project's engine with the same file name
    const plugs = fake.plugs();
    plugs.plugs.push({ id: 60901, engine: "engines/echo.engine", samples: "", flags: 1, version: 1 });
    plugs.engines.push({ path: "engines/echo.engine", memoryslot: 85, version: 1 });
    fake.writeSettings(plugs, fake.slotMap());
    await expect(opz.install([bundle("echo", { memoryslot: 85 }, { id: 62009 })])).rejects.toThrow(
      /engines\/echo.engine on your OP-Z belongs to another plug \(60901\)/,
    );
    expect(fake.syncCount).toBe(1);
  });

  it("reports a failed registration", async () => {
    const { fake, opz } = rig();
    fake.inject({ kind: "refuse-write", path: "settings/patch.json" });
    const e = await rejection(opz.install([bundle("zoo_lead")]));
    expect(e).toBeInstanceOf(OpzVerifyError);
    expect((e as OpzVerifyError).deviceChange).toBe("partial");
  });
});

describe("Opz.textCommand", () => {
  it("sends whitelisted commands only", async () => {
    const { fake, opz } = rig();
    await opz.textCommand("enable-verbose-log");
    expect(fake.verboseLog).toBe(true);
    // biome-ignore lint/suspicious/noExplicitAny: testing a refused command
    await expect(opz.textCommand("debug-crash" as any)).rejects.toThrow(OpzRefusedError);
    await opz.textCommand("restart-into-content");
    expect(fake.mode).toBe("content");
    await expect(opz.readSettings()).rejects.toThrow(/did not answer/);
    await opz.close();
    await expect(opz.readSettings()).rejects.toThrow(/closed/);
  });
});
