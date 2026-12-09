import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { addDiskToBackup } from "../src/backup/disk.ts";
import { backupEngines, DISK_PREFIX } from "../src/backup/manifest.ts";
import { quickBackup, samplesWarning } from "../src/backup/quick.ts";
import { backupFromZip, backupToZip } from "../src/backup/zip.ts";
import { bytesEqual, fromUtf8, utf8 } from "../src/bytes.ts";
import { BackupError } from "../src/errors.ts";
import { DEMO_MASTER_PLUG, DEMO_TAPE_PLUG } from "../src/fake/demo.ts";
import { FakeDisk } from "../src/fake/disk.ts";
import { projectPath } from "../src/formats/project.ts";
import { setCell } from "../src/formats/settings.ts";
import { planRestore, readSnapshot, runRestore, snapshotFromBackup } from "../src/restore.ts";
import { bundle, rejection, rig } from "./helpers.ts";

const NOW = () => new Date("2026-11-03T12:00:00.000Z");

async function installedRig() {
  const r = rig();
  const zoo = bundle("zoo_lead");
  await r.opz.install([zoo]);
  const s = await r.opz.readSettings();
  await r.opz.writeSlotMap(setCell(s.slotMap, 5, 1, 62001), s.slotConfiguration);
  return { ...r, zoo };
}

