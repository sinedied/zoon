import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FakeConsole, type FakeOptions } from "@zoon/core/firmware/fake-console.ts";
import { KNOWN_OS, type KnownOs } from "@zoon/core/firmware/known.ts";
import { FRAMES, frameKey, INFO, LIST, PING, READ, readFrame, STATS } from "@zoon/core/firmware/protocol.ts";
import { afterAll, describe, expect, it } from "vitest";
import { runFirmware } from "../../src/commands/firmware.ts";
import { crc32, sha256Hex } from "../../src/firmware/hash.ts";
import { FIXED_STAMP, listFiles, readJson, removeScratch, scratchDir, testContext } from "./helpers.ts";

const scratch = scratchDir("read");
afterAll(() => removeScratch(scratch));

const ldr = randomBytes(6000);
const crcText = String(crc32(ldr));
const knownOs: KnownOs[] = [{ version: "9.9.9-test", size: ldr.length, crc32: crc32(ldr), sha256: sha256Hex(ldr) }];
const osFiles = { "os.ldr": ldr, "os.crc32": crcText };

let runs = 0;
async function run(args: string[], fake: FakeConsole | null, known: readonly KnownOs[] = knownOs) {
  const dumpRoot = join(scratch, `dump-${++runs}`);
  const ctx = testContext({ dumpRoot, link: fake ?? undefined, knownOs: known });
  const code = await runFirmware(args, ctx);
  return {
    code,
    ctx,
    dumpRoot,
    saved: listFiles(dumpRoot),
    out: ctx.io.lines.join("\n"),
    err: ctx.io.errors.join("\n"),
  };
}

function fake(options: FakeOptions = {}) {
  return new FakeConsole({ files: osFiles, ...options });
}

function allowedOrRead(opz: FakeConsole, extra: string[] = []): void {
  const allowed = new Set([...FRAMES.map(([, f]) => frameKey(f)), ...extra.map((n) => frameKey(readFrame(n)))]);
  for (const f of opz.written) expect(allowed.has(frameKey(f)), frameKey(f)).toBe(true);
  expect(opz.violations).toEqual([]);
  expect(opz.formatted).toBe(false);
}

