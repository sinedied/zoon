import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FakeOpz, Opz, VirtualClock } from "@zoon/core";
import { FakeConsole } from "@zoon/core/firmware/fake-console.ts";
import type { KnownOs } from "@zoon/core/firmware/known.ts";
import { STAGED_UPLOADS, TEST_UPLOADS, uploadedNames } from "@zoon/core/firmware/protocol.ts";
import { afterAll, describe, expect, it } from "vitest";
import { runFirmware } from "../../src/commands/firmware.ts";
import { crc32 as crc32n, sha256Hex } from "../../src/firmware/hash.ts";
import { FIXED_STAMP, listFiles, readJson, removeScratch, scratchDir, testContext } from "./helpers.ts";

const scratch = scratchDir("engines");
afterAll(() => removeScratch(scratch));

const ldr = new Uint8Array(4000).map((_, i) => (i * 13) & 0xff);
const knownOs: KnownOs[] = [{ version: "9.9.9-test", size: ldr.length, crc32: crc32n(ldr), sha256: sha256Hex(ldr) }];

const registry = (engines: string[]) =>
  JSON.stringify(
    {
      engines: engines.map((name, i) => ({ memoryslot: 27 + i, path: `engines/${name}.engine`, version: 1 })),
      plugs: engines.map((name, i) => ({
        engine: `engines/${name}.engine`,
        flags: 0,
        id: 10 + i,
        samples: "",
        version: 1,
      })),
    },
    null,
    4,
  );
const slots = JSON.stringify({ tracks: [{ index: 0, packs: [{ id: 10, slot: 1 }] }] });

function unit(): Record<string, Uint8Array | string> {
  return {
    "os.ldr": ldr,
    "os.crc32": String(crc32n(ldr)),
    "system/content/engines/analoga.engine": "a",
    "system/content/engines/mystery.engine": "m",
    "system/content/settings/plugs.json": registry(["analoga", "mystery"]),
    "system/content/settings/slotConfiguration.json": slots,
    "user/engines/analoga.engine": "a",
    "user/engines/mystery.engine": "m",
    "user/settings/plugs.json": registry(["analoga", "mystery"]),
    "user/settings/slotConfiguration.json": slots,
  };
}

const info = { 7: "serial:FAKE0001;hardware_revision:6\n" };
let runs = 0;

async function run(args: string[], link: FakeConsole | null, opz?: Opz) {
  const dumpRoot = join(scratch, `dump-${++runs}`);
  const ctx = testContext({ dumpRoot, link: link ?? undefined, knownOs, opz });
  const code = await runFirmware(args, ctx);
  return { code, ctx, dumpRoot, out: ctx.io.lines.join("\n"), err: ctx.io.errors.join("\n") };
}

describe("firmware check, stage and clean", () => {
  it("checks, stages and cleans an unofficial engine, keeping every file it changes", async () => {
    const checked = await run(["check"], new FakeConsole({ files: unit(), info }));
    expect(checked.err).toBe("");
    expect(checked.code).toBe(0);
    expect(checked.out).toMatch(
      /unofficial engines: 1\n {2}mystery {10}files in system, user; system registry, slot 28/,
    );
    expect(checked.out).toMatch(/system\/content\/ holds unofficial engines/);
    const dir = join(checked.dumpRoot, "9.9.9-test", "engines", FIXED_STAMP);
    expect(listFiles(dir)).toEqual(
      expect.arrayContaining(["check.json", "plan.json", "listing.txt", "files/user/settings/plugs.json"]),
    );
    expect(readJson(join(dir, "check.json"))).toMatchObject({
      serial: "FAKE0001",
      os: "9.9.9-test",
      systemClean: false,
    });

    const clock = new VirtualClock();
    const fakeOpz = new FakeOpz(
      { files: { "settings/plugs.json": new TextEncoder().encode(unit()["user/settings/plugs.json"] as string) } },
      { clock, identity: { serial: "FAKE0001", firmware: "1.2.45+" } },
    );
    const staged = await run(["stage", dir], null, new Opz(fakeOpz.transport()));
    expect(staged.err).toBe("");
    expect(staged.code).toBe(0);
    const plan = readJson(join(dir, "plan.json")) as { edits: Array<{ registry: "system" | "user" }> };
    const files = unit();
    for (const e of plan.edits) {
      const data = fakeOpz.files.get(STAGED_UPLOADS[e.registry])!;
      const names = uploadedNames(STAGED_UPLOADS[e.registry]);
      files[names.file] = data;
      files[names.inbox] = data;
    }

    const refused = await run(["clean", dir], new FakeConsole({ files, info }));
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/aren't proven .*\nAdd --experimental/);
    expect(refused.ctx.portOpened()).toBe(false);

    const dry = await run(["clean", dir, "--dry-run"], null);
    expect(dry.code).toBe(0);
    expect(dry.out).toMatch(/c0 01 37 .*\n.*c0 01 37/);
    expect(dry.out).toMatch(/delete \/yaffs2\/user\/engines\/mystery.engine/);

    const fake = new FakeConsole({ files, info });
    const cleaned = await run(["clean", dir, "--experimental"], fake);
    expect(cleaned.code).toBe(0);
    expect(fake.violations).toEqual([]);
    expect(fake.file("user/engines/mystery.engine")).toBeUndefined();
    expect(new TextDecoder().decode(fake.file("user/settings/plugs.json"))).toBe(registry(["analoga"]));
    const out = join(dir, `clean-${FIXED_STAMP}`);
    expect(listFiles(out)).toEqual(
      expect.arrayContaining(["backups/user/engines/mystery.engine", "backups/user/settings/plugs.json", "clean.json"]),
    );
    expect(readFileSync(join(out, "backups/user/settings/plugs.json"), "utf8")).toBe(registry(["analoga", "mystery"]));
  });

  it("runs the rename test on the staged test files", async () => {
    const files: Record<string, string> = {};
    const clock = new VirtualClock();
    const fakeOpz = new FakeOpz(undefined, { clock });
    expect((await run(["stage", "--test"], null, new Opz(fakeOpz.transport()))).code).toBe(0);
    for (const upload of Object.values(TEST_UPLOADS)) {
      const data = new TextDecoder().decode(fakeOpz.files.get(upload));
      files[uploadedNames(upload).file] = data;
      files[uploadedNames(upload).inbox] = data;
    }
    const fake = new FakeConsole({ files });
    const r = await run(["rename-test"], fake);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/rename replaces an existing file: true\ndelete removed every test file: true/);
    expect(fake.listing()).toBe("\n");
  });
});
