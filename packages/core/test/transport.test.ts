import { describe, expect, it } from "vitest";
import { toHex } from "../src/bytes.ts";
import { OpzRefusedError } from "../src/errors.ts";
import { decodeTextCommand, TEXT_COMMANDS, textCommandFrame } from "../src/textcommands.ts";
import { MessageQueue, VirtualClock } from "../src/transport.ts";

describe("MessageQueue", () => {
  it("turns pushed MIDI messages into pulled ones", async () => {
    const sent: Uint8Array[] = [];
    const q = new MessageQueue((m) => sent.push(m));
    q.send(Uint8Array.of(0xf0, 0xf7));
    expect(sent).toHaveLength(1);
    q.push(Uint8Array.of(1));
    q.push(Uint8Array.of(2));
    expect(q.pending).toBe(2);
    expect([...(await q.receive(10))!]).toEqual([1]);
    expect([...(await q.receive(0))!]).toEqual([2]);
    expect(await q.receive(0)).toBeNull();
  });

  it("wakes a waiting receive and times out otherwise", async () => {
    const q = new MessageQueue(() => {});
    const waiting = q.receive(1000);
    q.push(Uint8Array.of(7));
    expect([...(await waiting)!]).toEqual([7]);
    const start = performance.now();
    expect(await q.receive(20)).toBeNull();
    expect(performance.now() - start).toBeGreaterThanOrEqual(15);
  });

  it("feeds raw bytes, drops the oldest past its limit, and closes", async () => {
    const q = new MessageQueue(() => {}, { maxQueued: 2 });
    q.feed(Uint8Array.of(0xf0, 1, 0xf7, 0xf0, 2, 0xf7, 0xf0, 3));
    q.feed(Uint8Array.of(0xf7));
    expect(q.pending).toBe(2);
    expect(toHex((await q.receive(0))!)).toBe("f002f7");
    expect(toHex((await q.receive(0))!)).toBe("f003f7");
    const waiting = q.receive(5000);
    q.close();
    expect(await waiting).toBeNull();
    expect(await q.receive(100)).toBeNull();
    expect(() => q.send(Uint8Array.of(0xf0, 0xf7))).toThrow();
  });
});

describe("VirtualClock", () => {
  it("moves only when told", async () => {
    const c = new VirtualClock(5);
    expect(c.now()).toBe(5);
    await c.sleep(250);
    c.advance(1);
    expect(c.now()).toBeCloseTo(6.25);
  });
});

describe("text commands", () => {
  it("frames the whitelisted commands with the length complement", () => {
    const f = textCommandFrame("restart-into-content");
    // 20 characters: check byte, text and F7 are 22 bytes, ~22 & 0x7f = 0x69 (the OS's check, 0x800409ec)
    expect(toHex(f.subarray(0, 7))).toBe("f0002076016269");
    expect(String.fromCharCode(...f.subarray(7, -1))).toBe("restart-into-content");
    expect(f.at(-1)).toBe(0xf7);
    for (const c of TEXT_COMMANDS) expect(decodeTextCommand(textCommandFrame(c))).toBe(c);
  });

  it("refuses everything else", () => {
    for (const c of [
      "debug-crash",
      "debug-save",
      "restart-into-bootloader",
      "enable-uart-log",
      "",
      "RESTART-INTO-CONTENT",
    ]) {
      expect(() => textCommandFrame(c)).toThrow(OpzRefusedError);
    }
  });

  it("decodes only well-formed frames", () => {
    const f = textCommandFrame("enable-verbose-log");
    const bad = f.slice();
    bad[6] ^= 1;
    expect(decodeTextCommand(bad)).toBeNull();
    expect(decodeTextCommand(Uint8Array.of(0xf0, 0xf7))).toBeNull();
  });
});
