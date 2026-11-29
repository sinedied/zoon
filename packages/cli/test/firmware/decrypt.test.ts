import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import firmware, { runFirmware } from "../../src/commands/firmware.ts";
import { REPO_ROOT } from "../../src/firmware/context.ts";
import type { KnownPackage } from "../../src/firmware/known.ts";
import { ZIP_AT } from "../../src/firmware/package.ts";
import {
  buildZip,
  FIXED_NOW,
  listFiles,
  makePackage,
  readJson,
  removeScratch,
  scratchDir,
  testContext,
} from "./helpers.ts";

const OS_IMAGE = "firmware/blackfin/bin/opz.ldr";
const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

const scratch = scratchDir("decrypt");
afterAll(() => removeScratch(scratch));

const key = randomBytes(32);
const keyHex = Buffer.from(key).toString("hex");
const os = randomBytes(5000);
const files = {
  [OS_IMAGE]: os,
  "firmware/blackfin/bin/opz.crc32": "123\n",
  "firmware/versions.txt": "test 0.0.1\n",
  "firmware/blackfin/system/content/readme.txt": "x".repeat(5000),
};
const zip = buildZip(files);
const pkg = makePackage(zip, key, "firmware_bin_only_with_bootloader.zip");
const pkgPath = join(scratch, "z_firmware_test.zfw");
const keyPath = join(scratch, "test-key.txt");
const rawKeyPath = join(scratch, "test-key.bin");
const known: KnownPackage[] = [
  { version: "0.0.1-test", name: "z_firmware_test.zfw", size: pkg.length, sha256: sha(pkg), osSha256: sha(os) },
];

beforeAll(() => {
  writeFileSync(pkgPath, pkg);
  writeFileSync(keyPath, `${keyHex}\n`);
  writeFileSync(rawKeyPath, key);
});

function context(dumpName: string, knownPackages: readonly KnownPackage[] = known) {
  return testContext({ dumpRoot: join(scratch, dumpName), knownPackages });
}

