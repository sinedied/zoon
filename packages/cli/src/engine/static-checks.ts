/**
 * Static checks of an engine's device build (`bfin-elf-objdump -d`): instructions an engine must never run, writes
 * to the circular-addressing L registers, library division calls, the worst-case stack per entry point from the
 * call graph, and the hang trap (hangTraps).
 */

import type { Finding } from "./bench.ts";

const ENTRY_POINTS = ["initModule", "init", "onNoteOn", "onNoteOff", "render", "renderFX"];
const DIVISION_HELPERS = [
  "__divsi3",
  "__udivsi3",
  "__modsi3",
  "__umodsi3",
  "__divdi3",
  "__udivdi3",
  "__moddi3",
  "__umoddi3",
];
/** Stack per call: render runs on the OS's 10 KB interrupt stack after its own frames, and interrupts nest on it. */
export const STACK_WARN = 1024;
export const STACK_ERROR = 2048;

const FORBIDDEN: Array<[RegExp, string]> = [
  [/\bEXCPT\b/, "EXCPT raises an exception: the OS logs it and reboots"],
  [/\bEMUEXCPT\b/, "EMUEXCPT: emulation exception"],
  [/\bRAISE\b/, "RAISE raises an interrupt"],
  [/\bCLI\b/, "CLI masks every interrupt (audio, USB, timers)"],
  [/\bSTI\b/, "STI unmasks interrupts the OS has masked"],
  [/\bIDLE\b/, "IDLE stops the core until an interrupt"],
  [/\bRT[IXNE]\b/, "return from interrupt or exception: corrupts the OS's state"],
  [/\b(SYSCFG|SEQSTAT|RETI|RETX|RETN|RETE|EMUDAT)\s*=/, "writes a system register"],
  [/\b(FLUSH|FLUSHINV|IFLUSH)\b/, "cache flush"],
  [/ILLEGAL/, "objdump cannot decode it: data in .text or an illegal instruction"],
];

const FUNC_RE = /^([0-9a-f]{8}) <([^>]+)>:$/;
const INSN_RE = /^\s*([0-9a-f]+):\t[0-9a-f ]+\t(.*)$/;
const CALL_RE = /\bCALL 0x[0-9a-f]+ <([^>+]+)(\+0x[0-9a-f]+)?>/g;
const JUMP_RE = /\bJUMP(?:\.[LSX])? 0x[0-9a-f]+ <([^>+]+)(\+0x[0-9a-f]+)?>/;

const cname = (s: string) => (s.startsWith("_") ? s.slice(1) : s);

export function parseListing(text: string): Map<string, Array<[number, string]>> {
  const funcs = new Map<string, Array<[number, string]>>();
  let cur: Array<[number, string]> | null = null;
  for (const line of text.split("\n")) {
    const f = FUNC_RE.exec(line);
    if (f) {
      cur = [];
      funcs.set(cname(f[2]!), cur);
      continue;
    }
    const m = INSN_RE.exec(line);
    if (m && cur) {
      const insn = m[2]!.replace(/\/\*.*?\*\//g, "").trim();
      if (insn) cur.push([Number.parseInt(m[1]!, 16), insn]);
    }
  }
  return funcs;
}

function pushBytes(regs: string): number {
  let n = 0;
  for (const part of regs.split(",")) {
    const m = /\s*[RP](\d):(\d)\s*$/.exec(part);
    if (m) n += Number(m[1]) - Number(m[2]) + 1;
  }
  return 4 * n;
}

interface FuncInfo {
  frame: number;
  calls: Set<string>;
  tails: Set<string>;
  indirect: boolean;
}

function analyse(insns: Array<[number, string]>, name: string): FuncInfo {
  const info: FuncInfo = { frame: 0, calls: new Set(), tails: new Set(), indirect: false };
  for (const [, insn] of insns) {
    for (const part of insn.split("||")) {
      const link = /\bLINK 0x([0-9a-f]+)/.exec(part);
      if (link) info.frame += Number.parseInt(link[1]!, 16) + 8;
      const pushm = /\[--SP\] = \(([^)]*)\)/.exec(part);
      if (pushm) info.frame += pushBytes(pushm[1]!);
      else if (/\[--SP\] = [A-Z]/.test(part)) info.frame += 4;
      const adj = /\bSP \+= -0x([0-9a-f]+)/.exec(part) ?? /\bSP \+= -(\d+)/.exec(part);
      if (adj) info.frame += Number.parseInt(adj[1]!, adj[0].includes("0x") ? 16 : 10);
      for (const c of part.matchAll(CALL_RE)) info.calls.add(cname(c[1]!));
      if (/\bCALL \(P\d\)/.test(part)) info.indirect = true;
      const j = JUMP_RE.exec(part);
      if (j && cname(j[1]!) !== name) info.tails.add(cname(j[1]!));
    }
  }
  return info;
}

