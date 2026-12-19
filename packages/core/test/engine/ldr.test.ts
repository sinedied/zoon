import { describe, expect, it } from "vitest";
import {
  blocksFromElf,
  LDR_HEADER_SIZE,
  packBlocks,
  packElf,
  parseElf32,
  parseLdr,
  slotWindow,
  verifyEngine,
} from "../../src/engine/index.ts";

/** A minimal 32-bit little-endian Blackfin ELF with an engine's sections, linked for `slot`. */
function makeEngineElf(
  opts: { slot?: number; exports?: string[]; bss?: number; textSize?: number; at?: number } = {},
): Uint8Array {
  const w = slotWindow(opts.slot ?? 58);
  const base = opts.at ?? w.base;
  const names = opts.exports ?? ["initModule", "init", "onNoteOn", "onNoteOff", "render"];
  const tableSize = 8 + 8 * (names.length + 1);
  const textSize = opts.textSize ?? 64;
  const textAddr = base + tableSize;
  const strings = names.map((n) => `${n}\0`).join("");
  const rodataAddr = textAddr + textSize;
  const exportsData = new Uint8Array(tableSize);
  const ev = new DataView(exportsData.buffer);
  ev.setUint32(0, 0xfeed0ad1, true);
  ev.setUint32(4, 0xad1facef, true);
  let strAt = rodataAddr;
  names.forEach((n, i) => {
    ev.setUint32(8 + 8 * i, strAt, true);
    ev.setUint32(12 + 8 * i, textAddr + 4 * i, true);
    strAt += n.length + 1;
  });
  const text = new Uint8Array(textSize).fill(0x10);
  const rodata = new TextEncoder().encode(strings);
  const rodataPadded = new Uint8Array((rodata.length + 3) & ~3);
  rodataPadded.set(rodata);
  const bssAddr = rodataAddr + rodataPadded.length;

  // sections: null, .opz_exports, .text, .rodata, .bss, .shstrtab
  const shstr = "\0.opz_exports\0.text\0.rodata\0.bss\0.shstrtab\0";
  const nameOff = (n: string) => shstr.indexOf(`\0${n}\0`) + 1;
  const payloads = [exportsData, text, rodataPadded];
  let off = 52;
  const offsets = payloads.map((p) => {
    const o = off;
    off += p.length;
    return o;
  });
  const shstrOff = off;
  off += shstr.length;
  off = (off + 3) & ~3;
  const shoff = off;
  const shnum = 6;
  const out = new Uint8Array(shoff + shnum * 40);
  const v = new DataView(out.buffer);
  out.set([0x7f, 0x45, 0x4c, 0x46, 1, 1, 1], 0);
  v.setUint16(16, 2, true); // ET_EXEC
  v.setUint16(18, 106, true); // EM_BLACKFIN
  v.setUint32(20, 1, true);
  v.setUint32(24, textAddr, true);
  v.setUint32(32, shoff, true);
  v.setUint16(40, 52, true);
  v.setUint16(46, 40, true);
  v.setUint16(48, shnum, true);
  v.setUint16(50, 5, true);
  for (const [i, p] of payloads.entries()) out.set(p, offsets[i]!);
  out.set(new TextEncoder().encode(shstr), shstrOff);
  const section = (
    i: number,
    name: number,
    type: number,
    flags: number,
    addr: number,
    offset: number,
    size: number,
  ) => {
    const o = shoff + i * 40;
    v.setUint32(o, name, true);
    v.setUint32(o + 4, type, true);
    v.setUint32(o + 8, flags, true);
    v.setUint32(o + 12, addr, true);
    v.setUint32(o + 16, offset, true);
    v.setUint32(o + 20, size, true);
  };
  section(1, nameOff(".opz_exports"), 1, 2, base, offsets[0]!, exportsData.length);
  section(2, nameOff(".text"), 1, 6, textAddr, offsets[1]!, text.length);
  section(3, nameOff(".rodata"), 1, 2, rodataAddr, offsets[2]!, rodataPadded.length);
  section(4, nameOff(".bss"), 8, 3, bssAddr, 0, opts.bss ?? 8);
  section(5, nameOff(".shstrtab"), 3, 0, 0, shstrOff, shstr.length);
  return out;
}

function header(bytes: Uint8Array, at: number) {
  const v = new DataView(bytes.buffer, bytes.byteOffset + at, 16);
  return {
    flags: v.getUint16(0, true),
    target: v.getUint32(4, true),
    count: v.getUint32(8, true),
    argument: v.getUint32(12, true),
  };
}

describe("ELF parsing", () => {
  it("reads the allocated sections in address order", () => {
    const elf = parseElf32(makeEngineElf());
    expect(elf.machine).toBe(106);
    const blocks = blocksFromElf(elf);
    expect(blocks.map((b) => [b.kind, b.section])).toEqual([
      ["data", ".opz_exports"],
      ["data", ".text"],
      ["data", ".rodata"],
      ["fill", ".bss"],
    ]);
    expect(blocks[0]!.target).toBe(slotWindow(58).base);
  });

  it("refuses what is not a 32-bit little-endian ELF", () => {
    expect(() => parseElf32(new Uint8Array(64))).toThrow(/not an ELF/);
    const big = makeEngineElf();
    big[5] = 2;
    expect(() => parseElf32(big)).toThrow(/little-endian/);
  });
});