describe("firmware read (fake opz)", () => {
  it("reads os.crc32 then os.ldr, checks them and saves them with dump.json", async () => {
    const opz = fake();
    const r = await run(["read"], opz);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(opz.written.map(frameKey)).toEqual([PING, PING, READ["os.crc32"], READ["os.ldr"]].map(frameKey));
    allowedOrRead(opz);
    expect(opz.closed).toBe(true);
    const dir = `9.9.9-test/device/${FIXED_STAMP}`;
    expect(r.saved).toEqual([`${dir}/dump.json`, `${dir}/os.crc32`, `${dir}/os.ldr`]);
    expect(new Uint8Array(readFileSync(join(r.dumpRoot, dir, "os.ldr")))).toEqual(new Uint8Array(ldr));
    const dump = readJson(join(r.dumpRoot, dir, "dump.json"));
    expect(dump).toMatchObject({
      tool: "opz firmware read",
      version: "9.9.9-test",
      known: true,
      experimental: false,
      source: { kind: "OP-Z update-mode console", port: "/dev/fake-opz" },
    });
    expect(dump.files).toEqual([
      expect.objectContaining({ path: "os.crc32", devicePath: "/yaffs2/os.crc32", size: crcText.length }),
      expect.objectContaining({ path: "os.ldr", size: ldr.length, sha256: sha256Hex(ldr) }),
    ]);
    expect(r.out).toContain("<< LOG read /yaffs2/os.ldr");
    expect(r.out).toContain("9.9.9-test (size, CRC-32 and SHA-256) -> MATCH");
  });

  it("copes with log frames, line noise and foreign frames in between, and 1-byte chunks", async () => {
    const opz = fake({ garbage: true, chunk: 1 });
    const r = await run(["read"], opz);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/ignored frame r=0x02 type=0x20/);
    expect(r.out).toMatch(/ignored frame r=0x1e type=0x42/);
    expect(r.out).toContain("<< LOG done");
    allowedOrRead(opz);
  });

  it("saves an unknown but self-consistent OS under unknown/ and says so", async () => {
    const r = await run(["read"], fake(), KNOWN_OS);
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/NOT a known OS version/);
    expect(r.saved).toContain(`unknown/device/${FIXED_STAMP}/os.ldr`);
    expect(readJson(join(r.dumpRoot, `unknown/device/${FIXED_STAMP}/dump.json`))).toMatchObject({
      version: "unknown",
      known: false,
    });
  });

  it("saves nothing when os.ldr does not match (damaged read)", async () => {
    const damaged = Uint8Array.from(ldr);
    damaged[100] ^= 0x01;
    const r = await run(["read"], fake({ corrupt: { "os.ldr": damaged } }));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/os\.ldr is DIFFERENT.*nothing saved/);
    expect(r.saved).toEqual([]);
    const unknownToo = await run(["read"], fake({ corrupt: { "os.ldr": damaged } }), KNOWN_OS);
    expect(unknownToo.code).toBe(1);
    expect(unknownToo.err).toMatch(/CRC-32 is \d+ but os\.crc32 says/);
    expect(unknownToo.saved).toEqual([]);
  });

  it("saves nothing on a short read", async () => {
    const opz = fake({ stallAfter: 7 + 7 + 200 + 3000 });
    const r = await run(["read", "os.ldr"], opz);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/short read, \d+ of 6000 bytes/);
    expect(r.saved).toEqual([]);
  });

  it("reports a missing file (the bootloader stays silent) and saves nothing", async () => {
    const opz = new FakeConsole({ files: { "os.crc32": crcText } });
    const r = await run(["read"], opz);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/os\.ldr: no reply in 5 s: the file is missing/);
    expect(r.saved).toEqual([]);
    allowedOrRead(opz);
  });

  it("sends nothing after the pings when the console does not answer", async () => {
    const opz = fake({ silent: true });
    const r = await run(["read"], opz);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/no PONG/);
    expect(opz.written.map(frameKey)).toEqual([frameKey(PING), frameKey(PING)]);
  });

  it("reads one file: os.crc32 alone, os.ldr alone", async () => {
    const a = await run(["read", "os.crc32"], fake());
    expect(a.code).toBe(0);
    expect(a.saved).toEqual([
      `9.9.9-test/device/${FIXED_STAMP}/dump.json`,
      `9.9.9-test/device/${FIXED_STAMP}/os.crc32`,
    ]);
    const b = await run(["read", "os.ldr"], fake(), KNOWN_OS);
    expect(b.code).toBe(0);
    expect(b.out).toContain("not cross-checked with os.crc32");
    expect(b.saved).toContain(`unknown/device/${FIXED_STAMP}/os.ldr`);
  });

  it("--dry-run and frames open no port and print the exact frames", async () => {
    const r = await run(["read", "--dry-run"], null);
    expect(r.code).toBe(0);
    expect(r.ctx.portOpened()).toBe(false);
    const sent = r.ctx.io.lines.filter((l) => l.startsWith("  >> ")).map((l) => l.slice(5));
    expect(sent).toEqual([PING, PING, READ["os.crc32"], READ["os.ldr"]].map(frameKey));
    expect(r.saved).toEqual([]);

    const f = await run(["frames"], null);
    expect(f.code).toBe(0);
    for (const [, frame] of FRAMES) expect(f.out).toContain(frameKey(frame));

    for (const sub of ["list", "stats", "info", "ping"]) {
      const d = await run([sub, "--dry-run"], null);
      expect(d.code, sub).toBe(0);
      expect(d.ctx.portOpened()).toBe(false);
    }
  });

  it("list and stats save their text", async () => {
    const l = await run(["list"], fake());
    expect(l.code).toBe(0);
    expect(l.out).toContain("/yaffs2/os.ldr: 6000");
    expect(l.out).toContain("2 names pass the --experimental-all checks");
    expect(l.saved).toEqual([`console/${FIXED_STAMP}/listing.txt`]);
    const s = await run(["stats"], fake());
    expect(s.code).toBe(0);
    expect(s.out).toContain("n_page_writes 163");
    expect(s.saved).toEqual([`console/${FIXED_STAMP}/stats.txt`]);
  });

  it("info reads the versions and the serial between two statistics reads", async () => {
    const opz = fake();
    const r = await run(["info"], opz);
    expect(r.code).toBe(0);
    allowedOrRead(opz);
    expect(opz.written.map(frameKey)).toEqual([PING, PING, STATS, ...INFO.map((i) => i.frame), STATS].map(frameKey));
    expect(r.out).toContain("  | bootloader version: 9.9.9");
    expect(r.out).toContain("  | unit: FAKE0001");
    expect(r.out).toContain("n_page_writes 163 before, 163 after: nothing written");
    const dir = `console/${FIXED_STAMP}`;
    expect(r.saved).toEqual(
      ["serial.txt", "stats-after.txt", "stats-before.txt", "version-2.txt", "version.txt"].map((f) => `${dir}/${f}`),
    );
    expect(readFileSync(join(r.dumpRoot, dir, "serial.txt"), "utf8")).toBe("unit: FAKE0001\n");

    const none = await run(["info"], fake({ noInfo: true }));
    expect(none.code).toBe(0);
    expect(none.out.match(/ {2}no reply/g)).toHaveLength(3);
  });
});

