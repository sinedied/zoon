import { describe, expect, it } from "vitest";
import { crc32 } from "../../src/crc32.ts";
import { KNOWN_OS, type KnownOs } from "../../src/firmware/known.ts";
import { judgeOs } from "../../src/firmware/os.ts";
import { sha256Hex } from "../../src/hash.ts";

const ldr = Uint8Array.from({ length: 6000 }, (_, i) => (i * 7919) & 0xff);
const crcText = String(crc32(ldr));
const enc = (s: string) => new TextEncoder().encode(s);

describe("judgeOs", () => {
  it("needs both files to agree, with each other and with a known version", async () => {
    const knownOs: KnownOs[] = [
      { version: "9.9.9-test", size: ldr.length, crc32: crc32(ldr), sha256: await sha256Hex(ldr) },
    ];
    expect(await judgeOs(enc(crcText), ldr, knownOs)).toMatchObject({ version: "9.9.9-test", problem: null });
    expect((await judgeOs(enc("2403806141\n"), ldr, knownOs)).problem).toMatch(/os\.ldr is 9\.9\.9-test's/);
    expect(await judgeOs(enc(crcText), ldr, KNOWN_OS)).toMatchObject({ version: null, problem: null });
    expect((await judgeOs(enc("not a number"), ldr, knownOs)).problem).toMatch(/decimal/);
    expect((await judgeOs(null, ldr, knownOs)).version).toBe("9.9.9-test");
    expect((await judgeOs(enc(crcText), null, knownOs)).version).toBe("9.9.9-test");
    expect((await judgeOs(enc(String(crc32(ldr) ^ 1)), ldr, KNOWN_OS)).problem).toMatch(/damaged/);
    expect(String(KNOWN_OS[0].crc32)).toBe("2403806141");
  });
});
