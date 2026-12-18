/**
 * OP-Z `.engine` files: ADI LDR boot streams of 16-byte block headers. Pack a linked Blackfin ELF into one, and verify
 * one the way the OP-Z OS loader does before an install. Pure TS (no Node APIs): the app uses it too.
 *
 * Stream layout (dev/docs/engines.md, "File format and loader"):
 *
 *   FIRST|IGNORE  0x11a00000  count 0   argument = offset of the FINAL header
 *   data blocks   in the slot window    (export table at the slot base, then code, constants, data)
 *   FILL blocks   in the slot window    (.bss, value 0)
 *   FINAL         0x11a00000  count 0
 *
 * Header: u16 flags, u8 checksum (all 16 bytes XOR to 0), u8 0xAD, u32 target, u32 count, u32 argument.
 */

import type { EngineManifest } from "./manifest.ts";
import { inferSlot, isProbeIdentity, MAX_SAFE_SLOT, type SlotWindow, slotProblem, slotWindow } from "./slots.ts";

export const LDR_HEADER_SIZE = 16;
export const LDR_MARKER = 0xad;
export const LDR_FLAG = { final: 0x8000, first: 0x4000, ignore: 0x1000, fill: 0x0100 } as const;
/** Target of the stream's first and last headers: outside every slot, never loaded. */
export const LDR_STREAM_TARGET = 0x11a00000;
export const EXPORT_MAGIC = [0xfeed0ad1, 0xad1facef] as const;
export const REQUIRED_EXPORTS = ["initModule", "init", "onNoteOn", "onNoteOff"] as const;
const KNOWN_FLAGS = LDR_FLAG.final | LDR_FLAG.first | LDR_FLAG.ignore | LDR_FLAG.fill;
const MAX_EXPORTS = 64;
const EM_BLACKFIN = 106;

// ---- ELF ----------------------------------------------------------------------------------------------------------

export interface ElfSection {
  name: string;
  type: number;
  flags: number;
  addr: number;
  offset: number;
  size: number;
}

export interface ElfSymbol {
  name: string;
  value: number;
  size: number;
  /** STT_* (low nibble of st_info): 1 object, 2 function. */
  type: number;
}

export interface Elf32 {
  machine: number;
  entry: number;
  sections: ElfSection[];
  symbols: ElfSymbol[];
  bytes: Uint8Array;
}

const SHF_ALLOC = 0x2;
const SHT_SYMTAB = 2;
const SHT_NOBITS = 8;

function cstr(bytes: Uint8Array, at: number, limit = bytes.length): string {
  let end = at;
  while (end < limit && bytes[end] !== 0) end++;
  return String.fromCharCode(...bytes.subarray(at, end));
}

/** Parse a 32-bit little-endian ELF (sections and symbols only). Throws on anything else. */
export function parseElf32(bytes: Uint8Array): Elf32 {
  if (bytes.length < 52 || bytes[0] !== 0x7f || bytes[1] !== 0x45 || bytes[2] !== 0x4c || bytes[3] !== 0x46) {
    throw new Error("not an ELF file");
  }
  if (bytes[4] !== 1 || bytes[5] !== 1) throw new Error("only 32-bit little-endian ELF files are supported");
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const machine = v.getUint16(18, true);
  const entry = v.getUint32(24, true);
  const shoff = v.getUint32(32, true);
  const shentsize = v.getUint16(46, true);
  const shnum = v.getUint16(48, true);
  const shstrndx = v.getUint16(50, true);
  if (!shoff || !shnum) throw new Error("ELF file has no section headers");
  if (shoff + shnum * shentsize > bytes.length) throw new Error("ELF section headers are truncated");
  const raw = Array.from({ length: shnum }, (_, i) => {
    const o = shoff + i * shentsize;
    return {
      nameOff: v.getUint32(o, true),
      type: v.getUint32(o + 4, true),
      flags: v.getUint32(o + 8, true),
      addr: v.getUint32(o + 12, true),
      offset: v.getUint32(o + 16, true),
      size: v.getUint32(o + 20, true),
      link: v.getUint32(o + 24, true),
      entsize: v.getUint32(o + 36, true),
    };
  });
  const strtab = raw[shstrndx];
  const sections: ElfSection[] = raw.map((s) => ({
    name: strtab ? cstr(bytes, strtab.offset + s.nameOff) : "",
    type: s.type,
    flags: s.flags,
    addr: s.addr,
    offset: s.offset,
    size: s.size,
  }));
  const symbols: ElfSymbol[] = [];
  const symtab = raw.find((s) => s.type === SHT_SYMTAB);
  if (symtab && raw[symtab.link]) {
    const names = raw[symtab.link]!;
    const n = Math.floor(symtab.size / (symtab.entsize || 16));
    for (let i = 1; i < n; i++) {
      const o = symtab.offset + i * 16;
      if (o + 16 > bytes.length) break;
      const name = cstr(bytes, names.offset + v.getUint32(o, true));
      if (name) {
        symbols.push({
          name,
          value: v.getUint32(o + 4, true),
          size: v.getUint32(o + 8, true),
          type: bytes[o + 12]! & 15,
        });
      }
    }
  }
  return { machine, entry, sections, symbols, bytes };
}

