import { describe, expect, it } from "vitest";
import {
  BLE_MIDI_DEFAULT_PACKET,
  BLE_MIDI_MAX_PACKET,
  BleMidiChannelParser,
  BleMidiDecoder,
  BleMidiTransport,
  encodeBleMidiSysex,
} from "../src/blemidi.ts";
import { bytesEqual, toHex } from "../src/bytes.ts";
import { demoState } from "../src/fake/demo.ts";
import { FakeOpz } from "../src/fake/opz.ts";
import { FileSession, PLUGS_PATH, SLOT_CONFIGURATION_PATH } from "../src/session.ts";
import { frame, helloFrame, SysexStreamParser } from "../src/sysex.ts";
import { type Transport, VirtualClock } from "../src/transport.ts";

/**
 * What the OP-Z's radio and OS make of the host's packets: the OS appends each packet's bytes (the radio strips the
 * header, and the timestamp before `F0` [inferred]) and, on a packet ending with `F7`, drops the byte before it
 * [code `0x801308d4`].
 */
function opzReceiver(deliver: (message: Uint8Array) => void): (packet: Uint8Array) => void {
  let buffer: number[] = [];
  return (packet) => {
    buffer.push(...packet.subarray(buffer.length === 0 ? 2 : 1));
    if (buffer.at(-1) === 0xf7) {
      buffer.splice(buffer.length - 2, 1);
      deliver(Uint8Array.from(buffer));
      buffer = [];
    }
  };
}

/** The OP-Z's packets: `header timestamp message` [code `0x801300bc`], cut to `mtu` with a header on each continuation. */
function opzPackets(message: Uint8Array, mtu = BLE_MIDI_DEFAULT_PACKET, stampEnd = false): Uint8Array[] {
  const body = stampEnd ? [...message.subarray(0, -1), 0x85, 0xf7] : [...message];
  const out: Uint8Array[] = [];
  for (let first = true; body.length > 0; first = false) {
    const head = first ? [0x81, 0x85] : [0x81];
    out.push(Uint8Array.from([...head, ...body.splice(0, mtu - head.length)]));
  }
  return out;
}

function decodeAll(packets: Uint8Array[]): Uint8Array[] {
  const decoder = new BleMidiDecoder();
  const parser = new SysexStreamParser();
  return packets.flatMap((p) => parser.feed(decoder.feed(p)));
}

const part = frame(
  0x53,
  Uint8Array.from({ length: 214 }, (_, i) => (i * 37 + 11) & 0xff),
);