export interface StaticReport {
  stack: Record<string, number>;
  /** Entry points that reach a host callback (indirect call): add the host's stack to the estimate. */
  callbacks: string[];
  divisions: Record<string, string[]>;
  findings: Finding[];
}

export function staticChecks(listing: string): StaticReport {
  const funcs = parseListing(listing);
  const findings: Finding[] = [];
  const at = (fn: string, addr: number, insn: string) => `${fn} 0x${addr.toString(16)}: ${insn}`;
  for (const [fn, insns] of funcs) {
    for (const [addr, insn] of insns) {
      for (const part of insn.split("||")) {
        const hit = FORBIDDEN.find(([re]) => re.test(part));
        if (hit)
          findings.push({
            level: "error",
            check: "instruction",
            function: fn,
            case: "",
            detail: `${hit[1]} (${at(fn, addr, insn)})`,
          });
        if (/\bL[0-3]\s*=/.test(part)) {
          findings.push({
            level: "warning",
            check: "L register",
            function: fn,
            case: "",
            detail: `sets an L register (${at(fn, addr, insn)}): it must be 0 again before every return and call`,
          });
        }
      }
    }
  }
  const divisions: Record<string, string[]> = {};
  for (const [fn, insns] of funcs) {
    if (DIVISION_HELPERS.includes(fn)) continue;
    const used = new Set<string>();
    for (const [, insn] of insns)
      for (const c of insn.matchAll(CALL_RE)) if (DIVISION_HELPERS.includes(cname(c[1]!))) used.add(cname(c[1]!));
    if (used.size) divisions[fn] = [...used].sort();
  }

  const info = new Map([...funcs].map(([f, i]) => [f, analyse(i, f)]));
  const depth = new Map<string, number>();
  const reachesCallback = new Map<string, boolean>();
  const visiting = new Set<string>();
  const recursive = new Set<string>();
  const walk = (f: string): number => {
    if (depth.has(f)) return depth.get(f)!;
    const fi = info.get(f);
    if (!fi) return 0;
    if (visiting.has(f)) {
      recursive.add(f);
      return 0;
    }
    visiting.add(f);
    const below = Math.max(0, ...[...fi.calls].map(walk));
    const tail = Math.max(0, ...[...fi.tails].map(walk));
    reachesCallback.set(f, fi.indirect || [...fi.calls, ...fi.tails].some((c) => reachesCallback.get(c)));
    visiting.delete(f);
    const d = Math.max(fi.frame + below, tail);
    depth.set(f, d);
    return d;
  };
  for (const f of info.keys()) walk(f);
  const stack: Record<string, number> = {};
  for (const e of ENTRY_POINTS) {
    if (!depth.has(e)) continue;
    const n = depth.get(e)!;
    stack[e] = n;
    if (n > STACK_ERROR)
      findings.push({
        level: "error",
        check: "stack (static)",
        function: e,
        case: "",
        detail: `worst case ${n} bytes per call (limit ${STACK_ERROR})`,
      });
    else if (n > STACK_WARN)
      findings.push({
        level: "warning",
        check: "stack (static)",
        function: e,
        case: "",
        detail: `worst case ${n} bytes per call (warning above ${STACK_WARN})`,
      });
  }
  for (const f of recursive)
    findings.push({
      level: "warning",
      check: "recursion",
      function: f,
      case: "",
      detail: "recursive: the stack bound does not hold",
    });
  return { stack, callbacks: Object.keys(stack).filter((e) => reachesCallback.get(e)), divisions, findings };
}

/** The longest hardware loop hangTraps looks at, in instructions (the ones that hung the OP-Z had 4 to 8). */
export const HANG_TRAP_MAX = 16;

