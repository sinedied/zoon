import { describe, expect, it } from "vitest";
import { fromHex } from "../../src/bytes.ts";
import { ConsoleDevice } from "../../src/firmware/device.ts";
import { RefusedError } from "../../src/firmware/errors.ts";
import { deviceFrame, FakeConsole, logFrame } from "../../src/firmware/fake-console.ts";
import { parseListing } from "../../src/firmware/listing.ts";
import {
  ALLOWED_TYPES,
  baseAllowedFrames,
  encode,
  escapeBytes,
  FRAMES,
  FrameReader,
  frameKey,
  INFO,
  LIST,
  MAX_NAME,
  PING,
  READ,
  readFrame,
  STATS,
} from "../../src/firmware/protocol.ts";

const bytes = (hexText: string) => fromHex(hexText.replace(/\s+/g, ""));

const ascii = (s: string) => new Uint8Array(Buffer.from(s, "latin1"));
const withZero = (s: string) => Uint8Array.from([...ascii(s), 0]);

/** A correct payload for each allowed type, so only the type decides. */
function validPayload(type: number): Uint8Array {
  if (type === 0x19) return withZero("os.ldr");
  if (type === 0x21) return Uint8Array.of(0x02);
  return new Uint8Array(0);
}

describe("frames", () => {
  it("has exactly the eight whitelisted console frames", () => {
    expect(frameKey(PING)).toBe("c0 01 00 00 00 00 00");
    expect(frameKey(STATS)).toBe("c0 01 27 00 00 00 00");
    expect(frameKey(LIST)).toBe("c0 01 21 00 00 00 01 02");
    expect(INFO.map((i) => frameKey(i.frame))).toEqual([
      "c0 01 02 00 00 00 00",
      "c0 01 35 00 00 00 00",
      "c0 01 07 00 00 00 00",
    ]);
    expect(READ["os.ldr"]).toEqual(Uint8Array.from([...bytes("c0 01 19 00 00 00 07"), ...withZero("os.ldr")]));
    expect(READ["os.crc32"]).toEqual(Uint8Array.from([...bytes("c0 01 19 00 00 00 09"), ...withZero("os.crc32")]));
    expect(FRAMES).toHaveLength(8);
    expect(baseAllowedFrames().size).toBe(8);
  });

  it("put routing 01 and an allowed type right after the single C0", () => {
    for (const [, f] of FRAMES) {
      expect(f[0]).toBe(0xc0);
      expect(f[1]).toBe(0x01);
      expect(ALLOWED_TYPES).toContain(f[2]);
      expect(f.filter((b) => b === 0xc0)).toHaveLength(1);
    }
  });

  it("escape C0 and 7D everywhere after the start byte", () => {
    expect(escapeBytes(bytes("00 c0 7d 01 c1 7c"))).toEqual(bytes("00 7d e0 7d 5d 01 c1 7c"));
    expect(escapeBytes(new Uint8Array(0))).toEqual(new Uint8Array(0));
  });

  it("are refused for every type but 0x00, 0x02, 0x07, 0x19, 0x21, 0x27 and 0x35 (all 256 tried)", () => {
    const passed: number[] = [];
    for (let t = 0; t <= 0xff; t++) {
      let ok = true;
      try {
        encode(t, validPayload(t));
      } catch (e) {
        expect(e).toBeInstanceOf(RefusedError);
        ok = false;
      }
      if (ok) passed.push(t);
      if (!ALLOWED_TYPES.includes(t)) {
        expect(() => encode(t)).toThrow(RefusedError);
        expect(() => encode(t, withZero("os.ldr"))).toThrow(RefusedError);
        expect(() => encode(t, Uint8Array.of(0x02))).toThrow(RefusedError);
      }
    }
    expect(passed).toEqual([0x00, 0x02, 0x07, 0x19, 0x21, 0x27, 0x35]);
    for (const t of [-1, 0x100, 0x115, 1.5, Number.NaN]) expect(() => encode(t)).toThrow(RefusedError);
  });

  it("refuse payloads other than the fixed ones", () => {
    for (const bad of [ascii("os.ldr"), withZero("../os.ldr"), withZero("/os.ldr"), withZero(""), new Uint8Array(0)]) {
      expect(() => encode(0x19, bad)).toThrow(RefusedError);
    }
    expect(() => encode(0x19, Uint8Array.from([...ascii("os"), 0, ...ascii("ldr"), 0]))).toThrow(RefusedError);
    expect(() => encode(0x19, withZero("a".repeat(MAX_NAME + 1)))).toThrow(RefusedError);
    expect(() => encode(0x19, withZero("bad}name"))).toThrow(RefusedError);
    for (const bad of [new Uint8Array(0), Uint8Array.of(0x01), Uint8Array.of(0x03), Uint8Array.of(0x02, 0x00)]) {
      expect(() => encode(0x21, bad)).toThrow(RefusedError);
    }
    for (const t of [0x00, 0x02, 0x07, 0x27, 0x35]) expect(() => encode(t, Uint8Array.of(0))).toThrow(RefusedError);
    expect(() => readFrame("settings/../../x")).toThrow(RefusedError);
  });
});