describe("BLE-MIDI packets", () => {
  it("cuts a SysEx message into packets the OP-Z puts back together", () => {
    for (const size of [5, 6, 20, 21, 185]) {
      for (const message of [helloFrame(0x4242), part, Uint8Array.of(0xf0, 0xf7)]) {
        const packets = encodeBleMidiSysex(message, size, 0x1234);
        expect(packets.every((p) => p.length <= size && p[0] === (0x80 | (0x1234 >> 7)))).toBe(true);
        expect([...packets[0].subarray(1, 3)]).toEqual([0x80 | 0x34, 0xf0]);
        expect(packets.flatMap((p) => [...p.subarray(1)]).filter((b) => b === 0xf7)).toHaveLength(1);
        expect(toHex(packets.at(-1)!.subarray(-2))).toBe("b4f7");
        const got: Uint8Array[] = [];
        const receive = opzReceiver((m) => got.push(m));
        for (const p of packets) receive(p);
        expect(got.map(toHex)).toEqual([toHex(message)]);
        expect(decodeAll(packets).map(toHex)).toEqual([toHex(message)]);
      }
    }
    expect(() => encodeBleMidiSysex(Uint8Array.of(0x90, 60, 100))).toThrow(RangeError);
    expect(() => encodeBleMidiSysex(Uint8Array.of(0xf0, 0x80, 0xf7))).toThrow(RangeError);
    expect(() => encodeBleMidiSysex(part, 4)).toThrow(RangeError);
  });

  it("reads the OP-Z's SysEx with or without a timestamp before F7, cut anywhere", () => {
    for (const mtu of [20, 23, 104, 247]) {
      for (const stampEnd of [false, true]) {
        const packets = [...opzPackets(helloFrame(1), mtu, stampEnd), ...opzPackets(part, mtu, stampEnd)];
        expect(decodeAll(packets).map(toHex)).toEqual([toHex(helloFrame(1)), toHex(part)]);
      }
    }
    // a continuation that starts with the bare F7
    const hello = helloFrame(1);
    const split = [Uint8Array.from([0x81, 0x85, ...hello.subarray(0, -1)]), Uint8Array.of(0x81, 0xf7)];
    expect(decodeAll(split).map(toHex)).toEqual([toHex(hello)]);
  });

  it("skips timestamps, realtime bytes and notes around and inside SysEx", () => {
    const packets = [
      Uint8Array.of(0x80, 0x81, 0x90, 60, 100, 61, 100, 0x82, 62, 0), // note on, running status with and without stamp
      Uint8Array.of(0x80, 0x83, 0xf0, 0x00, 0x20, 0x84, 0xf8, 0x76), // a clock inside SysEx
      Uint8Array.of(0x80, 0x01, 0x05, 0x85, 0xf7, 0x86, 0xf0, 0x07, 0xf7), // stamped end, then a whole SysEx, bare end
      Uint8Array.of(0x00, 0xf0, 0x01, 0xf7), // not a BLE-MIDI header: ignored
      Uint8Array.of(0x80), // header only
    ];
    expect(decodeAll(packets).map(toHex)).toEqual(["f00020760105f7", "f007f7"]);
  });
});

describe("BleMidiTransport", () => {
  it("writes one packet at a time and counts what is still queued", async () => {
    const writes: Uint8Array[] = [];
    let release: () => void = () => {};
    let inFlight = 0;
    let most = 0;
    const transport = new BleMidiTransport({
      maxPacket: 20,
      now: () => 0,
      write: (p) => {
        writes.push(p);
        inFlight += 1;
        most = Math.max(most, inFlight);
        return new Promise<void>((resolve) => {
          release = () => {
            inFlight -= 1;
            resolve();
          };
        });
      },
    });
    transport.send(part);
    transport.send(helloFrame(7));
    const packets = [...encodeBleMidiSysex(part, 20, 0), ...encodeBleMidiSysex(helloFrame(7), 20, 0)];
    const total = packets.reduce((n, p) => n + p.length, 0);
    expect(transport.pendingBytes).toBe(total);
    for (let i = 0; i < packets.length; i++) {
      await Promise.resolve();
      expect(writes).toHaveLength(i + 1);
      release();
      await Promise.resolve();
    }
    await Promise.resolve();
    expect(most).toBe(1);
    expect(transport.pendingBytes).toBe(0);
    expect(writes.map(toHex)).toEqual(packets.map(toHex));
  });

  it("gives the notifications' SysEx to receive()", async () => {
    const transport = new BleMidiTransport({ write: async () => {} });
    for (const p of opzPackets(part)) transport.feed(p);
    expect(bytesEqual((await transport.receive(0))!, part)).toBe(true);
    expect(await transport.receive(0)).toBeNull();
  });

  it("closes once on a failed write", async () => {
    const errors: unknown[] = [];
    const transport = new BleMidiTransport({
      write: () => Promise.reject(new Error("GATT Server is disconnected.")),
      onError: (e) => errors.push(e),
    });
    transport.send(part);
    await new Promise((r) => setTimeout(r, 0));
    expect(transport.isClosed).toBe(true);
    expect(transport.pendingBytes).toBe(0);
    expect(errors).toHaveLength(1);
    expect(() => transport.send(part)).toThrow(/closed/);
  });

  it("writes packets as large as the OP-Z's notifications, up to 240 bytes", async () => {
    const writes: Uint8Array[] = [];
    const sizes: number[] = [];
    const transport = new BleMidiTransport({
      now: () => 0,
      write: async (p) => {
        writes.push(p);
      },
      onPacketSize: (n) => sizes.push(n),
    });
    const sent = async () => {
      writes.length = 0;
      transport.send(part);
      await new Promise((r) => setTimeout(r, 0));
      return Math.max(...writes.map((w) => w.length));
    };
    expect(await sent()).toBe(20);
    for (const p of opzPackets(part, 185)) transport.feed(p);
    expect(await sent()).toBe(185);
    for (const p of opzPackets(part, 244)) transport.feed(p);
    expect(await sent()).toBe(BLE_MIDI_MAX_PACKET);
    transport.setMaxPacket(100);
    expect(transport.maxPacket).toBe(BLE_MIDI_MAX_PACKET);
    expect(sizes).toEqual([185, 240]);
  });

  it("takes the platform's write size when it reports one", () => {
    const transport = new BleMidiTransport({ write: async () => {} });
    transport.setMaxPacket(182);
    expect(transport.maxPacket).toBe(182);
    transport.setMaxPacket(Number.NaN);
    expect(transport.maxPacket).toBe(182);
  });
});

