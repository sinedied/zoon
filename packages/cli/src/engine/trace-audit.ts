/**
 * The trace audit (`opz crashcheck --trace`): the device bench run in bfin-elf-run with `--trace-insn --trace-register`,
 * its instruction and register stream checked for the two OP-Z hangs the simulator can't reproduce, as they happen,
 * where the static checks can't tell where a pointer points (a pointer loaded from memory):
 *
 * - speculative loads (dev/docs/engines.md rule 10): the core predicts branches and returns, and a load on the
 *   wrong path into the SPI2, SMC or MMR windows hangs it. Each executed conditional branch's other side is walked
 *   for WALK instructions, and each return or indirect jump whose target changed, from the target its predictor still
 *   holds (the last one, and as a warning any other seen): a load there through a P or I register is checked at the
 *   address the register holds at that moment.
 * - DDR loops (rule 12): an interrupt returning into a hardware loop that stores to external memory can hang the core
 *   (`buffer`, `helix` v7, EngineerZone q-a 607038), and a CSYNC or SSYNC between the loop's end and the next call into
 *   the code cures it. Each hardware loop's stores are checked at the address they write: into the slot (its statics)
 *   or the FX pool, then a CSYNC or SSYNC must run before the engine returns to the OS, as `buffer` and `otoh` end
 *   their renders (a call to the OS's callbacks before it, as `otoh`'s envelope update, plays on).
 *
 * The register values at an `insn:` line are the ones before that instruction (its own writes follow as `reg:` lines).
 */

import type { Finding, Level } from "./bench.ts";
import { parseListing } from "./static-checks.ts";

/** Instructions walked on a wrong path (the BF707's fetch and decode stages, with room). */
export const WALK = 8;

/** Windows a speculative load hangs the core in (cached as memory by the OS, or MMRs): dev/docs/firmware.md. */
export const HANG_WINDOWS: ReadonlyArray<readonly [number, number, string]> = [
  [0x1fc00000, 0x20000000, "core MMRs"],
  [0x20000000, 0x30000000, "system MMRs"],
  [0x40000000, 0x48000000, "SPI2 flash"],
  [0x70000000, 0x80000000, "SMC"],
];

/** Memory an engine may read on the OP-Z: L1 data, L2 and DDR. */
const MAPPED: ReadonlyArray<readonly [number, number]> = [
  [0x11800000, 0x11a10000],
  [0x08000000, 0x08100000],
  [0x80000000, 0x84000000],
];

/** The bench's external memory (DDR on the OP-Z): the FX pool at 0x81000000 and every slot window above it. Its
 * stack, voice states, buffers and parameters stand for L1 and L2. */
export const BENCH_EXTERNAL = { base: 0x81000000, size: 0x01000000 };