describe("firmware read --experimental-all (fake opz)", () => {
  const extra = {
    "system/config.json": '{"a":1}',
    "tmp/system.log": "boot\n",
    "user/samplepacks/1-kick/this name is far too long.aif": randomBytes(100),
    "weird:name.txt": "x",
    "brace}name.txt": "y",
    "empty.bin": new Uint8Array(0),
  };

  it("reads every listed file whose name passes, skips and reports the others, and marks it experimental", async () => {
    const opz = new FakeConsole({ files: { ...osFiles, ...extra }, garbage: true });
    const r = await run(["read", "--experimental-all"], opz);
    expect(r.err).toContain("EXPERIMENTAL");
    expect(r.code).toBe(0);
    expect(opz.reads).toEqual(["os.crc32", "os.ldr", "empty.bin", "system/config.json", "tmp/system.log"]);
    allowedOrRead(opz, ["empty.bin", "system/config.json", "tmp/system.log"]);
    expect(opz.written.map(frameKey).slice(0, 3)).toEqual([PING, PING, LIST].map(frameKey));
    expect(r.out).toMatch(/skip "\/yaffs2\/user\/samplepacks.*longer than 48 bytes/);
    expect(r.out).toMatch(/skip "\/yaffs2\/weird:name\.txt": a character/);
    expect(r.out).toMatch(/skip "\/yaffs2\/brace}name\.txt": a character/);

    const dir = `9.9.9-test/device/${FIXED_STAMP}`;
    expect(r.saved).toEqual(
      [
        "dump.json",
        "files/empty.bin",
        "files/os.crc32",
        "files/os.ldr",
        "files/system/config.json",
        "files/tmp/system.log",
        "listing.txt",
      ].map((f) => `${dir}/${f}`),
    );
    const dump = readJson(join(r.dumpRoot, dir, "dump.json"));
    expect(dump).toMatchObject({
      tool: "opz firmware read --experimental-all",
      experimental: true,
      complete: true,
      version: "9.9.9-test",
      maxName: 48,
      listing: { path: "listing.txt", cut: false, files: 8, folders: 5 },
    });
    expect(dump.skipped).toHaveLength(3);
    expect((dump.files as Array<{ path: string }>).map((f) => f.path)).toEqual([
      "files/os.crc32",
      "files/os.ldr",
      "files/empty.bin",
      "files/system/config.json",
      "files/tmp/system.log",
    ]);
    expect(readFileSync(join(r.dumpRoot, dir, "files/system/config.json"), "utf8")).toBe('{"a":1}');
  });

  it("stops at the first error, keeping the listing and the files read before it", async () => {
    const opz = new FakeConsole({ files: { ...osFiles, "a.txt": "a", "c.txt": "c" }, ghosts: { "b.txt": 9 } });
    const r = await run(["read", "--experimental-all"], opz);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/b\.txt: no reply in 5 s/);
    expect(opz.reads).toEqual(["os.crc32", "os.ldr", "a.txt", "b.txt"]);
    const dir = `9.9.9-test/device/${FIXED_STAMP}`;
    expect(r.saved).toEqual(
      ["dump.json", "files/a.txt", "files/os.crc32", "files/os.ldr", "listing.txt"].map((f) => `${dir}/${f}`),
    );
    const dump = readJson(join(r.dumpRoot, dir, "dump.json"));
    expect(dump).toMatchObject({ experimental: true, complete: false, error: expect.stringContaining("b.txt") });
  });

  it("stops before saving any file when the OS files disagree, keeping the listing", async () => {
    const opz = new FakeConsole({ files: { ...osFiles, "os.crc32": "12345", "a.txt": "a" } });
    const r = await run(["read", "--experimental-all"], opz, KNOWN_OS);
    expect(r.code).toBe(1);
    expect(opz.reads).toEqual(["os.crc32", "os.ldr"]);
    expect(r.saved).toEqual([`unknown/device/${FIXED_STAMP}/dump.json`, `unknown/device/${FIXED_STAMP}/listing.txt`]);
  });

  it("stops when a read's size differs from the listing", async () => {
    const opz = new FakeConsole({
      files: osFiles,
      listingText: `/yaffs2/os.crc32: ${crcText.length} \n/yaffs2/os.ldr: 6000 \n/yaffs2/x.bin: 5 \n`,
    });
    const r = await run(["read", "--experimental-all"], opz);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/x\.bin: no reply/);
    const sized = new FakeConsole({
      files: { ...osFiles, "x.bin": "123" },
      listingText: `/yaffs2/os.crc32: ${crcText.length} \n/yaffs2/os.ldr: 6000 \n/yaffs2/x.bin: 5 \n`,
    });
    const s = await run(["read", "--experimental-all"], sized);
    expect(s.code).toBe(1);
    expect(s.err).toMatch(/x\.bin: 3 bytes, the listing says 5/);
  });

  it("dry run: ping, ping, list, and no read frame", async () => {
    const r = await run(["read", "--experimental-all", "--dry-run"], null);
    expect(r.code).toBe(0);
    expect(r.ctx.portOpened()).toBe(false);
    const sent = r.ctx.io.lines.filter((l) => l.startsWith("  >> ")).map((l) => l.slice(5));
    expect(sent).toEqual([PING, PING, LIST].map(frameKey));
  });
});