// ---- blocks and packing -------------------------------------------------------------------------------------------

export type LoadBlock =
  | { kind: "data"; target: number; payload: Uint8Array; section?: string }
  | { kind: "fill"; target: number; count: number; section?: string };

/** The ELF's allocated, non-empty sections in address order: PROGBITS → data block, NOBITS (.bss) → FILL block. */
export function blocksFromElf(elf: Elf32): LoadBlock[] {
  if (elf.machine !== EM_BLACKFIN) throw new Error(`ELF machine ${elf.machine} is not Blackfin (${EM_BLACKFIN})`);
  const blocks: LoadBlock[] = [];
  for (const s of [...elf.sections].sort((a, b) => a.addr - b.addr)) {
    if (!(s.flags & SHF_ALLOC) || s.size === 0) continue;
    if (s.type === SHT_NOBITS) {
      blocks.push({ kind: "fill", target: s.addr, count: s.size, section: s.name });
    } else {
      if (s.offset + s.size > elf.bytes.length) throw new Error(`ELF section ${s.name} is truncated`);
      blocks.push({
        kind: "data",
        target: s.addr,
        payload: elf.bytes.slice(s.offset, s.offset + s.size),
        section: s.name,
      });
    }
  }
  if (blocks.length === 0) throw new Error("ELF file has no allocated sections");
  return blocks;
}

function writeHeader(
  out: Uint8Array,
  at: number,
  flags: number,
  target: number,
  count: number,
  argument: number,
): void {
  const v = new DataView(out.buffer, out.byteOffset + at, LDR_HEADER_SIZE);
  v.setUint16(0, flags, true);
  v.setUint8(2, 0);
  v.setUint8(3, LDR_MARKER);
  v.setUint32(4, target >>> 0, true);
  v.setUint32(8, count >>> 0, true);
  v.setUint32(12, argument >>> 0, true);
  let x = 0;
  for (let i = 0; i < LDR_HEADER_SIZE; i++) x ^= out[at + i]!;
  v.setUint8(2, x);
}

/** Pack load blocks into the `.engine` stream the OP-Z loader expects (TE's layout). */
export function packBlocks(blocks: readonly LoadBlock[]): Uint8Array {
  const body = blocks.reduce((n, b) => n + LDR_HEADER_SIZE + (b.kind === "data" ? b.payload.length : 0), 0);
  const out = new Uint8Array(LDR_HEADER_SIZE + body + LDR_HEADER_SIZE);
  const finalOffset = LDR_HEADER_SIZE + body;
  writeHeader(out, 0, LDR_FLAG.first | LDR_FLAG.ignore, LDR_STREAM_TARGET, 0, finalOffset);
  let at = LDR_HEADER_SIZE;
  for (const b of blocks) {
    if (b.kind === "data") {
      writeHeader(out, at, 0, b.target, b.payload.length, 0);
      out.set(b.payload, at + LDR_HEADER_SIZE);
      at += LDR_HEADER_SIZE + b.payload.length;
    } else {
      writeHeader(out, at, LDR_FLAG.fill, b.target, b.count, 0);
      at += LDR_HEADER_SIZE;
    }
  }
  writeHeader(out, at, LDR_FLAG.final, LDR_STREAM_TARGET, 0, 0);
  return out;
}

