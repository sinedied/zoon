import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { crc32 } from "../../src/crc32.ts";
import { dumpName, fullDumpZip } from "../../src/firmware/dump-zip.ts";
import { FakeConsole, type FakeOptions } from "../../src/firmware/fake-console.ts";
import { type DumpProgress, type FullDump, fullDump } from "../../src/firmware/full-dump.ts";
import type { KnownOs } from "../../src/firmware/known.ts";
import { sha256Hex } from "../../src/hash.ts";

const ldr = Uint8Array.from({ length: 5000 }, (_, i) => (i * 31) & 0xff);
const osFiles = { "os.ldr": ldr, "os.crc32": String(crc32(ldr)) };
const knownOs: KnownOs[] = [
  { version: "9.9.9-test", size: ldr.length, crc32: crc32(ldr), sha256: await sha256Hex(ldr) },
];
const files = {
  ...osFiles,
  "tmp/system.log": "booted\n",
  "user/projects/project01.opz": new Uint8Array(3000).fill(7),
  "user/samplepacks/1-kick/a name far too long for the read frame.aif": new Uint8Array(10),
};

async function run(options: FakeOptions = {}, resume?: FullDump) {
  const fake = new FakeConsole({ files, ...options });
  const progress: DumpProgress[] = [];
  const waits: number[] = [];
  const dump = await fullDump({
    link: fake,
    clock: fake.clock,
    knownOs,
    resume,
    wait: async (ms) => {
      waits.push(ms);
    },
    onProgress: (p) => progress.push(p),
  });
  return { fake, dump, progress, waits };
}

describe("fullDump", () => {
  it("reads every listed file, re-reads the OS and compares the statistics, with read-only frames only", async () => {
    const { fake, dump, progress } = await run();
    expect(dump.error).toBeNull();
    expect(fake.violations).toEqual([]);
    expect(fake.formatted).toBe(false);
    expect([...dump.files.keys()]).toEqual(["os.crc32", "os.ldr", "tmp/system.log", "user/projects/project01.opz"]);
    expect(dump.files.get("os.ldr")).toEqual(ldr);
    expect(dump.skipped).toEqual([
      { name: "user/samplepacks/1-kick/a name far too long for the read frame.aif", reason: "longer than 48 bytes" },
    ]);
    expect(dump.os).toMatchObject({ version: "9.9.9-test", problem: null });
    expect(dump.rereadIdentical).toBe(true);
    expect([...dump.reread.keys()]).toEqual(["os.crc32", "os.ldr"]);
    expect([dump.pageWritesBefore, dump.pageWritesAfter]).toEqual([163, 163]);
    expect(Object.keys(dump.info)).toEqual(["version", "version-2", "serial"]);
    expect(new TextDecoder().decode(dump.info.serial ?? undefined)).toBe("unit: FAKE0001\n");
    const values = progress.map((p) => p.value);
    expect(values.every((v, i) => i === 0 || v >= values[i - 1])).toBe(true);
    expect(values.at(-1)).toBe(1);
    expect(progress.map((p) => p.stage).filter((s, i, a) => s !== a[i - 1])).toEqual([
      "versions",
      "stats-before",
      "listing",
      "files",
      "reread",
      "stats-after",
    ]);
  });

  it("stops without reading anything when the console doesn't answer", async () => {
    const { fake, dump } = await run({ silent: true });
    expect(dump.error).toEqual({ stage: "versions", message: "no reply to a ping" });
    expect(dump.files.size).toBe(0);
    expect(fake.reads).toEqual([]);
  });

  it("goes on without the versions when the bootloader doesn't answer them", async () => {
    const { dump } = await run({ noInfo: true });
    expect(dump.error).toBeNull();
    expect(dump.info).toEqual({ version: null, "version-2": null, serial: null });
    expect(dump.files.size).toBe(4);
  });

  it("reads a file cut short again after a pause, the progress still only moving forward", async () => {
    const { fake, dump, progress, waits } = await run({ short: { "os.ldr": 4 } });
    expect(dump.error).toBeNull();
    expect(fake.violations).toEqual([]);
    expect(dump.files.get("os.ldr")).toEqual(ldr);
    expect(fake.reads.filter((n) => n === "os.ldr")).toHaveLength(6);
    expect(waits).toEqual([1000, 2000, 3000, 10000]);
    expect(dump.log.some((l) => /os\.ldr: \d+ of 5000 bytes, then silence: reading it again in 1 s/.test(l))).toBe(
      true,
    );
    const values = progress.map((p) => p.value);
    expect(values.every((v, i) => i === 0 || v >= values[i - 1])).toBe(true);
  });

  it("stops after 5 tries, then goes on from the file it stopped on", async () => {
    const stopped = await run({ short: { "user/projects/project01.opz": 5 } });
    expect(stopped.dump.error).toEqual({
      stage: "files",
      message: expect.stringMatching(/^user\/projects\/project01\.opz: \d+ of 3000 bytes, then silence \(5 tries\)$/),
    });
    expect([...stopped.dump.files.keys()]).toEqual(["os.crc32", "os.ldr", "tmp/system.log"]);
    const fileStart = stopped.progress.find((p) => p.file === "user/projects/project01.opz")?.value ?? 1;

    const went = await run({}, stopped.dump);
    expect(went.dump.error).toBeNull();
    expect(went.dump.resumed).toBe(1);
    expect(went.fake.violations).toEqual([]);
    expect(went.fake.reads).toEqual(["user/projects/project01.opz", "os.crc32", "os.ldr"]);
    expect([...went.dump.files.keys()]).toEqual([...stopped.dump.files.keys(), "user/projects/project01.opz"]);
    expect(went.dump.rereadIdentical).toBe(true);
    expect([went.dump.pageWritesBefore, went.dump.pageWritesAfter]).toEqual([163, 163]);
    expect(went.dump.log.some((l) => l.startsWith("GOING ON after: user/projects/project01.opz"))).toBe(true);
    expect(went.progress[0].value).toBeCloseTo(fileStart);
    const values = went.progress.map((p) => p.value);
    expect(values.every((v, i) => i === 0 || v >= values[i - 1])).toBe(true);
    expect(went.progress.at(-1)?.value).toBe(1);
    expect(stopped.dump.files.size).toBe(3);
  });

  it("keeps the files read before a short read, and says where it stopped", async () => {
    const { dump } = await run({ stallAfter: 6000 });
    expect(dump.error?.stage).toBe("files");
    expect(dump.error?.message).toMatch(/then silence/);
    expect(dump.files.has("os.crc32")).toBe(true);
    expect(dump.statsAfter).toBeNull();
  });

  it("refuses OS files that contradict each other", async () => {
    const { dump } = await run({ corrupt: { "os.ldr": new Uint8Array(ldr.length) } });
    expect(dump.error).toMatchObject({ stage: "files" });
    expect(dump.files.size).toBe(2);
  });
});

