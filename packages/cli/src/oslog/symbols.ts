/**
 * Names for the addresses in an OP-Z crash dump: the engine, function and instruction from this repository's engine
 * builds (build/<name>.elf and build/<name>.lst, by the engine's memory slot), teenage engineering's engines by slot,
 * and the OS's regions (dev/docs/firmware.md's map, dev/docs/engines.md's pools).
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, type ElfSymbol, parseElf32, SLOT_CLASSES, TE_SLOTS } from "@zoon/core";
import { listEngines, listInactiveEngines, listTestEngines, loadEngine } from "../engine/engine-dir.ts";
import { exists, hex, rel } from "../engine/util.ts";

export interface EngineSymbols {
  name: string;
  slot: number;
  /** The ELF's functions and objects; null when the engine has no build. */
  symbols: ElfSymbol[] | null;
  /** objdump's text of each instruction, by address (build/<name>.lst). */
  instructions: ReadonlyMap<number, string>;
  /** Where the names come from, and whether that build is the released one: shown once per dump. */
  source: string;
}

export interface Description {
  text: string;
  /** The engine the address is in, when it is one of ours (for its source note). */
  engine?: EngineSymbols;
}

/** The slot an address falls in (0–255), and its offset in the slot's window. */
export function slotAt(addr: number): { slot: number; offset: number } | null {
  for (const c of SLOT_CLASSES) {
    const end = c.base + (c.last - c.first + 1) * c.size;
    if (addr >= c.base && addr < end) {
      const i = Math.floor((addr - c.base) / c.size);
      return { slot: c.first + i, offset: addr - c.base - i * c.size };
    }
  }
  return null;
}

/** [first, end) → what it is. First match wins, so narrow ranges come first. */
const REGIONS: ReadonlyArray<readonly [number, number, string]> = [
  [0x8002c2ec, 0x8002c49a, "the OS's exception handler (its own frame, not a caller)"],
  [0x80000000, 0x8014206c, "the OS (code and data)"],
  [0x8014206c, 0x80c00000, "the OS's heap"],
  [0x11a00000, 0x11a0c000, "the OS's code in L1"],
  [0x11800000, 0x11802000, "the interrupt stack (8 KB, engines run on it)"],
  [0x117f0000, 0x11800000, "below the interrupt stack, where nothing is mapped: a stack overflow"],
  [0x8112b21c, 0x8132b21c, "the FX1 pool"],
  [0x8132b21c, 0x8136b21c, "the FX2 pool"],
  [0x8136b21c, 0x8156b21c, "the tape pool"],
  [0x8156b21c, 0x8156f21c, "the master pool"],
  [0x81000000, 0x815caea0, "the OS's data"],
  [0x80000000, 0x84000000, "DDR"],
];

/** The symbol containing `addr` (functions first), else the closest function before it. */
export function symbolAt(symbols: readonly ElfSymbol[], addr: number): { name: string; offset: number } | null {
  const named = symbols.filter((s) => s.type <= 2 && s.name && !s.name.startsWith(".") && !s.name.startsWith("$"));
  const inside = named
    .filter((s) => s.size > 0 && addr >= s.value && addr < s.value + s.size)
    .sort((a, b) => (b.type === 2 ? 1 : 0) - (a.type === 2 ? 1 : 0) || a.size - b.size);
  let s = inside[0];
  if (!s) {
    const before = named.filter((x) => x.type !== 1 && x.value <= addr).sort((a, b) => b.value - a.value);
    s = before[0];
  }
  if (!s) return null;
  return { name: s.name.replace(/^_/, ""), offset: addr - s.value };
}

const LST_LINE = /^\s*([0-9a-f]{8}):\t(?:[0-9a-f]{2} )+\s*\t(.+)$/;

export function parseListing(text: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const line of text.split("\n")) {
    const m = LST_LINE.exec(line);
    if (m) out.set(Number.parseInt(m[1]!, 16), m[2]!.replace(/\t+\/\*.*$/, "").trim());
  }
  return out;
}

function readOr<T>(path: string, f: (b: Buffer) => T): T | null {
  try {
    return exists(path) ? f(readFileSync(path)) : null;
  } catch {
    return null;
  }
}

/** The symbols of an engine folder's build, or null when its plug.json has no memory slot. */
export function loadEngineSymbols(dir: string): EngineSymbols | null {
  const e = loadEngine(dir);
  const slot = e.manifest.memoryslot;
  if (typeof slot !== "number") return null;
  const elfPath = join(e.build, `${e.name}.elf`);
  const symbols = readOr(elfPath, (b) => parseElf32(new Uint8Array(b)).symbols);
  const instructions = readOr(join(e.build, `${e.name}.lst`), (b) => parseListing(b.toString("utf8"))) ?? new Map();
  const built = readOr(join(e.build, `${e.name}.engine`), (b) => crc32(new Uint8Array(b)));
  const released = readOr(join(e.dir, "dist", `${e.name}.engine`), (b) => crc32(new Uint8Array(b)));
  let source: string;
  if (!symbols) source = `${e.name}: no ${rel(elfPath)} (run opz build ${rel(e.dir)} for names)`;
  else {
    const crc = built === null ? "no build engine file" : `CRC-32 ${hex(built).slice(2)}`;
    const vs =
      released === null ? "" : released === built ? ", the same as dist/" : `; dist/ is ${hex(released).slice(2)}`;
    source = `${e.name}: names from ${rel(elfPath)} (${crc}${vs}): right only if the OP-Z runs that build`;
  }
  return { name: e.name, slot, symbols, instructions, source };
}

/** Every engine of this repository with a memory slot: engines/, then the test and the inactive engines. */
export function repoEngineSymbols(): EngineSymbols[] {
  const out: EngineSymbols[] = [];
  for (const dir of [...listEngines(), ...listTestEngines(), ...listInactiveEngines()]) {
    try {
      const s = loadEngineSymbols(dir);
      if (s) out.push(s);
    } catch {
      // a folder with a broken plug.json names nothing
    }
  }
  return out;
}

export class Symbolizer {
  #engines: readonly EngineSymbols[];

  constructor(engines: readonly EngineSymbols[]) {
    this.#engines = engines;
  }

  /** What `addr` is: an engine's function (and instruction), a TE engine, an OS region, or nothing known. */
  describe(addr: number): Description[] {
    const at = hex(addr);
    if (addr < 0x1000) {
      return [{ text: `${at}: ${addr ? `address 0 + ${addr}, ` : ""}a NULL pointer${addr ? " plus an offset" : ""}` }];
    }
    const slot = slotAt(addr);
    if (slot) {
      const where = `slot ${slot.slot} + 0x${slot.offset.toString(16)}`;
      const te = TE_SLOTS[slot.slot];
      if (te) return [{ text: `${at}: teenage engineering's ${te} engine (${where})` }];
      const ours = this.#engines.filter((e) => e.slot === slot.slot);
      if (ours.length === 0) return [{ text: `${at}: ${where}, no engine of this repository uses that slot` }];
      return ours.map((engine) => {
        const sym = engine.symbols ? symbolAt(engine.symbols, addr) : null;
        const name = sym ? ` ${sym.name}+0x${sym.offset.toString(16)}` : "";
        const insn = engine.instructions.get(addr);
        return { text: `${at}: ${engine.name}${name}${insn ? `: ${insn}` : ""} (${where})`, engine };
      });
    }
    const region = REGIONS.find(([lo, hi]) => addr >= lo && addr < hi);
    return [{ text: `${at}: ${region ? region[2] : "no known region"}` }];
  }
}