describe("firmware decrypt", () => {
  it("refuses an unknown package unless --allow-unknown, then says so loudly", async () => {
    const ctx = context("dump-unknown", []);
    expect(await runFirmware(["decrypt", pkgPath, "--key-file", keyPath], ctx)).toBe(1);
    expect(ctx.io.errors.join("\n")).toMatch(/not a known package.*--allow-unknown/);
    expect(listFiles(ctx.dumpRoot)).toEqual([]);

    const out = join(scratch, "out-unknown");
    const ctx2 = context("dump-unknown", []);
    expect(await runFirmware(["decrypt", pkgPath, "--key-file", keyPath, "--allow-unknown", "--out", out], ctx2)).toBe(
      0,
    );
    expect(ctx2.io.errors.join("\n")).toMatch(/NOT a known OP-Z firmware package/);
    expect(ctx2.io.text()).toContain("OS image's SHA-256 is not checked");
    expect(listFiles(out)).toEqual([
      "dump.json",
      "files/firmware/blackfin/bin/opz.crc32",
      "files/firmware/blackfin/bin/opz.ldr",
      "files/firmware/blackfin/system/content/readme.txt",
      "files/firmware/versions.txt",
      "z_firmware_test.zip",
    ]);
    expect(new Uint8Array(readFileSync(join(out, "z_firmware_test.zip")))).toEqual(zip);
    expect(new Uint8Array(readFileSync(join(out, "files", OS_IMAGE)))).toEqual(new Uint8Array(os));
    const dump = readJson(join(out, "dump.json"));
    expect(dump.version).toBe("unknown");
    expect(dump.known).toBe(false);
  });

  it("decrypts a known package into dev/firmware-dump/<version>/zfw/ with dump.json", async () => {
    const ctx = context("dump-known");
    expect(await runFirmware(["decrypt", pkgPath, "--key-file", rawKeyPath], ctx)).toBe(0);
    const text = ctx.io.text();
    expect(text).toContain("OP-Z firmware 0.0.1-test");
    expect(text).toContain("name field: firmware_bin_only_with_bootloader.zip");
    expect(text).toContain("4 files");
    expect(text).toContain(`${OS_IMAGE}: 5000 bytes, SHA-256 matches 0.0.1-test`);
    const dir = join(ctx.dumpRoot, "0.0.1-test", "zfw");
    const dump = readJson(join(dir, "dump.json"));
    expect(dump).toMatchObject({
      tool: "opz firmware decrypt",
      createdAt: FIXED_NOW.toISOString(),
      source: { name: "z_firmware_test.zfw", size: pkg.length, sha256: sha(pkg) },
      version: "0.0.1-test",
      known: true,
      zip: { path: "z_firmware_test.zip", size: zip.length, sha256: sha(zip) },
    });
    const listed = dump.files as Array<{ path: string; size: number; sha256: string; crc32: string }>;
    expect(listed.map((f) => f.path).sort()).toEqual(
      Object.keys(files)
        .map((n) => `files/${n}`)
        .sort(),
    );
    for (const f of listed) {
      const data = readFileSync(join(dir, f.path));
      expect(f.size).toBe(data.length);
      expect(f.sha256).toBe(sha(data));
      expect(f.crc32).toMatch(/^[0-9a-f]{8}$/);
    }

    expect(await runFirmware(["decrypt", pkgPath, "--key-file", rawKeyPath], ctx)).toBe(1);
    expect(ctx.io.errors.join("\n")).toMatch(/exists; pass --force/);
    expect(await runFirmware(["decrypt", pkgPath, "--key-file", rawKeyPath, "--force"], ctx)).toBe(0);
  });

  it("--info needs no key; --check decrypts and checks but writes nothing", async () => {
    const ctx = context("dump-check");
    expect(await runFirmware(["decrypt", pkgPath, "--info"], ctx)).toBe(0);
    expect(ctx.io.text()).toMatch(/IV at 0x70: [0-9a-f]{32}/);
    expect(ctx.io.text()).toContain(`ZIP: ${zip.length} bytes from 0x400`);
    expect(await runFirmware(["decrypt", pkgPath, "--key-file", keyPath, "--check"], ctx)).toBe(0);
    expect(ctx.io.text()).toContain("check only: nothing written");
    expect(existsSync(ctx.dumpRoot)).toBe(false);
    expect(await runFirmware(["decrypt", pkgPath, "--check"], ctx)).toBe(1);
    expect(ctx.io.errors.join("\n")).toContain("--key-file is needed");
  });

  it("stops at a tampered package: its hash, then (with --allow-unknown) the CRC-32", async () => {
    const stored = buildZip(files, 0);
    const good = makePackage(stored, key);
    const tampered = Uint8Array.from(good);
    tampered[ZIP_AT + Buffer.from(stored).indexOf(Buffer.from(os)) + 1000] ^= 0x01;
    const path = join(scratch, "tampered.zfw");
    writeFileSync(path, tampered);
    const table: KnownPackage[] = [{ ...known[0], size: good.length, sha256: sha(good) }];

    const ctx = context("dump-tampered", table);
    expect(await runFirmware(["decrypt", path, "--key-file", keyPath, "--check"], ctx)).toBe(1);
    expect(ctx.io.errors.join("\n")).toMatch(/not a known package/);
    expect(await runFirmware(["decrypt", path, "--key-file", keyPath, "--check", "--allow-unknown"], ctx)).toBe(1);
    expect(ctx.io.errors.join("\n")).toMatch(/CRC-32 [0-9a-f]{8} does not match/);
  });

  it("stops when a known version's opz.ldr has another SHA-256, or is missing", async () => {
    const wrongOs: KnownPackage[] = [{ ...known[0], osSha256: sha(new Uint8Array(1)) }];
    const ctx = context("dump-os", wrongOs);
    expect(await runFirmware(["decrypt", pkgPath, "--key-file", keyPath], ctx)).toBe(1);
    expect(ctx.io.errors.join("\n")).toMatch(/opz\.ldr has SHA-256 [0-9a-f]{64}, 0\.0\.1-test's is/);
    expect(existsSync(ctx.dumpRoot)).toBe(false);

    const noOs = makePackage(buildZip({ "firmware/versions.txt": "x" }), key);
    const path = join(scratch, "no-os.zfw");
    writeFileSync(path, noOs);
    const ctx2 = context("dump-os", [{ ...known[0], size: noOs.length, sha256: sha(noOs) }]);
    expect(await runFirmware(["decrypt", path, "--key-file", keyPath, "--check"], ctx2)).toBe(1);
    expect(ctx2.io.errors.join("\n")).toContain("missing from the ZIP");
  });

  it("refuses a wrong key", async () => {
    const wrong = join(scratch, "wrong-key.bin");
    writeFileSync(wrong, randomBytes(32));
    const ctx = context("dump-wrong");
    expect(await runFirmware(["decrypt", pkgPath, "--key-file", wrong, "--check"], ctx)).toBe(1);
    expect(ctx.io.errors.join("\n")).toContain("wrong key");
  });

  it("refuses an output folder git would track, before decrypting", async () => {
    for (const out of [
      join(REPO_ROOT, "dev", "cli", "src", "fw-out"),
      join(REPO_ROOT, "dev", "firmware-dump"),
      REPO_ROOT,
    ]) {
      const ctx = context("dump-refused");
      expect(await runFirmware(["decrypt", pkgPath, "--key-file", keyPath, "--out", out], ctx), out).toBe(1);
      expect(ctx.io.errors.join("\n")).toMatch(/would be tracked by git|root of the git checkout/);
      expect(ctx.io.text()).not.toContain("decrypted:");
    }
    expect(existsSync(join(REPO_ROOT, "dev", "cli", "src", "fw-out"))).toBe(false);
  });

  it("rejects bad arguments without echoing them", async () => {
    const ctx = context("dump-args");
    expect(await runFirmware(["decrypt", pkgPath, keyHex, "--key-file", keyPath], ctx)).toBe(2);
    expect(await runFirmware(["decrypt", pkgPath, "--info", "--check"], ctx)).toBe(2);
    expect(await runFirmware(["decrypt", pkgPath, "--check", "--out", join(scratch, "x")], ctx)).toBe(2);
    expect(await runFirmware(["decrypt", pkgPath, `--key=${keyHex}`], ctx)).toBe(2);
    expect(ctx.io.text()).not.toContain(keyHex);
  });
});

describe("the key never appears in output", () => {
  const captured: string[] = [];
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function capture() {
    const grab = (chunk: string | Uint8Array) => {
      captured.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("latin1"));
      return true;
    };
    vi.spyOn(process.stdout, "write").mockImplementation(grab);
    vi.spyOn(process.stderr, "write").mockImplementation(grab);
  }

  it("on stdout, stderr or in any written file, through the real command", async () => {
    capture();
    const out = join(scratch, "out-real");
    const wrong = join(scratch, "wrong-key-2.bin");
    writeFileSync(wrong, randomBytes(32));
    const runs: string[][] = [
      ["decrypt", pkgPath, "--key-file", keyPath, "--allow-unknown", "--out", out],
      ["decrypt", pkgPath, "--key-file", rawKeyPath, "--allow-unknown", "--check"],
      ["decrypt", pkgPath, "--key-file", wrong, "--allow-unknown", "--check"],
      ["decrypt", pkgPath, "--key-file", keyHex, "--allow-unknown", "--check"],
      ["decrypt", keyHex, "--key-file", keyPath, "--allow-unknown", "--check"],
      ["decrypt", pkgPath, keyHex],
      ["decrypt", pkgPath, "--info", "--key-file", keyPath],
    ];
    const codes: number[] = [];
    for (const args of runs) codes.push(await firmware.run(args));
    vi.restoreAllMocks();
    expect(codes).toEqual([0, 0, 1, 1, 1, 2, 0]);

    const all = captured.join("");
    expect(all.length).toBeGreaterThan(0);
    for (const form of [keyHex, keyHex.toUpperCase(), Buffer.from(key).toString("base64"), keyHex.slice(8, 40)]) {
      expect(all).not.toContain(form);
    }
    expect(Buffer.from(all, "latin1").includes(Buffer.from(key))).toBe(false);
    for (const file of listFiles(out)) {
      const data = readFileSync(join(out, file));
      expect(data.includes(Buffer.from(key)), file).toBe(false);
      expect(data.toString("latin1").toLowerCase(), file).not.toContain(keyHex);
    }
  });
});
