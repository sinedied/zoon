/**
 * Static checks of an engine's device build (`bfin-elf-objdump -d`): instructions an engine must never run, writes
 * to the circular-addressing L registers, library division calls, and the worst-case stack per entry point from the
 * call graph.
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
