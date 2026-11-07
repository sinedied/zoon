import { describe, expect, it } from "vitest";
import { bytesEqual, concat, fromHex, readU16le, readU32le, toHex, u16be, u16le, u32le, utf8 } from "../src/bytes.ts";
import { crc32 } from "../src/crc32.ts";
import { OpzProtocolError } from "../src/errors.ts";
import { sha256Hex } from "../src/hash.ts";
import { decodeFrame, frame, helloFrame, isTeFrame, pack7, SysexStreamParser, unpack7 } from "../src/sysex.ts";
import { adler32, deflate, inflate } from "../src/zlib.ts";

describe("bytes", () => {
  it("encodes little and big endian integers", () => {
    expect([...u16le(0x1234)]).toEqual([0x34, 0x12]);
    expect([...u16be(0x1234)]).toEqual([0x12, 0x34]);
    expect([...u32le(0xdeadbeef)]).toEqual([0xef, 0xbe, 0xad, 0xde]);
    expect(readU16le(Uint8Array.of(0x34, 0x12), 0)).toBe(0x1234);
    expect(readU32le(Uint8Array.of(0xef, 0xbe, 0xad, 0xde), 0)).toBe(0xdeadbeef);
    expect(() => u16le(65536)).toThrow(RangeError);
    expect(() => u32le(-1)).toThrow(RangeError);
  });

  it("concatenates, compares and converts hex", () => {
    const a = concat(Uint8Array.of(1, 2), Uint8Array.of(), Uint8Array.of(3));
    expect([...a]).toEqual([1, 2, 3]);
    expect(toHex(a)).toBe("010203");
    expect(bytesEqual(fromHex("010203"), a)).toBe(true);
    expect(bytesEqual(fromHex("0102"), a)).toBe(false);
    expect(() => fromHex("0g")).toThrow(TypeError);
  });
});

describe("crc32 and sha256", () => {
  it("matches the standard check values", async () => {
    expect(crc32(utf8("123456789"))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
    expect(crc32(utf8("6789"), crc32(utf8("12345")))).toBe(0xcbf43926);
    expect(await sha256Hex(utf8("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("zlib", () => {
  it("round-trips and computes adler32", () => {
    const data = utf8("hello hello hello OP-Z");
    expect(toHex(inflate(deflate(data)))).toBe(toHex(data));
    expect(adler32(utf8("Wikipedia"))).toBe(0x11e60398);
  });

  it("ignores bytes after the stream", () => {
    const data = utf8("trailing bytes are fine");
    const z = deflate(data);
    expect(bytesEqual(inflate(concat(z, Uint8Array.of(1, 2, 3))), data)).toBe(true);
    expect(bytesEqual(inflate(concat(z, new Uint8Array(40))), data)).toBe(true);
  });

  it("handles a 343 KB project", () => {
    const big = new Uint8Array(342_848);
    for (let i = 0; i < big.length; i++) big[i] = (i * 31) % 251;
    expect(bytesEqual(inflate(deflate(big)), big)).toBe(true);
  });

  it("rejects damaged streams and oversized output", () => {
    const z = deflate(utf8("a damaged stream must not pass the checksum"));
    const bad = z.slice();
    bad[4] ^= 0x10;
    expect(() => inflate(bad)).toThrow(OpzProtocolError);
    expect(() => inflate(Uint8Array.of(0x78, 0x9c, 1))).toThrow(OpzProtocolError);
    expect(() => inflate(Uint8Array.of(0x00, 0x00, 1, 2, 3, 4, 5))).toThrow(OpzProtocolError);
    expect(() => inflate(deflate(new Uint8Array(300)), 200)).toThrow(OpzProtocolError);
  });
});

describe("sysex", () => {
  it("packs 8-bit data into 7-bit groups and back", () => {
    for (const n of [0, 1, 6, 7, 8, 13, 14, 15, 200, 201]) {
      const data = Uint8Array.from({ length: n }, (_, i) => (i * 97 + 200) & 0xff);
      const packed = pack7(data);
      expect(packed.every((b) => b < 0x80)).toBe(true);
      expect(packed.length).toBe(n + Math.ceil(n / 7));
      expect(toHex(unpack7(packed))).toBe(toHex(data));
    }
    expect(toHex(pack7(Uint8Array.of(0x80, 0x01)))).toBe("010001");
    expect(() => unpack7(Uint8Array.of(0x80, 1))).toThrow(OpzProtocolError);
  });

  it("frames and decodes TE messages exactly as the device expects", () => {
    expect(toHex(helloFrame(0x4242))).toBe("f0002076010000424206f7");
    expect(toHex(frame(0x51, u16le(0x4242)))).toBe("f00020760151004242f7");
    const f = decodeFrame(frame(0x53, Uint8Array.of(0xff, 0, 0x80)));
    expect(f.id).toBe(0x53);
    expect([...f.payload]).toEqual([0xff, 0, 0x80]);
    expect(isTeFrame(Uint8Array.of(0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7))).toBe(false);
    expect(() => decodeFrame(Uint8Array.of(0xf0, 0xf7))).toThrow(OpzProtocolError);
    expect(() => frame(0x80)).toThrow(RangeError);
  });

  it("reassembles SysEx from a byte stream, skipping realtime bytes", () => {
    const p = new SysexStreamParser();
    const a = helloFrame(0x4242);
    const b = frame(0x51, u16le(1));
    expect(p.feed(a.subarray(0, 4))).toEqual([]);
    const out = p.feed(concat(Uint8Array.of(0xf8), a.subarray(4), Uint8Array.of(0x90, 0x40, 0x7f), b.subarray(0, 3)));
    expect(out.map(toHex)).toEqual([toHex(a)]);
    expect(p.feed(b.subarray(3)).map(toHex)).toEqual([toHex(b)]);
    expect(p.feed(Uint8Array.of(0xf0, 1, 2, 0x90, 0xf7))).toEqual([]);
  });
});