describe("quickBackup", () => {
  it("reads settings, ten projects, the active project and the zoon engines in use", async () => {
    const { fake, opz, zoo } = await installedRig();
    fake.active = { project: 3, pattern: 2 };
    const phases = new Set<string>();
    const b = await quickBackup(opz, {
      label: "before restore",
      app: "zoon 0304b0a",
      engines: (id) => (id === 62001 ? zoo : undefined),
      onProgress: (p) => phases.add(p.phase),
      now: NOW,
    });
    expect(b.manifest).toMatchObject({
      format: "zoon-backup",
      version: 1,
      app: "zoon 0304b0a",
      label: "before restore",
      kind: "quick",
      createdAt: "2026-11-03T12:00:00.000Z",
      active: { project: 3, pattern: 2 },
    });
    expect([...phases].sort()).toEqual(["backup", "read-project", "read-settings"]);
    expect(b.manifest.files.map((f) => f.path)).toEqual([
      "engines/zoo_lead.engine",
      "engines/zoo_lead.plug.json",
      "engines/zoo_lead.presets.json",
      ...Array.from({ length: 10 }, (_, i) => projectPath(i + 1)),
      "settings/plugs.json",
      "settings/slotConfiguration.json",
    ]);
    expect(b.manifest.files[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(bytesEqual(b.files.get(projectPath(4))!, fake.project(4))).toBe(true);
    const s = b.manifest.summary;
    expect(s.tracks).toHaveLength(12);
    expect(s.tracks[5].cells[0]).toEqual({ slot: 1, plugId: 62001, name: "zoo_lead plug", origin: "zoon" });
    expect(s.projects[1]).toMatchObject({
      n: 2,
      version: "73.7",
      usedPatterns: [1, 2, 3],
      tapePlugIds: [DEMO_TAPE_PLUG],
      masterPlugIds: [DEMO_MASTER_PLUG],
    });
    expect(s.projects[9].usedPatterns).toEqual([]);
    expect(s.userSamples.map((u) => u.slot).sort((a, b) => a!.slot - b!.slot)).toEqual([
      { track: 3, slot: 4 },
      { track: 5, slot: 10 },
    ]);
    expect(s.engines).toEqual([{ name: "zoo_lead", plugId: 62001, version: 1 }]);
    expect(backupEngines(b)[0].engine).toEqual(zoo.engine);
    expect(b.manifest.warnings).toEqual([samplesWarning(2)]);
  });

  it("without projects, holds the settings and the engines only, and comes back from its zip", async () => {
    const { fake, opz, zoo } = await installedRig();
    fake.active = { project: 3, pattern: 2 };
    const phases = new Set<string>();
    const b = await quickBackup(opz, {
      app: "test",
      engines: () => zoo,
      projects: false,
      onProgress: (p) => phases.add(p.phase),
      now: NOW,
    });
    expect([...phases].sort()).toEqual(["backup", "read-settings"]);
    expect(b.manifest.active).toBeUndefined();
    expect(b.manifest.firmware).toBe("1.2.45"); // the OS only: the serial stays out of backups
    expect(b.manifest.files.map((f) => f.path)).toEqual([
      "engines/zoo_lead.engine",
      "engines/zoo_lead.plug.json",
      "engines/zoo_lead.presets.json",
      "settings/plugs.json",
      "settings/slotConfiguration.json",
    ]);
    expect(b.manifest.summary.projects).toEqual([]);
    const back = await backupFromZip(backupToZip(b));
    expect(snapshotFromBackup(back).projects.size).toBe(0);
    expect(back.manifest.firmware).toBe("1.2.45");
    expect(JSON.stringify(back.manifest)).not.toContain("F0000001");
  });

  it("warns about zoon engines in a slot that the catalog does not have", async () => {
    const { opz } = await installedRig();
    const b = await quickBackup(opz, { app: "test", now: NOW });
    expect(b.manifest.warnings?.[0]).toBe(
      "zoo_lead isn't in the backup: this version of zoon doesn't have it. The OP-Z keeps its own copy.",
    );
    expect(b.manifest.summary.engines).toEqual([]);
  });

  it("says nothing of a zoon engine the catalog does not have when no slot uses it", async () => {
    const r = rig();
    await r.opz.install([bundle("zoo_lead")]);
    const b = await quickBackup(r.opz, { app: "test", now: NOW });
    expect(b.manifest.warnings?.some((w) => w.includes("zoo_lead"))).toBe(false);
  });

  it("points to content mode for the user's samples in slots", async () => {
    const b = await quickBackup(rig().opz, { app: "test", now: NOW });
    expect(b.manifest.warnings).toEqual([
      "Your 2 samples aren't in the backup. To keep them, copy the OP-Z's disk in content mode: switch it on while holding track.",
    ]);
    const empty = rig({ files: new Map() });
    expect((await quickBackup(empty.opz, { app: "test", now: NOW })).manifest.warnings).toBeUndefined();
  });
});

describe("backup zip", () => {
  it("round-trips and gives back the snapshot", async () => {
    const { opz, zoo } = await installedRig();
    const b = await quickBackup(opz, { app: "test", engines: () => zoo, now: NOW });
    const zip = backupToZip(b);
    const back = await backupFromZip(zip);
    expect(back.manifest).toEqual(b.manifest);
    expect([...back.files.keys()].sort()).toEqual([...b.files.keys()].sort());
    for (const [k, v] of b.files) expect(bytesEqual(back.files.get(k)!, v)).toBe(true);
    const snap = snapshotFromBackup(back);
    expect(snap.projects.size).toBe(10);
    expect(snap.active).toEqual({ project: 1, pattern: 1 });
    expect(snap.settings.slotMap.tracks[5].packs[0].id).toBe(62001);
  });

  it("keeps only what a restore needs of an engine, and restores it", async () => {
    const r = rig();
    const zoo = bundle("zoo_lead", {
      doc: { type: "test lead", p1: "Tone.", p2: "Drive." },
      tweaks: [{ name: "x", min: 0, max: 1, default: 0 }],
    } as never);
    await r.opz.install([zoo]);
    const s = await r.opz.readSettings();
    await r.opz.writeSlotMap(setCell(s.slotMap, 5, 1, 62001), s.slotConfiguration);
    const b = await quickBackup(r.opz, { app: "test", engines: () => zoo, now: NOW });
    const plug = JSON.parse(fromUtf8(b.files.get("engines/zoo_lead.plug.json")!));
    expect(Object.keys(plug).sort()).toEqual(["engine_version", "kind", "memoryslot", "name", "plug", "presets"]);
    expect(JSON.parse(fromUtf8(b.files.get("engines/zoo_lead.presets.json")!))).toEqual([
      { slot: 0, index: 0, name: "", values: zoo.presets[0]!.values },
    ]);
    // the OP-Z lost the engine: the backup puts it back
    const plugs = r.fake.plugs();
    plugs.plugs = plugs.plugs.filter((p) => p.id !== 62001);
    plugs.engines = plugs.engines.filter((e) => e.path !== "engines/zoo_lead.engine");
    r.fake.writeSettings(plugs, setCell(r.fake.slotMap(), 5, 1, 2));
    const plan = planRestore(await readSnapshot(r.opz), await backupFromZip(backupToZip(b)));
    expect(plan.blocked).toEqual([]);
    expect((await runRestore(r.opz, plan)).ok).toBe(true);
    expect(r.fake.plugs().plugs.find((p) => p.id === 62001)).toMatchObject({ engine: "engines/zoo_lead.engine" });
  });

  it("rejects tampered, incomplete, foreign and newer backups", async () => {
    const { opz, zoo } = await installedRig();
    const b = await quickBackup(opz, { app: "test", engines: () => zoo, now: NOW });
    const entries = unzipSync(backupToZip(b));
    const variant = async (edit: (e: Record<string, Uint8Array>) => void) => {
      const copy = { ...entries };
      edit(copy);
      return rejection(backupFromZip(zipSync(copy)));
    };
    const tampered = await variant((e) => {
      const p = e[projectPath(2)].slice();
      p[1000] ^= 1;
      e[projectPath(2)] = p;
    });
    expect(tampered).toBeInstanceOf(BackupError);
    expect(tampered.message).toMatch(/changed or damaged: projects\/project02.opz/);
    expect((await variant((e) => delete e["settings/plugs.json"])).message).toMatch(/incomplete: settings\/plugs.json/);
    expect((await variant((e) => delete e["zoon.json"])).message).toMatch(/not a zoon backup/);
    const manifest = JSON.parse(new TextDecoder().decode(entries["zoon.json"]));
    expect(
      (await variant((e) => (e["zoon.json"] = strToU8(JSON.stringify({ ...manifest, version: 2 }))))).message,
    ).toMatch(/newer version of zoon/);
    expect(
      (
        await variant(
          (e) =>
            (e["zoon.json"] = strToU8(
              JSON.stringify({ ...manifest, files: [...manifest.files, { path: "../evil", size: 0, sha256: "" }] }),
            )),
        )
      ).message,
    ).toMatch(/does not expect/);
    const noProject = { ...manifest, files: manifest.files.filter((f: { path: string }) => f.path !== projectPath(5)) };
    expect((await variant((e) => (e["zoon.json"] = strToU8(JSON.stringify(noProject))))).message).toMatch(
      /project 5 is missing/,
    );
    expect((await rejection(backupFromZip(utf8("not a zip")))).message).toMatch(/not a readable zip/);
  });
});

describe("full backup with the content-mode disk", () => {
  it("adds the user's samples by slot and the config files", async () => {
    const { fake, opz, zoo } = await installedRig();
    const quick = await quickBackup(opz, { app: "test", engines: () => zoo, now: NOW });
    await opz.textCommand("restart-into-content");
    const disk = new FakeDisk(fake);
    const steps: number[] = [];
    const full = await addDiskToBackup(quick, disk, { onProgress: (p) => steps.push(p.done) });
    expect(full.manifest.kind).toBe("full");
    const diskFiles = full.manifest.files.map((f) => f.path).filter((p) => p.startsWith(DISK_PREFIX));
    expect(diskFiles).toEqual([
      "disk/config/dmx.json",
      "disk/config/general.json",
      "disk/config/midi.json",
      "disk/config/userPresets.dat",
      "disk/samplepacks/4-sample/04/my-kit.aif",
      "disk/samplepacks/6-lead/10/my-sample.aif",
    ]);
    const kinds = full.manifest.summary.disk!.slots.reduce<Record<string, number>>((m, s) => {
      m[s.kind] = (m[s.kind] ?? 0) + 1;
      return m;
    }, {});
    expect(kinds).toEqual({ factory: 12, "user-sample": 2 });
    expect(full.manifest.summary.userSamples.map((u) => u.file).sort()).toEqual(diskFiles.slice(4));
    expect(steps.at(-1)).toBe(94);
    const back = await backupFromZip(backupToZip(full));
    expect(back.manifest.kind).toBe("full");
    expect(
      bytesEqual(
        back.files.get("disk/samplepacks/4-sample/04/my-kit.aif")!,
        fake.files.get("samplepacks/user/my-kit.aif")!,
      ),
    ).toBe(true);
  });

  it("refuses a folder that is not the OP-Z disk, and warns about missing samples", async () => {
    const { fake, opz } = rig();
    const quick = await quickBackup(opz, { app: "test", now: NOW });
    const disk = new FakeDisk(fake);
    await disk.removeEntry("samplepacks", { recursive: true });
    await expect(addDiskToBackup(quick, disk)).rejects.toThrow(/not the OP-Z disk/);
    const other = rig();
    const quick2 = await quickBackup(other.opz, { app: "test", now: NOW });
    const disk2 = new FakeDisk(other.fake);
    const folder = await (
      await (await disk2.getDirectoryHandle("samplepacks")).getDirectoryHandle("4-sample")
    ).getDirectoryHandle("04");
    await folder.removeEntry("my-kit.aif");
    const full = await addDiskToBackup(quick2, disk2);
    expect(full.manifest.warnings).toEqual([
      'Your sample "my-kit" was not on the OP-Z disk, so its audio is not in the backup.',
    ]);
  });
});