/** Linked engine ELF → `.engine` bytes. */
export function packElf(elfBytes: Uint8Array): Uint8Array {
  return packBlocks(blocksFromElf(parseElf32(elfBytes)));
}

// ---- parsing a stream ---------------------------------------------------------------------------------------------

export interface LdrBlock {
  index: number;
  /** Byte offset of the header in the file. */
  offset: number;
  flags: number;
  marker: number;
  /** XOR of the 16 header bytes: 0 when the checksum is right. */
  xor: number;
  target: number;
  count: number;
  argument: number;
  /** Payload (empty for FILL and header-only blocks). */
  payload: Uint8Array;
}

export function ldrBlockKind(flags: number): string {
  const all: Array<[number, string]> = [
    [LDR_FLAG.final, "FINAL"],
    [LDR_FLAG.first, "FIRST"],
    [LDR_FLAG.ignore, "IGNORE"],
    [LDR_FLAG.fill, "FILL"],
  ];
  const names = all.filter(([bit]) => flags & bit).map(([, n]) => n);
  if (flags & ~KNOWN_FLAGS & 0xffff) names.push(`0x${(flags & ~KNOWN_FLAGS & 0xffff).toString(16)}`);
  return names.length ? names.join("|") : "data";
}

const loads = (b: LdrBlock) => !(b.flags & LDR_FLAG.ignore) && b.count > 0;
const isFill = (b: LdrBlock) => (b.flags & LDR_FLAG.fill) !== 0;