describe("packing", () => {
  it("writes TE's stream layout: FIRST|IGNORE, data, FILL, FINAL", () => {
    const bytes = packElf(makeEngineElf());
    const { blocks, errors } = parseLdr(bytes);
    expect(errors).toEqual([]);
    expect(blocks.map((b) => b.flags)).toEqual([0x5000, 0, 0, 0, 0x0100, 0x8000]);
    const first = header(bytes, 0);
    const last = blocks[blocks.length - 1]!;
    expect(first.target).toBe(0x11a00000);
    expect(first.argument).toBe(last.offset);
    expect(last.offset + LDR_HEADER_SIZE).toBe(bytes.length);
    for (const b of blocks) {
      expect(b.marker).toBe(0xad);
      expect(b.xor).toBe(0);
    }
  });

  it("packs FILL blocks without payload", () => {
    const bytes = packBlocks([{ kind: "fill", target: 0x81be1000, count: 0x400 }]);
    expect(bytes.length).toBe(3 * LDR_HEADER_SIZE);
    expect(header(bytes, 16)).toEqual({ flags: 0x0100, target: 0x81be1000, count: 0x400, argument: 0 });
  });
});

describe("verifyEngine", () => {
  it("passes a well-formed instrument and reports its slot use", () => {
    const r = verifyEngine(packElf(makeEngineElf()), { memoryslot: 58, kind: "synth" });
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.kind).toBe("instrument");
    expect(r.slot).toBe(58);
    expect(r.window?.classKb).toBe(5);
    expect(r.exports.map((e) => e.name)).toEqual(["initModule", "init", "onNoteOn", "onNoteOff", "render"]);
    expect(r.used).toBeGreaterThan(r.payloadBytes);
    expect(r.fillBytes).toBe(8);
  });

  it("infers the slot from the load addresses", () => {
    const r = verifyEngine(packElf(makeEngineElf({ slot: 26 })));
    expect(r.ok).toBe(true);
    expect(r.slot).toBe(26);
    expect(r.slotInferred).toBe(true);
  });

  it("accepts an effect and checks the kind against the plug", () => {
    const fx = packElf(makeEngineElf({ exports: ["initModule", "init", "onNoteOn", "onNoteOff", "renderFX"] }));
    expect(verifyEngine(fx, { slot: 58, kind: "fx" }).ok).toBe(true);
    const wrong = verifyEngine(fx, { slot: 58, kind: "drum" });
    expect(wrong.ok).toBe(false);
    expect(wrong.errors.join()).toMatch(/drum needs render/);
  });

  it("finds a bad marker and a bad header checksum", () => {
    const bytes = packElf(makeEngineElf());
    bytes[16 + 3] = 0xac;
    expect(verifyEngine(bytes, { slot: 58 }).errors.join()).toMatch(/marker 0xac/);
    const sum = packElf(makeEngineElf());
    sum[16 + 2]! ^= 1;
    expect(verifyEngine(sum, { slot: 58 }).errors.join()).toMatch(/Bad header checksum/);
  });

  it("refuses blocks outside the slot window", () => {
    const r = verifyEngine(packElf(makeEngineElf({ textSize: 0x1400 })), { slot: 58 });
    expect(r.ok).toBe(false);
    expect(r.errors.join()).toMatch(/outside slot 58.*Bad address/);
    expect(verifyEngine(packElf(makeEngineElf()), { slot: 26 }).errors.join()).toMatch(/outside slot 26/);
  });

  it("requires every export, and only one of render and renderFX", () => {
    const missing = verifyEngine(packElf(makeEngineElf({ exports: ["initModule", "init", "render"] })), { slot: 58 });
    expect(missing.errors.join()).toMatch(/missing exports: onNoteOn, onNoteOff/);
    const both = verifyEngine(
      packElf(makeEngineElf({ exports: ["initModule", "init", "onNoteOn", "onNoteOff", "render", "renderFX"] })),
      { slot: 58 },
    );
    expect(both.errors.join()).toMatch(/both render and renderFX/);
  });

  it("needs the export table at the slot base", () => {
    const bytes = packElf(makeEngineElf());
    bytes[16 + 16] = 0; // first byte of the magic
    expect(verifyEngine(bytes, { slot: 58 }).errors.join()).toMatch(/no export table/);
  });

  it("refuses teenage engineering's slots and slots above 90", () => {
    expect(verifyEngine(packElf(makeEngineElf({ slot: 61 })), { slot: 61 }).errors.join()).toMatch(/delay/);
    expect(verifyEngine(packElf(makeEngineElf({ slot: 87 })), { slot: 87 }).errors).toEqual([]);
    expect(verifyEngine(packElf(makeEngineElf({ slot: 90 })), { slot: 90 }).errors).toEqual([]);
    expect(verifyEngine(packElf(makeEngineElf({ slot: 91 })), { slot: 91 }).errors.join()).toMatch(/not proven safe/);
  });

  it("lets only the probe identity into an unproven slot", () => {
    const bytes = packElf(makeEngineElf({ slot: 91 }));
    expect(verifyEngine(bytes, { slot: 91, probe: true }).errors).toEqual([]);
    const probe = { memoryslot: 91, kind: "synth" as const, name: "host_probe", plug: { id: 62901 } };
    expect(verifyEngine(bytes, probe as Parameters<typeof verifyEngine>[1]).errors).toEqual([]);
    const other = { ...probe, name: "fuzz" };
    expect(verifyEngine(bytes, other as Parameters<typeof verifyEngine>[1]).errors.join()).toMatch(/not proven safe/);
  });

  it("reports a truncated stream", () => {
    const bytes = packElf(makeEngineElf());
    const r = verifyEngine(bytes.subarray(0, bytes.length - 20));
    expect(r.ok).toBe(false);
    expect(r.errors.join()).toMatch(/no FINAL block|truncated/);
  });
});
