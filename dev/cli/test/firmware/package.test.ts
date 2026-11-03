import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32 as zlibCrc32 } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { FirmwareError } from "../../src/firmware/errors.ts";
import { crc32, sha256Hex } from "../../src/firmware/hash.ts";
import { cbcDecrypt, decryptPackage, parseHeader, readKey, ZIP_AT } from "../../src/firmware/package.ts";
import { readZipDirectory, unpackZip } from "../../src/firmware/zip.ts";
import { buildZip, bytes, cbcEncrypt, makePackage, removeScratch, scratchDir } from "./helpers.ts";

// NIST SP 800-38A, F.2.5 (CBC-AES256.Encrypt) and F.2.6 (CBC-AES256.Decrypt).
const NIST_KEY = bytes("603deb1015ca71be2b73aef0857d77811f352c073b6108d72d9810a30914dff4");
const NIST_IV = bytes("000102030405060708090a0b0c0d0e0f");
const NIST_PLAIN = bytes(`6bc1bee22e409f96e93d7e117393172a ae2d8a571e03ac9c9eb76fac45af8e51
  30c81c46a35ce411e5fbc1191a0a52ef f69f2445df4f9b17ad2b417be66c3710`);
const NIST_CIPHER = bytes(`f58c4c04d6e5f1ba779eabfb5f7bfbd6 9cfc4e967edb808d679f777bc6702c7d
  39f23369a9d9bacfa530e26304231461 b2eb05e2c39be9fcda6c19078c6a9d1b`);

describe("AES-256-CBC known answers (NIST SP 800-38A)", () => {
  it("F.2.6: the decrypt path recovers the plaintext", () => {
    expect(cbcDecrypt(NIST_KEY, NIST_IV, NIST_CIPHER)).toEqual(NIST_PLAIN);
  });

  it("F.2.5: the test encryptor that builds synthetic packages gives the ciphertext", () => {
    expect(cbcEncrypt(NIST_KEY, NIST_IV, NIST_PLAIN)).toEqual(NIST_CIPHER);
  });

  it("F.2.6 block by block: each block decrypts with the previous ciphertext block as IV", () => {
    for (let i = 0; i < 4; i++) {
      const iv = i === 0 ? NIST_IV : NIST_CIPHER.subarray(16 * (i - 1), 16 * i);
      expect(cbcDecrypt(NIST_KEY, iv, NIST_CIPHER.subarray(16 * i, 16 * i + 16))).toEqual(
        NIST_PLAIN.subarray(16 * i, 16 * i + 16),
      );
    }
  });

  it("refuses bad sizes", () => {
    expect(() => cbcDecrypt(new Uint8Array(31), NIST_IV, NIST_CIPHER)).toThrow(FirmwareError);
    expect(() => cbcDecrypt(NIST_KEY, new Uint8Array(15), NIST_CIPHER)).toThrow(FirmwareError);
    expect(() => cbcDecrypt(NIST_KEY, NIST_IV, NIST_CIPHER.subarray(0, 15))).toThrow(FirmwareError);
  });
});

describe("crc32", () => {
  it("matches the check value and zlib", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0);
    const data = randomBytes(10_000);
    expect(crc32(data)).toBe(zlibCrc32(data));
  });
});

const OS_IMAGE = "firmware/blackfin/bin/opz.ldr";

function sampleZip(level: 0 | 6 = 6, os: Uint8Array = randomBytes(3000)): Uint8Array {
  return buildZip(
    {
      [OS_IMAGE]: os,
      "firmware/versions.txt": "test 0.0.1\n",
      "firmware/blackfin/system/content/readme.txt": "x".repeat(5000),
    },
    level,
  );
}

describe("the package format", () => {
  const key = randomBytes(32);

  it("decrypts a synthetic package: name field, ZIP and PKCS#7 padding", () => {
    const zip = sampleZip();
    const pkg = makePackage(zip, key, "firmware_bin_only_with_bootloader.zip");
    const header = parseHeader(pkg);
    expect(header.zipLength).toBe(zip.length);
    expect(header.padding).toBe(16 - (zip.length % 16));
    const d = decryptPackage(pkg, header, key);
    expect(d.nameField).toBe("firmware_bin_only_with_bootloader.zip");
    expect(d.zip).toEqual(zip);
    expect(d.paddingOk).toBe(true);
  });

  it("handles a ZIP of whole blocks (a full block of padding) and shows an odd name field safely", () => {
    let zip = sampleZip();
    zip = Uint8Array.from([...zip, ...new Uint8Array(-zip.length & 15)]);
    const pkg = makePackage(zip, key, "../\u00ffevil/zip");
    const d = decryptPackage(pkg, parseHeader(pkg), key);
    expect(d.zip).toEqual(zip);
    expect(d.nameField).not.toMatch(/[/\\]/);
    expect(parseHeader(pkg).padding).toBe(16);
  });

  it("refuses a wrong key", () => {
    const pkg = makePackage(sampleZip(), key);
    expect(() => decryptPackage(pkg, parseHeader(pkg), randomBytes(32))).toThrow(/not a ZIP/);
  });

  it("checks the header", () => {
    const pkg = makePackage(sampleZip(), key);
    expect(() => parseHeader(pkg.subarray(0, pkg.length - 1))).toThrow(/not a package/);
    expect(() => parseHeader(pkg.subarray(0, ZIP_AT))).toThrow(/not a package/);
    const bad = Uint8Array.from(pkg);
    new DataView(bad.buffer).setUint32(0x80, pkg.length, true);
    expect(() => parseHeader(bad)).toThrow(/length at 0x80/);
    new DataView(bad.buffer).setUint32(0x80, pkg.length - ZIP_AT - 17, true);
    expect(() => parseHeader(bad)).toThrow(/length at 0x80/);
  });
});

