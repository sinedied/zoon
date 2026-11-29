import { describe, expect, it } from "vitest";
import { type AbMidi, ccByte, ccValueFor, checkBytes, encode, MidiSender, RefusedMidi } from "../../src/ab/midi.ts";

describe("opz ab MIDI allowlist", () => {
  it("encodes notes, parameter CCs, bend and all notes off", () => {
    expect(encode({ type: "noteOn", channel: 6, note: 69, velocity: 127 })).toEqual([0x95, 69, 127]);
    expect(encode({ type: "noteOff", channel: 6, note: 69 })).toEqual([0x85, 69, 0]);
    expect(encode({ type: "cc", channel: 6, cc: 3, value: 64 })).toEqual([0xb5, 3, 64]);
    expect(encode({ type: "bend", channel: 1, value: 0 })).toEqual([0xe0, 0, 64]);
    expect(encode({ type: "bend", channel: 1, value: -8192 })).toEqual([0xe0, 0, 0]);
    expect(encode({ type: "bend", channel: 1, value: 8191 })).toEqual([0xe0, 127, 127]);
    expect(encode({ type: "allNotesOff", channel: 16 })).toEqual([0xbf, 123, 0]);
  });

  it("refuses out-of-range values and CCs that are not parameter CCs", () => {
    const bad: AbMidi[] = [
      { type: "noteOn", channel: 0, note: 60, velocity: 100 },
      { type: "noteOn", channel: 17, note: 60, velocity: 100 },
      { type: "noteOn", channel: 1, note: 128, velocity: 100 },
      { type: "noteOn", channel: 1, note: 60, velocity: 0 },
      { type: "cc", channel: 1, cc: 0, value: 0 },
      { type: "cc", channel: 1, cc: 17, value: 0 },
      { type: "cc", channel: 1, cc: 123, value: 0 },
      { type: "cc", channel: 1, cc: 1, value: 128 },
      { type: "bend", channel: 1, value: 8192 },
      { type: "noteOn", channel: 1, note: 60.5, velocity: 100 },
    ];
    for (const m of bad) expect(() => encode(m), JSON.stringify(m)).toThrow(RefusedMidi);
    expect(() => encode({ type: "sysex" } as unknown as AbMidi)).toThrow(RefusedMidi);
  });

  it("checkBytes refuses SysEx, program change, clock, transport, aftertouch and odd lengths", () => {
    const refused = [
      [0xf0, 0x00, 0x20],
      [0xf0, 0x00, 0x20, 0x76, 0x01, 0xf7],
      [0xc0, 0x01, 0x00],
      [0xc0, 0x01],
      [0xf8, 0x00, 0x00],
      [0xfa, 0x00, 0x00],
      [0xfc, 0x00, 0x00],
      [0xa0, 60, 10],
      [0xd0, 10, 0],
      [0xb0, 0, 0],
      [0xb0, 32, 0],
      [0xb0, 121, 0],
      [0x90, 60, 128],
      [0x90, 60],
      [0x10, 60, 100],
    ];
    for (const b of refused) expect(checkBytes(b), b.join(" ")).not.toBeNull();
    expect(checkBytes([0x95, 69, 127])).toBeNull();
    expect(checkBytes([0xbf, 123, 0])).toBeNull();
    expect(checkBytes([0xb0, 16, 127])).toBeNull();
  });

  it("maps CC values to the bytes the OP-Z stores", () => {
    expect([0, 1, 63, 64, 127].map(ccByte)).toEqual([0, 3, 127, 128, 255]);
    expect(ccValueFor(128)).toBe(64);
    expect(ccValueFor(255)).toBe(127);
    expect(ccValueFor(127)).toBe(63);
  });

  it("a dry run logs every message and sends nothing", () => {
    const lines: string[] = [];
    const tx = new MidiSender(null, (l) => lines.push(l));
    tx.send({ type: "noteOn", channel: 6, note: 60, velocity: 100 }, 1);
    expect(tx.sent).toEqual([[0x95, 60, 100]]);
    expect(lines[0]).toMatch(/1\.000 s {2}95 3c 64 {2}ch 6 note on 60 vel 100 {2}\(dry run\)/);
  });

  it("a live link gets the checked bytes only", () => {
    const got: number[][] = [];
    const tx = new MidiSender({ send: (b) => got.push(b), close: () => {} });
    tx.send({ type: "cc", channel: 6, cc: 15, value: 64 });
    expect(() => tx.send({ type: "cc", channel: 6, cc: 120, value: 0 })).toThrow(RefusedMidi);
    expect(got).toEqual([[0xb5, 15, 64]]);
  });
});