const REG_INDEX: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3, P4: 4, P5: 5, I0: 6, I1: 7, I2: 8, I3: 9 };
const LOAD_RE = /^(?:[RP][0-7](?:\.[LH])?)\s*=\s*[BW]?\[\s*(--)?\s*([PI][0-5])\b([^\]]*)\]/;
const STORE_RE = /^[BW]?\[\s*(--)?\s*([PI][0-5])\b([^\]]*)\]\s*=/;
const WRITE_RE = /^([PI][0-5])(?:\.[LH])?\s*(?:[-+]?=)(?!=)/;
const LSETUP_RE = /\bLSETUP\s*\(0x([0-9a-f]+)[^,]*,\s*0x([0-9a-f]+)/;
const JUMP_TO_RE = /\bJUMP(?:\.[SLX])?\s+0x([0-9a-f]+)/;
const BRANCH_RE = /^IF !?CC JUMP/;
const INDIRECT_RE = /\b(?:JUMP|CALL) \(P[0-5]\)/;
const SYNC_RE = /\b[CS]SYNC\b/;
const LEAVE_RE = /\bRT[SIXNE]\b|\bJUMP \(P/;

interface Access {
  part: string;
  reg: number;
  name: string;
  /** Pre-decrement (`[--P0]`), else the constant offset of `[P0 + off]` (0 with a post-modify). */
  pre: boolean;
  offset: number;
}

/** An engine instruction, parsed once. */
interface Insn {
  text: string;
  fn: string;
  next: number | undefined;
  loads: Access[];
  stores: Access[];
  /** P and I registers it writes (a post-modify too). */
  writes: number[];
  /** A conditional branch's target. */
  branch: number | null;
  /** A direct jump's target (followed on a wrong path). */
  jump: number | null;
  ret: boolean;
  indirect: boolean;
  /** RTS or CALL: a wrong path stops there. */
  stop: boolean;
  sync: boolean;
  leave: boolean;
}

interface Loop {
  top: number;
  bottom: number;
  fn: string;
  active: boolean;
  /** The external address this run of the loop stored to, or -1. */
  wrote: number;
}

/** One finding of the audit, counted over the trace: `key` names its site (merged across runs). */
export interface TraceHit {
  key: string;
  level: Level;
  check: string;
  fn: string;
  detail: string;
  count: number;
}

export interface TraceAuditReport {
  /** Engine instructions traced. */
  instructions: number;
  branches: number;
  returns: number;
  /** Returns and indirect jumps whose target wasn't their last one: a predictor holding the old one. */
  changed: number;
  /** Hardware loop runs, and those that stored to external memory. */
  loopRuns: number;
  ddrLoopRuns: number;
  hits: TraceHit[];
}

const hex = (v: number) => `0x${(v >>> 0).toString(16)}`;
const offsetOf = (rest: string) => {
  if (/\+\+|--/.test(rest)) return 0;
  const m = /([+-])\s*(0x[0-9a-f]+|\d+)\b/.exec(rest);
  return m ? (m[1] === "-" ? -1 : 1) * Number(m[2]) : 0;
};
const windowOf = (a: number) => HANG_WINDOWS.find(([lo, hi]) => a >= lo && a < hi)?.[2] ?? null;
const mapped = (a: number) => MAPPED.some(([lo, hi]) => a >= lo && a < hi);

/**
 * An audit over one trace: feed it every line (`line`), then read `finish()`. `listing` is the engine's objdump
 * listing (only its own code is walked), `slot` its window.
 */
export function traceAudit(listing: string, slot: { base: number; size: number }) {
  const insns = new Map<number, Insn>();
  const loops: Loop[] = [];
  /* every function in address order: local labels (an assembly loop's) split a function in objdump's listing */
  const all = [...parseListing(listing)].flatMap(([fn, list]) => list.map(([addr, text]) => ({ addr, text, fn })));
  all.sort((a, b) => a.addr - b.addr);
  all.forEach(({ addr, text, fn }, k) => {
    const parts = text.split("||").map((p) => p.trim().replace(/;$/, "").trim());
    const access = (re: RegExp) =>
      parts.flatMap((part) => {
        const m = re.exec(part);
        return m
          ? [{ part, reg: REG_INDEX[m[2]!]!, name: m[2]!, pre: !!m[1], offset: m[1] ? -4 : offsetOf(m[3]!) }]
          : [];
      });
    const writes = parts.flatMap((part) => {
      const w = WRITE_RE.exec(part) ?? (/\+\+|--/.test(part) ? /\[\s*(?:--)?\s*([PI][0-5])/.exec(part) : null);
      return w ? [REG_INDEX[w[1]!]!] : [];
    });
    const to = JUMP_TO_RE.exec(text);
    const isBranch = BRANCH_RE.test(text);
    insns.set(addr, {
      text: text.replace(/;$/, ""),
      fn,
      next: all[k + 1]?.addr,
      loads: access(LOAD_RE),
      stores: access(STORE_RE),
      writes,
      branch: isBranch && to ? Number.parseInt(to[1]!, 16) : null,
      jump: !isBranch && to && !/\bIF\b/.test(text) ? Number.parseInt(to[1]!, 16) : null,
      ret: /\bRTS\b/.test(text),
      indirect: INDIRECT_RE.test(text),
      stop: /\bRTS\b|\bCALL\b/.test(text),
      sync: SYNC_RE.test(text),
      leave: LEAVE_RE.test(text),
    });
    const m = LSETUP_RE.exec(text);
    if (m)
      loops.push({ top: Number.parseInt(m[1]!, 16), bottom: Number.parseInt(m[2]!, 16), fn, active: false, wrote: -1 });
  });

  const regs = new Array<number>(10).fill(0);
  const hits = new Map<string, TraceHit>();
  const lastTarget = new Map<number, number>();
  const targets = new Map<number, Set<number>>();
  let branch: { addr: number; target: number; fall: number | undefined; regs: number[] } | null = null;
  let leave: { addr: number; kind: string; regs: number[] } | null = null;
  let unsynced: Array<{ loop: Loop; wrote: number }> = [];
  /** A return or indirect jump while a loop waits for its CSYNC: returning to the OS if its target is outside. */
  let exit: { addr: number; text: string } | null = null;
  const r: Omit<TraceAuditReport, "hits"> = {
    instructions: 0,
    branches: 0,
    returns: 0,
    changed: 0,
    loopRuns: 0,
    ddrLoopRuns: 0,
  };

  const hit = (key: string, h: Omit<TraceHit, "count" | "key">) => {
    const old = hits.get(key);
    if (old) old.count++;
    else hits.set(key, { ...h, key, count: 1 });
  };

  /** Walk a wrong path from `from` with the registers `at` held when the core took it. */
  const walk = (from: number | undefined, at: number[], site: number, kind: string, stale: boolean) => {
    const written = new Set<number>();
    let a = from;
    for (let n = 0; n < WALK && a !== undefined; n++) {
      const ins = insns.get(a);
      if (!ins) return;
      for (const l of ins.loads) {
        if (written.has(l.reg) || l.pre) continue;
        const v = at[l.reg]! >>> 0;
        if (v <= 0xffff) continue;
        const addr = (v + l.offset) >>> 0;
        const win = windowOf(addr);
        if (!win && mapped(addr)) continue;
        const siteFn = insns.get(site)?.fn ?? "?";
        hit(`load ${site} ${a} ${stale}`, {
          level: win && !stale ? "error" : "warning",
          check: "speculative load",
          fn: ins.fn,
          detail:
            `${hex(a)}: ${l.part}, on the wrong path of the ${kind} at ${hex(site)} (${siteFn})` +
            `${stale ? ", if its predictor holds an older target" : ""}, through ${l.name} = ${hex(v)}: ` +
            `${hex(addr)}${win ? `, in the ${win}: a load there hangs the OP-Z` : ", outside L1, L2 and DDR"} ` +
            "(dev/docs/engines.md rule 10)",
        });
      }
      for (const w of ins.writes) written.add(w);
      if (ins.stop) return;
      a = ins.jump ?? ins.next;
    }
  };

  const onInsn = (pc: number) => {
    if (exit) {
      if (unsynced.length && !insns.has(pc)) {
        for (const { loop, wrote } of unsynced) {
          const where =
            wrote >= slot.base && wrote < slot.base + slot.size ? "the engine's slot (its statics)" : "the FX pool";
          hit(`ddr ${loop.top} ${exit.addr}`, {
            level: "error",
            check: "DDR loop",
            fn: loop.fn,
            detail:
              `the hardware loop at ${hex(loop.top)}..${hex(loop.bottom)} stores to external memory (${hex(wrote)}, ` +
              `${where}) and no CSYNC or SSYNC runs before ${exit.text} at ${hex(exit.addr)} returns to the OS: an ` +
              "interrupt returning into such a loop can hang the OP-Z. Keep per-block buffers on the stack, or " +
              "CSYNC after the loop (dev/docs/engines.md rule 12)",
          });
        }
        unsynced = [];
      }
      exit = null;
    }
    if (branch) {
      walk(pc === branch.target ? branch.fall : branch.target, branch.regs, branch.addr, "branch", false);
      r.branches++;
      branch = null;
    }
    if (leave) {
      const last = lastTarget.get(leave.addr);
      if (leave.kind === "return") r.returns++;
      if (last !== undefined && last !== pc) {
        r.changed++;
        walk(last, leave.regs, leave.addr, leave.kind, false);
      }
      const seen = targets.get(leave.addr) ?? new Set<number>();
      for (const t of seen) if (t !== pc && t !== last) walk(t, leave.regs, leave.addr, leave.kind, true);
      seen.add(pc);
      targets.set(leave.addr, seen);
      lastTarget.set(leave.addr, pc);
      leave = null;
    }
    const ins = insns.get(pc);
    for (const l of loops) {
      const inside = pc >= l.top && pc <= l.bottom;
      if (inside && !l.active) {
        l.active = true;
        l.wrote = -1;
        r.loopRuns++;
      } else if (!inside && l.active) {
        l.active = false;
        if (l.wrote >= 0) {
          r.ddrLoopRuns++;
          unsynced.push({ loop: l, wrote: l.wrote });
        }
      }
    }
    if (!ins) return;
    r.instructions++;
    if (ins.stores.length)
      for (const l of loops) {
        if (!l.active) continue;
        for (const st of ins.stores) {
          const addr = ((regs[st.reg]! >>> 0) + st.offset) >>> 0;
          if (addr >= BENCH_EXTERNAL.base && addr < BENCH_EXTERNAL.base + BENCH_EXTERNAL.size) l.wrote = addr;
        }
      }
    if (unsynced.length) {
      if (ins.sync) unsynced = [];
      else if (ins.leave) exit = { addr: pc, text: ins.text };
    }
    if (ins.branch !== null) branch = { addr: pc, target: ins.branch, fall: ins.next, regs: regs.slice() };
    else if (ins.ret) leave = { addr: pc, kind: "return", regs: regs.slice() };
    else if (ins.indirect) leave = { addr: pc, kind: "indirect jump or call", regs: regs.slice() };
  };

  return {
    /* tens of millions of lines a run: no regular expression on them */
    line(text: string) {
      if (text.startsWith("insn:")) {
        const k = text.indexOf("0x", 5);
        if (k > 0) onInsn(Number.parseInt(text.slice(k + 2, k + 10), 16));
      } else if (text.startsWith("reg:")) {
        const k = text.indexOf("wrote ");
        if (k < 0) return;
        const r = text.charCodeAt(k + 6);
        const d = text.charCodeAt(k + 7) - 48;
        if (text.charCodeAt(k + 8) !== 32 || d < 0) return;
        if (r === 80 && d <= 5) regs[d] = Number(text.slice(k + 11).trim()) >>> 0;
        else if (r === 73 && d <= 3) regs[6 + d] = Number(text.slice(k + 11).trim()) >>> 0;
      }
    },
    finish(): TraceAuditReport {
      return { ...r, hits: [...hits.values()] };
    },
  };
}

/** Several runs' audits (the cases split over simulators) as one. */
export function mergeAudits(reports: readonly TraceAuditReport[]): TraceAuditReport {
  const hits = new Map<string, TraceHit>();
  for (const h of reports.flatMap((x) => x.hits)) {
    const old = hits.get(h.key);
    if (old) old.count += h.count;
    else hits.set(h.key, { ...h });
  }
  const sum = (k: keyof Omit<TraceAuditReport, "hits">) => reports.reduce((n, x) => n + x[k], 0);
  return {
    instructions: sum("instructions"),
    branches: sum("branches"),
    returns: sum("returns"),
    changed: sum("changed"),
    loopRuns: sum("loopRuns"),
    ddrLoopRuns: sum("ddrLoopRuns"),
    hits: [...hits.values()],
  };
}

/** The audit's findings, errors first. */
export function auditFindings(report: TraceAuditReport): Finding[] {
  return report.hits
    .map((h) => ({
      level: h.level,
      check: h.check,
      function: h.fn,
      case: "",
      detail: `${h.detail} (${h.count} time${h.count === 1 ? "" : "s"})`,
    }))
    .sort((a, b) => (a.level === b.level ? 0 : a.level === "error" ? -1 : 1));
}