/** The fake OP-Z behind BLE-MIDI packets both ways, on its virtual clock. */
function bleLink(fake: FakeOpz, mtu: number): Transport {
  const device = fake.transport();
  const clock = device.clock!;
  const toOpz = opzReceiver((m) => device.send(m));
  const decoder = new BleMidiDecoder();
  const parser = new SysexStreamParser();
  const inbox: Uint8Array[] = [];
  return {
    clock,
    send: (m) => {
      for (const p of encodeBleMidiSysex(m, mtu, clock.now() * 1000)) toOpz(p);
    },
    async receive(ms) {
      const end = clock.now() + ms / 1000;
      for (;;) {
        const next = inbox.shift();
        if (next !== undefined) return next;
        const m = await device.receive(Math.max(0, (end - clock.now()) * 1000));
        if (m === null) return null;
        for (const p of opzPackets(m, mtu)) inbox.push(...parser.feed(decoder.feed(p)));
      }
    },
  };
}

describe("the file service over BLE-MIDI", () => {
  it("pulls and pushes through the packets", async () => {
    for (const mtu of [20, 185]) {
      const clock = new VirtualClock();
      const fake = new FakeOpz(demoState(), { clock });
      const session = new FileSession(bleLink(fake, mtu), { clock });
      await session.open();
      expect(bytesEqual(await session.pull(PLUGS_PATH), fake.files.get(PLUGS_PATH)!)).toBe(true);
      expect(bytesEqual(await session.pull(SLOT_CONFIGURATION_PATH), fake.files.get(SLOT_CONFIGURATION_PATH)!)).toBe(
        true,
      );
      const engine = Uint8Array.from({ length: 6000 }, (_, i) => (i * 7) & 0xff);
      const result = await session.push([{ path: "engines/test.engine", data: engine }]);
      expect(result.requested).toEqual(["engines/test.engine"]);
      expect(bytesEqual(fake.files.get("engines/test.engine")!, engine)).toBe(true);
      await session.close();
    }
  });
});

describe("BleMidiChannelParser", () => {
  it("reads notes with their timestamps, running status and SysEx around them", () => {
    const p = new BleMidiChannelParser();
    // header, ts, note on ch 13, ts, running status (note 61), ts, note off
    expect(
      p.feed(Uint8Array.of(0x80, 0x81, 0x9c, 60, 100, 0x82, 61, 90, 0x83, 0x8c, 60, 0)).map((m) => [...m]),
    ).toEqual([
      [0x9c, 60, 100],
      [0x9c, 61, 90],
      [0x8c, 60, 0],
    ]);
    // a SysEx in its own packet is skipped, a program change takes one data byte
    expect(p.feed(Uint8Array.of(0x80, 0x81, 0xf0, 0x00, 0x20, 0x76, 0xf7))).toEqual([]);
    expect(p.feed(Uint8Array.of(0x80, 0x81, 0xc0, 5)).map((m) => [...m])).toEqual([[0xc0, 5]]);
  });
});