const PTR = "(?:P[0-5]|I[0-3]|FP|SP)";
const STORE_RE = new RegExp(`^[BW]?\\[\\s*(?:--)?\\s*(${PTR})\\b[^\\]]*\\]\\s*=`);
const ACCESS_RE = new RegExp(`\\[\\s*(?:--)?\\s*(${PTR})\\b[^\\]]*\\]`, "g");
const LSETUP_RE = /\bLSETUP\s*\(0x([0-9a-f]+)[^,]*,\s*0x([0-9a-f]+)/;

const parts = (insn: string) => insn.split("||").map((p) => p.trim().replace(/;$/, "").trim());

/**
 * Where a pointer register points at instruction i of a function, traced back through it (control flow ignored):
 * `X.H = 0x…` inside the slot's window is the slot, SP the stack, a sum of pointers (a base plus an index) the slot if
 * any of them is, else the stack if any is; a pointer loaded from memory or made from data is "other".
 */
function pointerOrigin(
  insns: Array<[number, string]>,
  i: number,
  reg: string,
  inSlot: (hi: number) => boolean,
  depth = 0,
): "slot" | "stack" | "other" {
  if (reg === "SP") return "stack";
  if (depth > 8) return "other";
  const high = new RegExp(`^${reg}\\.H\\s*=\\s*0x([0-9a-f]+)\\b`);
  const half = new RegExp(`^${reg}\\.[LH]\\s*=`);
  const def = new RegExp(`^${reg}\\s*(=|\\+=|-=)\\s*(.*)$`);
  for (let j = i - 1; j >= 0; j--) {
    for (const p of parts(insns[j]![1]).reverse()) {
      const h = high.exec(p);
      if (h) return inSlot(Number.parseInt(h[1]!, 16)) ? "slot" : "other";
      if (half.test(p)) continue;
      const m = def.exec(p);
      if (!m) continue;
      if (m[2]!.includes("[")) return "other";
      const srcs = new Set(m[2]!.match(new RegExp(`\\b${PTR}\\b`, "g")) ?? []);
      if (m[1] !== "=") srcs.add(reg);
      const from = [...srcs].map((s) => pointerOrigin(insns, j, s, inSlot, depth + 1));
      return from.includes("slot") ? "slot" : from.includes("stack") ? "stack" : "other";
    }
  }
  return "other";
}

/**
 * A hardware loop that stores through a pointer into the engine's slot (its statics, in external memory on the OP-Z),
 * with no CSYNC or SSYNC after it before control returns to the OS: after the loop in its function, or anywhere in
 * every caller on the way up to an entry point (control flow ignored, as `otoh` and `buffer` end their renders with
 * one; a function no call names is taken as called through a pointer by every function that calls one). An
 * interrupt returning into such a loop can hang the core (dev/docs/engines.md rule 12, `buffer`, `helix` v7). A
 * warning: only pointers the listing traces to the slot are seen (not one loaded from memory, such as a pointer in a
 * struct), so `opz crashcheck --trace`, which reads the address each store writes, is the check that counts.
 */
export function ddrLoops(listing: string, window: { base: number; size: number }): Finding[] {
  const lo = window.base >>> 16;
  const hi = (window.base + window.size - 1) >>> 16;
  const inSlot = (h: number) => h >= lo && h <= hi;
  const funcs = parseListing(listing);
  const sites = new Map<string, Array<[string, number]>>();
  for (const [fn, insns] of funcs)
    insns.forEach(([, x], k) => {
      for (const c of x.matchAll(CALL_RE)) {
        const callee = cname(c[1]!);
        sites.set(callee, [...(sites.get(callee) ?? []), [fn, k]]);
      }
    });
  const sync = (rows: Array<[number, string]>) => rows.some(([, x]) => /\b[CS]SYNC\b/.test(x));
  const viaPointer = [...funcs].filter(([, rows]) => rows.some(([, x]) => /\bCALL \(P/.test(x))).map(([f]) => f);
  /* a CSYNC after row k of fn (k < 0: anywhere in it), or in every caller up to an entry point */
  const synced = (fn: string, k: number, path: ReadonlySet<string>): boolean => {
    if (sync(funcs.get(fn)!.slice(k + 1))) return true;
    if (ENTRY_POINTS.includes(fn) || path.has(fn)) return false;
    const callers = sites.has(fn) ? [...new Set(sites.get(fn)!.map(([c]) => c))] : viaPointer;
    return callers.length > 0 && callers.every((c) => synced(c, -1, new Set([...path, fn])));
  };
  const findings: Finding[] = [];
  for (const [fn, insns] of funcs) {
    const at = new Map(insns.map(([a], k) => [a, k]));
    for (const [addr, insn] of insns) {
      const m = LSETUP_RE.exec(insn);
      if (!m) continue;
      const i0 = at.get(Number.parseInt(m[1]!, 16));
      const i1 = at.get(Number.parseInt(m[2]!, 16));
      if (i0 === undefined || i1 === undefined || i1 < i0) continue;
      const toSlot = insns.slice(i0, i1 + 1).some(([, x], k) =>
        parts(x).some((p) => {
          const st = STORE_RE.exec(p);
          return !!st && st[1] !== "SP" && st[1] !== "FP" && pointerOrigin(insns, i0 + k, st[1]!, inSlot) === "slot";
        }),
      );
      if (!toSlot || synced(fn, i1, new Set())) continue;
      findings.push({
        level: "warning",
        check: "DDR loop",
        function: fn,
        case: "",
        detail:
          `0x${addr.toString(16)}: a hardware loop stores to the engine's statics (in its slot, external memory on ` +
          "the OP-Z) and no CSYNC or SSYNC follows before control returns to the OS: an interrupt returning into " +
          "such a loop can hang the OP-Z. Keep per-block buffers on the stack, or CSYNC after the loop or at the " +
          "end of render (dev/docs/engines.md rule 12). `opz crashcheck --trace` checks every loop's stores at run " +
          "time",
      });
    }
  }
  return findings;
}

/**
 * The hang trap: a short hardware loop (up to HANG_TRAP_MAX instructions) with a multiply, a load from the engine's
 * slot (its tables and statics, in cached external memory) and, as its last instruction, a store alone in it to
 * memory outside the slot (the stack, a pointer argument, the voice state). In C, a per-block or per-note loop that
 * fills a small local array from the engine's own tables with a multiply. `fuse` v6–v11 (`fx_point`) and `nioh`
 * v7–v12 (the 3-bit levels) hung the OP-Z on it, each cured by writing the loop out (dev/docs/engines.md rule 11).
 */
export function hangTraps(listing: string, window: { base: number; size: number }): Finding[] {
  const lo = window.base >>> 16;
  const hi = (window.base + window.size - 1) >>> 16;
  const inSlot = (h: number) => h >= lo && h <= hi;
  const findings: Finding[] = [];
  for (const [fn, insns] of parseListing(listing)) {
    const at = new Map(insns.map(([a], k) => [a, k]));
    for (const [addr, insn] of insns) {
      const m = LSETUP_RE.exec(insn);
      if (!m) continue;
      const i0 = at.get(Number.parseInt(m[1]!, 16));
      const i1 = at.get(Number.parseInt(m[2]!, 16));
      if (i0 === undefined || i1 === undefined || i1 < i0 || i1 - i0 + 1 > HANG_TRAP_MAX) continue;
      const body = insns.slice(i0, i1 + 1);
      if (!body.some(([, x]) => x.includes("*"))) continue;
      const last = parts(body[body.length - 1]![1]);
      const store = last.length === 1 ? STORE_RE.exec(last[0]!) : null;
      if (!store || pointerOrigin(insns, i1, store[1]!, inSlot) === "slot") continue;
      const loads = body.some(([, x], k) =>
        parts(x).some(
          (p) =>
            !STORE_RE.test(p) &&
            [...p.matchAll(ACCESS_RE)].some((a) => pointerOrigin(insns, i0 + k, a[1]!, inSlot) === "slot"),
        ),
      );
      if (!loads) continue;
      findings.push({
        level: "error",
        check: "hang trap",
        function: fn,
        case: "",
        detail:
          `0x${addr.toString(16)}: a hardware loop of ${body.length} instructions loads the engine's own tables or ` +
          "statics, multiplies and ends on a store to the stack or another pointer, the shape that hung the OP-Z " +
          "(fuse v6–v11, nioh v7–v12). Write the loop out, or compute each value where it's read " +
          `(dev/docs/engines.md rule 11): ${body.map(([, x]) => x.replace(/;$/, "")).join(" ; ")}`,
      });
    }
  }
  return findings;
}