describe("the device writer", () => {
  const quiet = () => {};

  it("sends the whitelisted frames and refuses every other byte string", async () => {
    const fake = new FakeConsole({ silent: true });
    const dev = new ConsoleDevice({ link: fake, clock: fake.clock, log: quiet });
    for (const [, f] of FRAMES) await dev.send(f);
    expect(fake.written.map(frameKey)).toEqual(FRAMES.map(([, f]) => frameKey(f)));

    const refused: Uint8Array[] = [
      new Uint8Array(0),
      bytes("c0 01 15 00 00 00 00"),
      Uint8Array.from([...PING, 0x00]),
      PING.subarray(0, 6),
      PING.subarray(1),
      bytes("c0 01 21 00 00 00 01 03"),
      readFrame("system/config.json"),
      bytes("c0 02 00 00 00 00 00"),
    ];
    for (let t = 0; t <= 0xff; t++) {
      const frame = Uint8Array.from([0xc0, ...escapeBytes(Uint8Array.of(0x01, t, 0, 0, 0, 0))]);
      if (![0x00, 0x02, 0x07, 0x27, 0x35].includes(t)) refused.push(frame);
    }
    for (const f of refused) await expect(dev.send(f)).rejects.toThrow(RefusedError);
    expect(fake.written).toHaveLength(FRAMES.length);
  });

  it("checks a copy of the bytes: changing a shared frame cannot get a new frame through", async () => {
    const fake = new FakeConsole({ silent: true });
    const dev = new ConsoleDevice({ link: fake, clock: fake.clock, log: quiet });
    const tampered = Uint8Array.from(PING);
    tampered[2] = 0x15;
    await expect(dev.send(tampered)).rejects.toThrow(RefusedError);
    expect(fake.written).toHaveLength(0);
  });

  it("adds read frames for one run only, and only for names in the device's own listing", async () => {
    const listing = parseListing("/yaffs2/system/\n/yaffs2/system/a.json: 12 \n/yaffs2/x/../../etc: 3 \n");
    const fake = new FakeConsole({ silent: true });
    const dev = new ConsoleDevice({ link: fake, clock: fake.clock, log: quiet });
    await expect(dev.send(readFrame("system/a.json"))).rejects.toThrow(RefusedError);
    expect(() => dev.allowReadsForThisRun(["system/b.json"], listing)).toThrow(RefusedError);
    expect(() => dev.allowReadsForThisRun(["x/../../etc"], listing)).toThrow(RefusedError);
    dev.allowReadsForThisRun(["system/a.json"], listing);
    await dev.send(readFrame("system/a.json"));
    expect(fake.written).toHaveLength(1);

    const next = new ConsoleDevice({ link: fake, clock: fake.clock, log: quiet });
    await expect(next.send(readFrame("system/a.json"))).rejects.toThrow(RefusedError);
    expect(baseAllowedFrames().size).toBe(8);
  });

  it("prints frames in a dry run and writes nothing", async () => {
    const lines: string[] = [];
    const dev = new ConsoleDevice({ link: null, clock: { now: () => 0 }, log: (l) => lines.push(l) });
    expect(dev.dryRun).toBe(true);
    expect(await dev.request(READ["os.ldr"], 0x19, { firstMs: 1, idleMs: 1 })).toBeNull();
    expect(lines).toEqual([`  >> ${frameKey(READ["os.ldr"])}`]);
    await expect(dev.send(bytes("c0 01 15 00 00 00 00"))).rejects.toThrow(RefusedError);
  });
});

describe("FrameReader", () => {
  it("un-escapes header and payload, and keeps log frames apart", () => {
    const payload = Uint8Array.from([...Array.from({ length: 512 }, (_, i) => i & 0xff), ...Array(60).fill(0xc0)]);
    payload.fill(0x7d, 520, 540);
    const stream = Uint8Array.from([...logFrame("hi"), ...deviceFrame(0x20, payload)]);
    const reader = new FrameReader();
    for (let i = 0; i < stream.length; i += 7) reader.feed(stream.subarray(i, i + 7));
    const frames = reader.take();
    expect(frames.map((f) => f.type)).toEqual([0x04, 0x20]);
    expect(frames[1].routing).toBe(0x1e);
    expect(frames[1].payload).toEqual(payload);
    expect(reader.take()).toEqual([]);
  });

  it("reads lengths whose bytes arrive escaped (0x7D, 0xC0)", () => {
    for (const n of [0x7d, 0xc0, 0x7dc0]) {
      const payload = new Uint8Array(n).fill(0x61);
      const reader = new FrameReader();
      reader.feed(deviceFrame(0x20, payload));
      expect(reader.take()).toEqual([{ routing: 0x1e, type: 0x20, payload }]);
    }
  });

  it("starts over at every C0 and reports a frame still arriving", () => {
    const reader = new FrameReader();
    reader.feed(bytes("c0 1e 20 00 00 01 00 61 62"));
    expect(reader.pending()).toEqual({ type: 0x20, length: 256, got: 2 });
    reader.feed(deviceFrame(0x01, new Uint8Array(0)));
    expect(reader.take()).toEqual([{ routing: 0x1e, type: 0x01, payload: new Uint8Array(0) }]);
    expect(reader.pending()).toBeNull();
  });

  it("ignores bytes outside frames and drops absurd lengths", () => {
    const reader = new FrameReader();
    reader.feed(bytes("11 22 7d 33"));
    reader.feed(bytes("c0 1e 20 7f ff ff ff 00 00"));
    expect(reader.pending()).toBeNull();
    reader.feed(deviceFrame(0x28, ascii("ok")));
    expect(reader.take()).toEqual([{ routing: 0x1e, type: 0x28, payload: ascii("ok") }]);
  });
});