describe("key files", () => {
  const dir = scratchDir("keys");
  afterAll(() => removeScratch(dir));
  const key = randomBytes(32);

  it("read 32 raw bytes, or 64 hex digits on the first line", async () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "raw"), key);
    writeFileSync(join(dir, "text"), `${Buffer.from(key).toString("hex").toUpperCase()}\r\n\nnotes are ignored\n`);
    expect(await readKey(join(dir, "raw"))).toEqual(new Uint8Array(key));
    expect(await readKey(join(dir, "text"))).toEqual(new Uint8Array(key));
  });

  it("refuse anything else without naming the file or showing its content", async () => {
    const hexKey = Buffer.from(key).toString("hex");
    writeFileSync(join(dir, "short"), `${hexKey.slice(0, -2)}\n`);
    writeFileSync(join(dir, "big"), randomBytes(5000));
    for (const name of ["short", "big", "missing"]) {
      const e = await readKey(join(dir, name)).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(FirmwareError);
      const message = (e as Error).message;
      expect(message).toMatch(/^--key-file: /);
      expect(message).not.toContain(dir);
      expect(message).not.toContain(hexKey.slice(0, 16));
    }
    const typedKey = await readKey(hexKey).catch((x: unknown) => x);
    expect((typedKey as Error).message).not.toContain(hexKey);
  });
});

describe("the ZIP checks", () => {
  it("unpack every entry and check its CRC-32 and size", () => {
    for (const level of [0, 6] as const) {
      const os = randomBytes(3000);
      const { files, directories } = unpackZip(sampleZip(level, os));
      expect(files.map((f) => f.name).sort()).toEqual([
        "firmware/blackfin/bin/opz.ldr",
        "firmware/blackfin/system/content/readme.txt",
        "firmware/versions.txt",
      ]);
      expect(directories).toEqual([]);
      expect(sha256Hex(files.find((f) => f.name === OS_IMAGE)!.data)).toBe(sha256Hex(os));
    }
  });

  it("catch a damaged entry by its CRC-32 (fflate does not)", () => {
    const os = randomBytes(3000);
    const zip = sampleZip(0, os);
    const at = Buffer.from(zip).indexOf(Buffer.from(os)) + 1000;
    zip[at] ^= 0x01;
    expect(() => unpackZip(zip)).toThrow(/CRC-32/);
  });

  it("catch a stored CRC that does not match", () => {
    const zip = sampleZip(0);
    const dirEntries = readZipDirectory(zip);
    expect(dirEntries).toHaveLength(3);
    const cd = Buffer.from(zip).lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    zip[cd + 16] ^= 0xff;
    expect(() => unpackZip(zip)).toThrow(/CRC-32/);
  });

  it("refuse path traversal, absolute and odd names", () => {
    for (const name of ["../evil.txt", "a/../../evil.txt", "/etc/evil", "a\\b.txt", "C:/evil", "a//b", "./a"]) {
      expect(() => unpackZip(buildZip({ [name]: "x", "ok.txt": "y" })), name).toThrow(FirmwareError);
    }
    expect(() => unpackZip(buildZip({ "caf\u00e9.txt": "x" }))).toThrow(/printable ASCII/);
  });

  it("refuse duplicate names and a name that is both a file and a folder", () => {
    const zip = buildZip({ "aa.txt": "1", "ab.txt": "2" }, 0);
    const buf = Buffer.from(zip);
    for (let at = buf.indexOf("ab.txt"); at >= 0; at = buf.indexOf("ab.txt", at + 1)) zip[at + 1] = 0x61;
    expect(() => unpackZip(zip)).toThrow(/twice/);
    expect(() => unpackZip(buildZip({ a: "1", "a/b": "2" }))).toThrow(/file and a folder/);
  });

  it("refuse data that is not a ZIP", () => {
    expect(() => unpackZip(randomBytes(200))).toThrow(/ZIP structure/);
    const zip = sampleZip();
    expect(() => unpackZip(zip.subarray(0, zip.length - 30))).toThrow(/ZIP structure/);
  });
});
