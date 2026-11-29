/**
 * Notes on the log lines that matter for engines: the OS's crash dump (main.cpp's exception handler 0x8002c2ec, then
 * callstack.cpp), the engine loader's errors (dlm.cpp) and the CPU overload killer. The handler logs the dump, copies
 * the log port's outgoing ring (the last 0x1BF0 bytes of log, the dump included) into the crash record the
 * bootloader saves as crash0N.log, and restarts [code 0x8002c472, 0x80028448]. It runs as an exception, above the USB
 * interrupt, so the dump most likely never reaches the live port [inferred]: crash0N.log (update mode, systeminfo/)
 * has it, for opz log --symbolize. A dump, as a unit wrote it (space v10, 2026-11-24):
 *
 *   main: exception caught iid: 0x00130026, arg: 0x00000000
 *   main: exc reason: ADI_EXC_DATA_CPLB_MISS
 *   main: DCPLB_FAULT_ADDR: 0x00000000.
 *   main: L1DM_DSTAT: 0x00030000.
 *   callstack: RETX: 0x81b6b866          the faulting instruction
 *   callstack: 0x8002c438                return addresses from the frame-pointer chain (here only the handler's)
 */

import type { Description, Symbolizer } from "./symbols.ts";

/** What each Blackfin exception means for an engine (ADI_EXC_<name>, as the OS logs it). */
const REASONS: Readonly<Record<string, string>> = {
  DATA_CPLB_MISS:
    "a load or store where no memory is mapped (the DCPLB address): a NULL or stray pointer, or a stack overflow",
  DATA_MISALIGNED: "a 16- or 32-bit load or store at a misaligned address (the DCPLB address)",
  DATA_PROT_VIOLATION: "a store to protected memory (the DCPLB address)",
  DATA_CPLB_MULTI_HIT: "a data address in two memory regions at once (the DCPLB address)",
  INSTR_CPLB_MISS:
    "a jump or call where no code is mapped (the ICPLB address): a bad function pointer or return address",
  INSTR_MISALIGNED: "a jump to an odd address",
  INSTR_PROT_VIOLATION: "code fetched from protected memory",
  INSTR_CPLB_MULTI_HIT: "a code address in two memory regions at once",
  INSTR_ACCESS_EXCEPTION: "an instruction fetch error",
  ILLEGAL_COMB: "an illegal instruction or combination of parallel instructions",
  SUPERVISOR: "an instruction the CPU refuses here",
  UNRECOVERABLE: "an exception inside the exception handler",
  WATCHPOINT: "a hardware watchpoint",
};

const HEX = "0x([0-9a-fA-F]{1,8})";
const RETX = new RegExp(`^RETX: ${HEX}`);
const RETURN = new RegExp(`^${HEX}$`);
const CAUGHT = new RegExp(`^exception caught iid: ${HEX}`);
const DCPLB = new RegExp(`^DCPLB_FAULT_ADDR: ${HEX}`);
const ICPLB = new RegExp(`^ICPLB_FAULT_ADDR: ${HEX}`);

type Rule = readonly [RegExp, (m: RegExpExecArray) => string[]];

/** Lines of the engine loader (dlm.cpp) and the voice allocator that point at an engine problem. */
const PLAIN: readonly Rule[] = [
  [/^Unrecoverable event, skipping callstack/, () => ["a second exception in the handler: no callstack"]],
  [
    /^cpu overload: kill notes/,
    () => [
      "the CPU overload killer faded notes out: over the budget, not a crash (opz cycles; engines.md § CPU budget)",
    ],
  ],
  [/^Bad header/, () => ["the engine file is damaged: rebuild and reinstall it"]],
  [/^Bad address/, () => ["a block outside the slot window: built for another memoryslot?"]],
  [/^DLM does not fit in memory/, () => ["the engine is bigger than its slot window"]],
  [
    /^Could not lookup symbols for engine/,
    () => ["an export is missing: initModule, init, onNoteOn, onNoteOff and render (or renderFX)"],
  ],
  [
    /^Got error -?\d+ when loading module|^Could not load engine/,
    () => ["the engine was not loaded (see the line before); initModule must return non-zero"],
  ],
];

export class CrashNotes {
  #sym: Symbolizer;
  #sources = new Set<string>();
  #rules: { callstack: readonly Rule[]; other: readonly Rule[] };

  constructor(symbolizer: Symbolizer) {
    this.#sym = symbolizer;
    this.#rules = {
      callstack: [
        [RETX, (m) => this.#where("faulting instruction ", m[1]!)],
        [RETURN, (m) => this.#where("return address ", m[1]!)],
      ],
      other: [
        [
          CAUGHT,
          (m) => [
            `a CPU exception (EXCAUSE 0x${(Number.parseInt(m[1]!, 16) & 0x3f).toString(16)}): ` +
              "the OP-Z restarts after this dump",
          ],
        ],
        [/^exc reason: ADI_EXC_(\w+)/, (m) => [REASONS[m[1]!] ?? `exception ${m[1]}`]],
        [DCPLB, (m) => this.#where("data address ", m[1]!)],
        [ICPLB, (m) => this.#where("code address ", m[1]!)],
        ...PLAIN,
      ],
    };
  }

  #where(prefix: string, addr: string): string[] {
    const found: Description[] = this.#sym.describe(Number.parseInt(addr, 16));
    const notes = found.map((d) => `${prefix}${d.text}`);
    for (const d of found) {
      if (d.engine && !this.#sources.has(d.engine.source)) {
        this.#sources.add(d.engine.source);
        notes.push(d.engine.source);
      }
    }
    return notes;
  }

  /** The notes for one log line (module and text as parseLine splits them); empty for most lines. */
  annotate(module: string | null, text: string): string[] {
    const callstack = module === "callstack";
    for (const [re, note] of callstack ? this.#rules.callstack : this.#rules.other) {
      const m = re.exec(callstack ? text.trim() : text);
      if (m) return note(m);
    }
    return [];
  }
}

/** Whether a line belongs to a crash dump (for opz log --symbolize, which shows only those and annotated lines). */
export function isDumpLine(module: string | null, text: string): boolean {
  if (module === "callstack") return true;
  return (
    module === "main" && /^(exception caught|exc reason|[DI]CPLB_FAULT_ADDR|L1[DI]M_[DI]STAT|Unrecoverable)/.test(text)
  );
}