/** Walk the headers. Structural problems (truncation, no FINAL block) come back as errors and warnings. */
export function parseLdr(bytes: Uint8Array): { blocks: LdrBlock[]; errors: string[]; warnings: string[] } {
  const blocks: LdrBlock[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 0;
  let final = false;
  while (off < bytes.length) {
    if (bytes.length - off < LDR_HEADER_SIZE) {
      errors.push(`truncated header at 0x${hex(off, 4)} (${bytes.length - off} bytes left)`);
      off = bytes.length;
      break;
    }
    const flags = v.getUint16(off, true);
    const count = v.getUint32(off + 8, true);
    let xor = 0;
    for (let i = 0; i < LDR_HEADER_SIZE; i++) xor ^= bytes[off + i]!;
    const plen = flags & LDR_FLAG.fill ? 0 : count;
    const start = off + LDR_HEADER_SIZE;
    const payload = bytes.subarray(start, Math.min(start + plen, bytes.length));
    if (payload.length < plen) {
      errors.push(`block ${blocks.length} at 0x${hex(off, 4)}: payload truncated (${payload.length} of ${plen} bytes)`);
    }
    blocks.push({
      index: blocks.length,
      offset: off,
      flags,
      marker: bytes[off + 3]!,
      xor,
      target: v.getUint32(off + 4, true),
      count,
      argument: v.getUint32(off + 12, true),
      payload,
    });
    off = start + plen;
    if (flags & LDR_FLAG.final) {
      final = true;
      break;
    }
  }
  if (!final) errors.push("stream has no FINAL block");
  else if (off < bytes.length) warnings.push(`${bytes.length - off} bytes after the FINAL block`);
  return { blocks, errors, warnings };
}

// ---- verification -------------------------------------------------------------------------------------------------

export interface EngineExport {
  name: string;
  namePtr: number;
  target: number;
}

export interface EngineReport {
  /** No errors: the OS loader would accept it and it is safe to install in its slot. */
  ok: boolean;
  errors: string[];
  warnings: string[];
  size: number;
  blocks: LdrBlock[];
  slot: number | null;
  slotInferred: boolean;
  window: SlotWindow | null;
  /** From the exports: render → instrument, renderFX → effect. */
  kind: "instrument" | "effect" | null;
  exports: EngineExport[];
  /** Bytes of the window used, from its base to the end of the last block. */
  used: number;
  payloadBytes: number;
  fillBytes: number;
}

export interface VerifyOptions {
  /** Slot to check against (default: inferred from the load addresses). */
  slot?: number;
  /** Expected engine kind: synth and drum need `render`, fx needs `renderFX`. */
  kind?: EngineManifest["kind"];
  /** The engine is the probe identity (isProbeIdentity): an unproven slot (90–255) is allowed. */
  probe?: boolean;
}

function hex(n: number, width = 8): string {
  return (n >>> 0).toString(16).padStart(width, "0");
}

/**
 * The checks of the OP-Z OS loader (0xAD marker, header checksum, every block inside the slot window, export table
 * magic, required exports by name), plus zoon's safety rules for the slot. Pass the manifest (or its slot and kind)
 * to check the engine against the plug that will install it.
 */
export function verifyEngine(
  bytes: Uint8Array,
  manifest?:
    | (Pick<EngineManifest, "memoryslot" | "kind"> & Partial<Pick<EngineManifest, "name" | "plug">>)
    | VerifyOptions,
): EngineReport {
  const opts: VerifyOptions =
    manifest && "memoryslot" in manifest
      ? { slot: manifest.memoryslot, kind: manifest.kind, probe: isProbeIdentity(manifest) }
      : (manifest ?? {});
  const { blocks, errors, warnings } = parseLdr(bytes);
  const rep: EngineReport = {
    ok: false,
    errors,
    warnings,
    size: bytes.length,
    blocks,
    slot: null,
    slotInferred: false,
    window: null,
    kind: null,
    exports: [],
    used: 0,
    payloadBytes: 0,
    fillBytes: 0,
  };
  const done = () => {
    rep.ok = rep.errors.length === 0;
    return rep;
  };
  if (blocks.length === 0) {
    rep.errors.push("empty file");
    return done();
  }

  for (const b of blocks) {
    const where = `block ${b.index} at 0x${hex(b.offset, 4)}`;
    if (b.marker !== LDR_MARKER)
      rep.errors.push(`${where}: marker 0x${hex(b.marker, 2)} is not 0xAD (OS: "Bad header")`);
    if (b.xor !== 0)
      rep.errors.push(`${where}: header bytes XOR to 0x${hex(b.xor, 2)}, not 0 (OS: "Bad header checksum")`);
    if (b.flags & ~KNOWN_FLAGS & 0xffff)
      rep.warnings.push(`${where}: flags 0x${hex(b.flags, 4)} unknown to the OS loader`);
    if (isFill(b) && b.argument !== 0)
      rep.warnings.push(`${where}: FILL value 0x${b.argument.toString(16)} (the OS zero-fills anyway)`);
  }
  const first = blocks[0]!;
  const last = blocks[blocks.length - 1]!;
  if (first.flags !== (LDR_FLAG.first | LDR_FLAG.ignore) || first.target !== LDR_STREAM_TARGET || first.count) {
    rep.warnings.push(
      `block 0 is ${ldrBlockKind(first.flags)} at 0x${hex(first.target)}: expected an empty FIRST|IGNORE header`,
    );
  }
  if (last.flags & LDR_FLAG.final && first.flags & LDR_FLAG.first && first.argument !== last.offset) {
    rep.warnings.push(
      `FIRST argument 0x${first.argument.toString(16)} is not the FINAL header's offset 0x${last.offset.toString(16)}`,
    );
  }

  const loaded = blocks.filter(loads);
  for (const b of loaded) {
    if (isFill(b)) rep.fillBytes += b.count;
    else rep.payloadBytes += b.count;
  }
  if (loaded.length === 0) {
    rep.errors.push("no loadable blocks");
    return done();
  }

  const ranges = loaded.map((b) => [b.target, b.count] as const);
  let slot = opts.slot ?? null;
  if (slot === null) {
    slot = inferSlot(ranges);
    rep.slotInferred = true;
    if (slot === null) {
      rep.errors.push(`no slot 0–${MAX_SAFE_SLOT} window holds the engine's blocks`);
      return done();
    }
  }
  let w: SlotWindow;
  try {
    w = slotWindow(slot);
  } catch (e) {
    rep.errors.push((e as Error).message);
    return done();
  }
  rep.slot = slot;
  rep.window = w;
  const problem = slotProblem(slot, { probe: opts.probe });
  if (problem && slot === 0) rep.warnings.push(problem);
  else if (problem) rep.errors.push(problem);

  const end = w.base + w.size;
  const mem = new Uint8Array(w.size);
  const written = new Uint8Array(w.size);
  const code = new Uint8Array(w.size);
  let outside = false;
  for (const b of loaded) {
    if (b.target < w.base || b.target + b.count > end) {
      outside = true;
      rep.errors.push(
        `block ${b.index}: 0x${hex(b.target)}–0x${hex(b.target + b.count)} is outside slot ${slot} ` +
          `(0x${hex(w.base)}–0x${hex(end)}) (OS: "Bad address")`,
      );
      continue;
    }
    const at = b.target - w.base;
    if (isFill(b)) {
      mem.fill(0, at, at + b.count);
    } else {
      mem.set(b.payload.subarray(0, b.count), at);
      code.fill(1, at, at + b.count);
    }
    written.fill(1, at, at + b.count);
  }
  const spans = loaded.map((b) => [b.target, b.target + b.count, b.index] as const).sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < spans.length; i++) {
    if (spans[i]![0] < spans[i - 1]![1]) rep.warnings.push(`blocks ${spans[i - 1]![2]} and ${spans[i]![2]} overlap`);
  }
  rep.used = Math.max(...loaded.map((b) => b.target + b.count)) - w.base;
  if (outside) return done();

  const readable = (addr: number, n: number) =>
    addr >= w.base && addr + n <= end && written.subarray(addr - w.base, addr - w.base + n).every((x) => x === 1);
  const u32 = (addr: number) => new DataView(mem.buffer).getUint32(addr - w.base, true);
  const name = (addr: number): string | null => {
    if (addr < w.base || addr >= end) return null;
    let s = "";
    for (let a = addr - w.base; a < w.size && written[a] && s.length <= 64; a++) {
      if (mem[a] === 0) return s;
      s += String.fromCharCode(mem[a]!);
    }
    return null;
  };

  if (loaded[0]!.target !== w.base || isFill(loaded[0]!)) {
    rep.warnings.push(`the first loaded block is not at the slot base 0x${hex(w.base)}`);
  }
  if (!readable(w.base, 8) || u32(w.base) !== EXPORT_MAGIC[0] || u32(w.base + 4) !== EXPORT_MAGIC[1]) {
    rep.errors.push(`no export table (magic feed0ad1 ad1facef) at the slot base 0x${hex(w.base)}`);
    return done();
  }
  let terminated = false;
  for (let i = 0, addr = w.base + 8; i < MAX_EXPORTS && readable(addr, 8); i++, addr += 8) {
    const namePtr = u32(addr);
    const target = u32(addr + 4);
    if (namePtr === 0) {
      terminated = true;
      break;
    }
    const n = name(namePtr);
    if (n === null) rep.errors.push(`export name pointer 0x${hex(namePtr)} is not a string inside the slot`);
    rep.exports.push({ name: n ?? `<0x${hex(namePtr)}>`, namePtr, target });
  }
  if (!terminated) rep.errors.push("the export table has no {0, 0} terminator");
  for (const e of rep.exports) {
    if (e.target < w.base || e.target >= end)
      rep.errors.push(`export ${e.name} → 0x${hex(e.target)} is outside the slot`);
    else if (!code[e.target - w.base])
      rep.warnings.push(`export ${e.name} → 0x${hex(e.target)} is not in a data block`);
  }
  const names = rep.exports.map((e) => e.name);
  const missing = REQUIRED_EXPORTS.filter((n) => !names.includes(n));
  if (missing.length) rep.errors.push(`missing exports: ${missing.join(", ")} (OS: "Could not lookup symbols")`);
  const render = names.includes("render");
  const renderFX = names.includes("renderFX");
  if (render && renderFX) rep.errors.push("exports both render and renderFX");
  else if (!render && !renderFX) rep.errors.push("exports neither render (instrument) nor renderFX (effect)");
  else rep.kind = render ? "instrument" : "effect";
  if (rep.kind && opts.kind) {
    const want = opts.kind === "fx" ? "effect" : "instrument";
    if (rep.kind !== want) rep.errors.push(`plug kind ${opts.kind} needs ${want === "effect" ? "renderFX" : "render"}`);
  }
  return done();
}