describe("fullDumpZip", () => {
  it("lays the dump out in one folder named like the zip, with dump.json", async () => {
    const { dump } = await run();
    const createdAt = new Date(2026, 11, 11, 14, 23);
    const { name, zip, manifest } = await fullDumpZip(dump, { createdAt, tool: "test" });
    expect(name).toBe("opz-dump-2026-12-11-1423");
    expect(dumpName(createdAt)).toBe(name);
    const entries = unzipSync(zip);
    expect(Object.keys(entries).sort()).toEqual(
      [
        "dump.json",
        "files/os.crc32",
        "files/os.ldr",
        "files/tmp/system.log",
        "files/user/projects/project01.opz",
        "listing.txt",
        "log.txt",
        "reread/os.crc32",
        "reread/os.ldr",
        "serial.txt",
        "stats-after.txt",
        "stats-before.txt",
        "version-2.txt",
        "version.txt",
      ].map((p) => `${name}/${p}`),
    );
    expect(entries[`${name}/files/os.ldr`]).toEqual(ldr);
    const json = JSON.parse(new TextDecoder().decode(entries[`${name}/dump.json`]));
    expect(json).toEqual(JSON.parse(JSON.stringify(manifest)));
    expect(json).toMatchObject({
      version: "9.9.9-test",
      known: true,
      complete: true,
      checks: { rereadIdentical: true, pageWrites: { before: 163, after: 163, unchanged: true } },
      maxName: 48,
    });
    expect(json.files).toHaveLength(4);
    expect(json.files[1]).toEqual({
      path: "files/os.ldr",
      size: ldr.length,
      crc32: crc32(ldr).toString(16).padStart(8, "0"),
      sha256: await sha256Hex(ldr),
      devicePath: "/yaffs2/os.ldr",
    });
    expect(json.info).toEqual({
      version: "bootloader version: 9.9.9",
      "version-2": "os version: 9.9.8",
      serial: "unit: FAKE0001",
    });
  });

  it("records where an incomplete dump stopped", async () => {
    const { dump } = await run({ stallAfter: 6000 });
    const { manifest } = await fullDumpZip(dump, { createdAt: new Date(), tool: "test" });
    expect(manifest.complete).toBe(false);
    expect(manifest.error?.stage).toBe("files");
  });
});
