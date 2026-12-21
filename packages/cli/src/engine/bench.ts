/**
 * The device bench (dev/sim/device): an engine's Blackfin build run bare-metal in bfin-elf-run, for `opz crashcheck`
 * and `opz cycles`. Generates bench.h (cases, layout, tables) and image.c (the slot image), builds the driver, runs it
 * and parses its output lines. `runBinaryBench` runs an `.engine` file as it is (its LDR blocks), for measuring
 * engines zoon has no source for, such as TE's, from a local copy: its work files go to a temporary directory
 * outside the repository and are removed after the run.
 */

import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Worker } from "node:worker_threads";
import {
  blocksFromElf,
  blocksWithGenome,
  inferSlot,
  LDR_FLAG,
  type LoadBlock,
  parseElf32,
  parseLdr,
  type SlotWindow,
  slotWindow,
} from "@zoon/core";
import { type BenchCase, MAX_VOICES } from "./cases.ts";
import { benchBuildDir, type DeviceBuild, deviceBuild } from "./device.ts";
import type { EngineDir } from "./engine-dir.ts";
import { workingSdk } from "./sdk.ts";
import { cArray, tablesSource } from "./tables.ts";
import type { Toolchain } from "./toolchain.ts";
import { mergeAudits, type TraceAuditReport } from "./trace-audit.ts";
import type { TraceJob } from "./trace-worker.ts";
import { paths, type RunResult, run, runOrThrow } from "./util.ts";

const HOST = { base: 0x80000000, size: 0x100000 };
/** All slot windows and, below them at 0x81000000, the 2 MB FX buffer. */
const SLOT_REGION = { base: 0x81000000, size: 0x01000000 };
/** Mapping 4 bytes at 4 stops the simulator from mapping low memory: a NULL access faults, as on the device. */
const NULL_PAGE = { base: 0x4, size: 0x4 };
const STREAM_WORDS = 20;

export const ENTRY_NAMES = ["initModule", "init", "onNoteOn", "onNoteOff", "render", "after the case"] as const;
const SAVED_REGS = ["R4", "R5", "R6", "R7", "P3", "P4", "P5", "FP"];

export type Level = "error" | "warning" | "note";

export interface Finding {
  level: Level;
  check: string;
  function: string;
  case: string;
  detail: string;
}

/** The callbacks the driver reports when an instrument's onNoteOn calls them (finding 15's `a`). */
const NOTE_ON_CALLS = ["sequencerSetValue", "sequencerGetValue", "updateParametersADSR", "updateParametersAHD"];
/** Driver finding codes ("F" lines). */
const FINDINGS: Record<number, [string, Level, (f: Record<string, number>, isFx: boolean) => string]> = {
  1: ["L register", "error", (f) => `L${f.a} = 0x${(f.b ?? 0).toString(16)} on return: the OS assumes L0-L3 = 0`],
  2: [
    "loop counter",
    "note",
    (f) => `LC${f.a} = ${f.b} on return (a hardware loop left early; harmless as GCC emits it)`,
  ],
  3: [
    "callee-saved",
    "error",
    (f) => `${SAVED_REGS[f.a!] ?? "?"} = 0x${(f.b ?? 0).toString(16)} on return, not restored`,
  ],
  4: [
    "stack pointer",
    "error",
    (f) => `SP = 0x${(f.a ?? 0).toString(16)} on return, expected 0x${(f.b ?? 0).toString(16)}`,
  ],
  5: [
    "state",
    "error",
    (f, fx) =>
      `${f.a === MAX_VOICES ? "a half-written state" : `voice ${f.a}`}: wrote state byte ${f.b}, past the ${fx ? 200 : 280}-byte area`,
  ],
  6: ["output buffer", "error", (f) => `wrote ${f.a ? "after" : "before"} the 128-value output buffer`],
  7: ["envelope", "error", (f) => `voice ${f.a}: wrote byte ${f.b} past the envelope record`],
  8: ["params", "error", (f) => `wrote params[${f.a}] (read-only)`],
  9: ["FX input", "error", () => "wrote the read-only FX input buffer"],
  10: ["FX buffer", "error", (f) => `wrote ${f.a} bytes past the end of the memRequest buffer`],
  11: ["code", "error", () => "the engine's export table, code or constants changed"],
  12: [
    "slot window",
    "error",
    (f) => `wrote 0x${(f.a ?? 0).toString(16)}, past its .bss (another engine's slot on the device)`,
  ],
  13: ["stack overflow", "error", () => "used the whole 8 KB test stack"],
  14: ["scratch", "warning", (f) => `used ${f.a} bytes of the scratch buffer (TE's engines use at most 256)`],
  15: [
    "OS call",
    "error",
    (f) =>
      `onNoteOn called ${NOTE_ON_CALLS[f.a ?? 0] ?? "a callback"}: an instrument's onNoteOn may call getSample only, ` +
      "the rest belongs in render (dev/docs/engines.md, rule 6)",
  ],
  16: [
    "input buffer",
    "error",
    (f) =>
      `wrote ${f.a ? `${(f.b ?? 0) + 1} words after` : `${f.b} words before`} the 128-value input buffer ` +
      "(on master the main mix, in place, with the OS's data around it)",
  ],
  17: [
    "tape state",
    "error",
    (f) =>
      `left 0x${(f.a ?? 0).toString(16)} in the state word at 0x18: TE's tape reads it after a plug switch as its ` +
      "place in the step, and its loop then sticks. A tape effect keeps that word 0 (dev/docs/known-bugs.md, KB-8)",
  ],
};

const EXCAUSE: Record<number, string> = {
  33: "undefined instruction",
  34: "illegal instruction combination",
  35: "data access protection violation",
  36: "misaligned data access",
  37: "unrecoverable event",
  38: "data access CPLB miss (unmapped memory)",
  42: "misaligned instruction",
  43: "instruction protection violation",
  44: "instruction CPLB miss",
  46: "supervisor resource used",
};

export interface CaseResult {
  case: BenchCase;
  voices: number;
  blocks: number;
  render: { n: number; min: number; max: number; sum: number };
  steady: { n: number; min: number; max: number; sum: number };
  block: { n: number; max: number; sum: number };
  noteOnMax: number;
  noteOffMax: number;
  /** The longest `init` call (an effect clearing its buffer there does it with interrupts masked). */
  initMax: number;
  callbackCycles: number;
  /** FNV-1a of every rendered block's output: the same for two builds that render the same bits. */
  outHash: number;
  /** With `dump`: every rendered block's output, interleaved stereo Q31 (gaps between retriggers as silence). */
  audio?: Int32Array;
  /** A soak case's "S" line. */
  soak?: SoakStats;
}

/** What a soak case did, and its costliest call and block. */
export interface SoakStats {
  seed: number;
  blocks: number;
  notes: number;
  steals: number;
  /** Note-ons followed by renders on their half-written states. */
  torn: number;
  /** Instrument note-ons on another plug's leftovers, init first. */
  reinits: number;
  /** Instrument note-ons from inside a stolen voice's render, between two voices' renders. */
  isrNotes: number;
  /** The costliest render call: its cycles, block, voice, the voice's track and the 18 parameter words then. */
  render: { cycles: number; block: number; voice: number; track: number; params: number[] };
  /** The costliest block: every voice's render together. */
  block: { cycles: number; block: number; voices: number };
}

/** A bench run of an engine image. */
export interface BenchRun {
  slot: number;
  initModuleCycles: number;
  memRequest: number;
  cases: CaseResult[];
  stacks: Record<string, number>;
  scratch: number;
  findings: Finding[];
  /** The simulator stopped: what reboots an OP-Z. `block`: the last progress line of a soak case before it. */
  crash: { message: string; case: string | null; torn: boolean; block?: number } | null;
  seconds: number;
}

/** A bench run of an engine built from its source. */
export interface BenchResult extends BenchRun {
  build: DeviceBuild;
}

type Layout = ReturnType<typeof layout>;

/** Engine image (slot base .. end of the last data block), fills (.bss), read-only ranges and the window's tail.
 * Without section names (an `.engine` file) nothing is checked as read-only. */
function layout(blocks: readonly LoadBlock[], base: number, size: number) {
  const data = blocks.filter((b) => b.kind === "data");
  const end = Math.max(...data.map((b) => b.target + b.payload.length));
  const image = new Uint8Array(end - base);
  for (const b of data) image.set(b.payload, b.target - base);
  const fills = blocks.filter((b) => b.kind === "fill").map((b) => [b.target, b.count] as const);
  const ro = data
    .filter((b) => /^\.(opz_exports|text|rodata)/.test(b.section ?? ""))
    .map((b) => [b.target, b.payload.length & ~3] as const);
  const last = Math.max(...blocks.map((b) => b.target + (b.kind === "data" ? b.payload.length : b.count)));
  const tailStart = ((last + 3) & ~3) >>> 0;
  return { image, fills, ro, tail: [tailStart, base + size - tailStart] as const };
}

function u32(v: number): string {
  return `${v >>> 0}u`;
}

export function benchHeader(
  window: SlotWindow,
  isFx: boolean,
  cases: readonly BenchCase[],
  torn: boolean,
  lay: Layout,
  dump = false,
  deep = true,
  onTape = false,
): string {
  const ranges = (rs: ReadonlyArray<readonly [number, number]>) =>
    (rs.length ? rs : [[window.base, 0] as const]).map(([a, n]) => `{ ${u32(a)}, ${u32(n)} }`).join(", ");
  const lines = [
    "/* Generated by opz crashcheck / opz cycles. */",
    `#define ENGINE_BASE ${u32(window.base)}`,
    `#define ENGINE_IS_FX ${isFx ? 1 : 0}`,
    `#define ENGINE_ON_TAPE ${onTape ? 1 : 0}`,
    `#define STATE_LIMIT ${isFx ? 200 : 280}`,
    `#define BENCH_TORN ${torn ? 1 : 0}`,
    `#define BENCH_DUMP ${dump ? 1 : 0}`,
    `#define SOAK_DEEP ${deep ? 1 : 0}`,
    `#define TAIL_START ${u32(lay.tail[0])}`,
    `#define TAIL_WORDS ${u32(Math.floor(lay.tail[1] / 4))}`,
    `static const BenchRange bench_fills[] = { ${ranges(lay.fills)} };`,
    `static const BenchRange bench_ro[] = { ${ranges(lay.ro)} };`,
    tablesSource(),
  ];
  cases.forEach((c, i) => {
    if (c.stream) lines.push(cArray("uint32_t", `bench_stream_${i}`, c.stream.flat().map(u32), 8));
  });
  lines.push(`static const BenchCase bench_cases[${cases.length}] = {`);
  cases.forEach((c, i) => {
    if (c.notes.length > MAX_VOICES) throw new Error(`case "${c.name}": more than ${MAX_VOICES} voices`);
    if (c.stream?.some((r) => r.length !== STREAM_WORDS))
      throw new Error(`case "${c.name}": stream rows need ${STREAM_WORDS} words`);
    const notes = [...c.notes, ...new Array(MAX_VOICES - c.notes.length).fill(255)];
    const pitch = [...c.pitch, ...new Array(MAX_VOICES - c.pitch.length).fill(0)];
    const raw = c.raw ?? [0, 0];
    if (c.soak && (c.soak.seed >>> 0 === 0 || c.soak.tracks.length !== Math.max(1, c.notes.length)))
      throw new Error(`case "${c.name}": a soak case needs a seed > 0 and a track per voice`);
    if (c.blocks > 0xffff) throw new Error(`case "${c.name}": more than 65535 blocks`);
    const soakTracks = [...(c.soak?.tracks ?? []), ...new Array(MAX_VOICES - (c.soak?.tracks.length ?? 0)).fill(0)];
    lines.push(`    /* ${i}: ${c.name.replaceAll("*/", "")} */`);
    lines.push(
      `    { { ${c.params.join(", ")} }, ${c.track}, ${c.velocity}, ${Math.max(1, c.notes.length)}, ${c.raw ? 1 : 0}, ` +
        `{ ${notes.join(", ")} }, { ${pitch.map(u32).join(", ")} }, ${c.blocks}, ${c.warmup}, ${c.releaseAt}, ` +
        `${c.knobs}, ${c.retrigger}, ${c.stream?.length ?? 0}, ${c.doubleOff ? 1 : 0}, ${c.fxKey ?? 255}, ` +
        `${c.quiet?.[0] ?? 0}, ${c.quiet?.[1] ?? 0}, ${c.loud ? 1 : 0}, ${c.wipe?.[1] ?? 0}, ${c.wipe?.[0] ?? 0}, ` +
        `${c.reinit ?? 0}, ` +
        `{ ${u32(raw[0])}, ${u32(raw[1])} }, ` +
        `${c.stream ? `bench_stream_${i}` : "0"}, ${u32(c.soak?.seed ?? 0)}, { ${soakTracks.join(", ")} } },`,
    );
  });
  lines.push("};");
  return `${lines.join("\n")}\n`;
}

/** An "A" line of BENCH_DUMP: 128 output values as hex words. */
export function parseAudioLine(line: string): Int32Array {
  const words = line.trim().split(/\s+/).slice(1);
  return Int32Array.from(words, (w) => Number.parseInt(w, 16) | 0);
}

export function parseLines(text: string) {
  const out = {
    audio: new Map<number, Int32Array[]>(),
    module: null as Record<string, number> | null,
    results: [] as Record<string, number>[],
    findings: [] as Record<string, number>[],
    stacks: null as Record<string, number> | null,
    errors: [] as string[],
    started: null as number | null,
    torn: null as Record<string, number> | null,
    soaks: new Map<number, Record<string, number>>(),
    /** The block of the last soak progress line ("P") of the case running. */
    block: null as number | null,
    done: false,
  };
  for (const line of text.split("\n")) {
    if (line.startsWith("A ")) {
      if (out.started === null) continue;
      const blocks = out.audio.get(out.started) ?? [];
      blocks.push(parseAudioLine(line));
      out.audio.set(out.started, blocks);
      continue;
    }
    const [tag, ...parts] = line.trim().split(/\s+/);
    if (!tag) continue;
    const kv: Record<string, number> = {};
    for (const p of parts) {
      const [k, v] = p.split("=");
      if (k && v !== undefined) kv[k] = Number(v);
    }
    if (tag === "M") out.module = kv;
    else if (tag === "R") out.results.push(kv);
    else if (tag === "F") out.findings.push(kv);
    else if (tag === "K") out.stacks = kv;
    else if (tag === "E") out.errors.push(parts.join(" "));
    else if (tag === "C") {
      out.started = kv.case ?? null;
      out.torn = null;
      out.block = null;
    } else if (tag === "P") out.block = kv.block ?? null;
    else if (tag === "S") out.soaks.set(kv.case ?? -1, kv);
    else if (tag === "T") out.torn = kv;
    else if (tag === "U") out.torn = null;
    else if (tag === "D") out.done = true;
  }
  return out;
}

function joinBlocks(blocks: readonly Int32Array[]): Int32Array {
  const out = new Int32Array(blocks.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of blocks) {
    out.set(b, at);
    at += b.length;
  }
  return out;
}

function symbolAt(tc: Toolchain, elf: string, pc: number): string | null {
  const r = run(tc.nm, ["-n", elf]);
  let best: [number, string] | null = null;
  for (const line of r.stdout.split("\n")) {
    const m = /^([0-9a-f]{8}) [tTwW] (\S+)$/.exec(line);
    if (!m) continue;
    const addr = Number.parseInt(m[1]!, 16);
    if (addr <= pc && (!best || addr >= best[0])) best = [addr, m[2]!.replace(/^_/, "")];
  }
  return best ? `${best[1]}+0x${(pc - best[0]).toString(16)}` : null;
}

interface BenchOptions {
  torn?: boolean;
  timeoutMs?: number;
  /** -D macros for the engine's build (a diagnostic build). */
  defines?: readonly string[];
  /** Return each case's output (CaseResult.audio): BENCH_DUMP in the driver. */
  dump?: boolean;
  /** false: a soak case renders 4 half-written states of a torn note-on, not all, and hashes no output (SOAK_DEEP). */
  deep?: boolean;
  /** A genome engine's genome (32 bytes) written into the slot image's genome block, as an install does. */
  genome?: Uint8Array;
}

/** The ELF's load blocks, with opts.genome in the genome block when given. */
function engineBlocks(elf: ReturnType<typeof parseElf32>, genome?: Uint8Array): LoadBlock[] {
  const blocks = blocksFromElf(elf);
  return genome ? blocksWithGenome(blocks, genome) : blocks;
}

/** Build the engine and the driver, run the cases in bfin-elf-run. */
export function runBench(
  e: EngineDir,
  tc: Toolchain,
  cases: readonly BenchCase[],
  opts: BenchOptions & { slot?: number } = {},
): BenchResult {
  const t0 = Date.now();
  const build = deviceBuild(e, tc, opts.slot, opts.defines, benchBuildDir(e));
  if (!build.report.ok)
    throw new Error(`the device build of ${e.name} does not verify:\n${build.report.errors.join("\n")}`);
  const elf = parseElf32(new Uint8Array(readFileSync(build.elf)));
  const lay = layout(engineBlocks(elf, opts.genome), build.window.base, build.window.size);
  const work = join(e.build, "bench");
  mkdirSync(work, { recursive: true });
  const img: Image = {
    name: e.name,
    slot: build.slot,
    window: build.window,
    isFx: e.kind === "fx",
    onTape: offeredOnTape(e),
    lay,
    elf: build.elf,
  };
  return { ...runImage(img, work, tc, cases, opts, t0), build };
}

const region = (r: { base: number; size: number }) => [
  "--memory-region",
  `0x${r.base.toString(16)},0x${r.size.toString(16)}`,
];

/** Cases cut to this many blocks in the trace audit (the trace slows the simulator about 50 times): each code path
 * runs within a case's first blocks. */
export const TRACE_BLOCKS = 8;

/** The cases, each cut to TRACE_BLOCKS blocks where that keeps its events (a release, retriggers, knob moves). Stream,
 * wipe, re-select and soak cases keep their length. */
export function traceCases(cases: readonly BenchCase[]): BenchCase[] {
  return cases.map((c) => {
    if (c.stream || c.wipe || c.reinit || c.soak || c.blocks <= TRACE_BLOCKS) return c;
    const blocks = Math.max(TRACE_BLOCKS, c.releaseAt + 2, c.warmup + 2);
    return blocks >= c.blocks ? c : { ...c, blocks };
  });
}

/** The trace audit's run (opz crashcheck --trace): the cases split over `jobs` simulators, each traced (instructions and
 * registers) into its own audit (trace-audit.ts), merged, with the runs' own checks. No renders of half-written
 * note-ons (the same code paths, the crash cases' job). Work files in build/bench/trace-jN. */
export async function traceBench(
  e: EngineDir,
  tc: Toolchain,
  cases: readonly BenchCase[],
  opts: BenchOptions & { slot?: number; jobs?: number } = {},
): Promise<BenchResult & { audit: TraceAuditReport }> {
  const t0 = Date.now();
  const build = deviceBuild(e, tc, opts.slot, opts.defines, benchBuildDir(e));
  if (!build.report.ok)
    throw new Error(`the device build of ${e.name} does not verify:\n${build.report.errors.join("\n")}`);
  const elf = parseElf32(new Uint8Array(readFileSync(build.elf)));
  const img: Image = {
    name: e.name,
    slot: build.slot,
    window: build.window,
    isFx: e.kind === "fx",
    onTape: offeredOnTape(e),
    lay: layout(engineBlocks(elf, opts.genome), build.window.base, build.window.size),
    elf: build.elf,
  };
  const listing = readFileSync(build.lst, "utf8");
  const bo: BenchOptions = { ...opts, torn: false };
  const jobs = Math.max(1, Math.min(opts.jobs ?? 1, cases.length));
  const chunks = Array.from({ length: jobs }, (_, j) => cases.filter((_, i) => i % jobs === j));
  const runs = await Promise.all(
    chunks.map(async (chunk, j) => {
      const work = join(e.build, "bench", `trace-j${j}`);
      mkdirSync(work, { recursive: true });
      const driver = buildDriver(img, work, tc, chunk, bo);
      const args = simArgs(driver);
      const job: TraceJob = {
        run: tc.run,
        args: [...args.slice(0, -1), "--trace-insn=on", "--trace-register=on", driver],
        listing,
        window: build.window,
      };
      const worker = new Worker(new URL("./trace-worker.ts", import.meta.url), { workerData: job });
      const [done] = (await once(worker, "message")) as [
        { code: number; stdout: string; stderr: string; report: TraceAuditReport },
      ];
      await worker.terminate();
      const r: RunResult = { code: done.code, stdout: done.stdout, stderr: done.stderr, timedOut: false };
      return { run: interpret(img, work, tc, chunk, r, bo, t0), audit: done.report };
    }),
  );
  const findings: Finding[] = [];
  const seen = new Set<string>();
  const stacks: Record<string, number> = {};
  for (const { run } of runs) {
    for (const f of run.findings) {
      const key = `${f.check}/${f.function}/${f.detail}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push(f);
    }
    for (const [k, v] of Object.entries(run.stacks)) stacks[k] = Math.max(stacks[k] ?? 0, v);
  }
  return {
    slot: build.slot,
    initModuleCycles: Math.max(...runs.map(({ run }) => run.initModuleCycles)),
    memRequest: runs[0]?.run.memRequest ?? 0,
    cases: runs.flatMap(({ run }) => run.cases),
    stacks,
    scratch: Math.max(...runs.map(({ run }) => run.scratch)),
    findings,
    crash: runs.find(({ run }) => run.crash)?.run.crash ?? null,
    seconds: (Date.now() - t0) / 1000,
    build,
    audit: mergeAudits(runs.map((x) => x.audit)),
  };
}

/** An `.engine` file's load blocks (LDR), and the slot whose window holds them. */
export function binaryImage(bytes: Uint8Array, slot?: number): { blocks: LoadBlock[]; slot: number } {
  const { blocks, errors } = parseLdr(bytes);
  if (errors.length) throw new Error(`not a valid .engine file: ${errors.join("; ")}`);
  const out: LoadBlock[] = blocks
    .filter((b) => !(b.flags & LDR_FLAG.ignore) && b.count > 0)
    .map((b) =>
      b.flags & LDR_FLAG.fill
        ? { kind: "fill", target: b.target, count: b.count }
        : { kind: "data", target: b.target, payload: b.payload },
    );
  if (!out.some((b) => b.kind === "data")) throw new Error("the .engine file loads no data");
  const s = slot ?? inferSlot(out.map((b) => [b.target, b.kind === "data" ? b.payload.length : b.count] as const));
  if (s === null) throw new Error("no slot window holds the engine's blocks: pass --slot");
  return { blocks: out, slot: s };
}

/** Run an `.engine` file as it is (no source, no build): measuring engines such as TE's from a local copy. The work
 * files (which hold the engine's bytes) live in a temporary directory, removed after the run. */
export function runBinaryBench(
  file: string,
  isFx: boolean,
  tc: Toolchain,
  cases: readonly BenchCase[],
  opts: BenchOptions & { slot?: number } = {},
): BenchRun {
  const t0 = Date.now();
  const { blocks, slot } = binaryImage(new Uint8Array(readFileSync(file)), opts.slot);
  const window = slotWindow(slot);
  const lay = layout(blocks, window.base, window.size);
  const work = mkdtempSync(join(tmpdir(), "opz-bench-"));
  try {
    return runImage(
      { name: basename(file), slot, window, isFx, onTape: false, lay, elf: null },
      work,
      tc,
      cases,
      opts,
      t0,
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** An effect offered on the tape track (trackmask bit 10). */
function offeredOnTape(e: EngineDir): boolean {
  return e.kind === "fx" && (Number(e.manifest.plug?.trackmask ?? 0) & 0x400) !== 0;
}

/** An engine image to run: built from source (its ELF, for naming a crash's address) or an `.engine` file's. */
interface Image {
  name: string;
  slot: number;
  window: SlotWindow;
  isFx: boolean;
  /** Offered on the tape track (trackmask bit 10): the bench checks the state word TE's tape reads after a switch. */
  onTape: boolean;
  lay: Layout;
  elf: string | null;
}

const simArgs = (driver: string) => [...region(NULL_PAGE), ...region(HOST), ...region(SLOT_REGION), driver];

function runImage(
  img: Image,
  work: string,
  tc: Toolchain,
  cases: readonly BenchCase[],
  opts: BenchOptions,
  t0: number,
): BenchRun {
  const driver = buildDriver(img, work, tc, cases, opts);
  const r = run(tc.run, simArgs(driver), { timeout: opts.timeoutMs ?? 900_000 });
  return interpret(img, work, tc, cases, r, opts, t0);
}

/** Write the driver's generated sources for these cases into `work` and build it. */
function buildDriver(img: Image, work: string, tc: Toolchain, cases: readonly BenchCase[], opts: BenchOptions): string {
  const { window, isFx, onTape, lay } = img;
  writeFileSync(
    join(work, "bench.h"),
    benchHeader(window, isFx, cases, !!opts.torn, lay, !!opts.dump, opts.deep ?? true, onTape),
  );
  const bytes = Array.from(lay.image, (v) => `0x${v.toString(16).padStart(2, "0")}`);
  writeFileSync(
    join(work, "image.c"),
    `/* Generated: the engine's slot image, byte for byte. */\n__attribute__((section(".engine_image"), used, aligned(4)))\n${cArray("unsigned char", "opz_engine_image", bytes, 16).replace("static ", "")}`,
  );
  const dev = paths().device;
  writeFileSync(
    join(work, "driver.ld"),
    readFileSync(join(dev, "driver.ld.in"), "utf8")
      .replaceAll("@BASE@", `0x${window.base.toString(16)}`)
      .replaceAll("@SIZE@", `0x${window.size.toString(16)}`)
      .replaceAll("@HOSTSIZE@", `0x${HOST.size.toString(16)}`)
      .replaceAll("@HOST@", `0x${HOST.base.toString(16)}`),
  );
  const driver = join(work, "driver.elf");
  runOrThrow(
    tc.gcc,
    [
      ...workingSdk.cflags.filter((f) => f !== "-Wextra"),
      "-I",
      paths().include,
      "-I",
      work,
      join(dev, "crt0.S"),
      join(dev, "checks.S"),
      join(dev, "driver.c"),
      join(work, "image.c"),
      "-nostdlib",
      "-nostartfiles",
      "-Wl,--gc-sections",
      "-T",
      join(work, "driver.ld"),
      "-o",
      driver,
      "-lgcc",
    ],
    "building the device bench",
  );
  return driver;
}

/** A finished bench run's output: its results, findings and, when the simulator stopped, the crash. */
function interpret(
  img: Image,
  work: string,
  tc: Toolchain,
  cases: readonly BenchCase[],
  r: RunResult & { stallMs?: number },
  opts: BenchOptions,
  t0: number,
): BenchRun {
  const { name, slot, isFx, elf: elfPath } = img;
  writeFileSync(
    join(work, "output.txt"),
    opts.dump ? r.stdout.replace(/^A .*\n/gm, "") + r.stderr : r.stdout + r.stderr,
  );
  const parsed = parseLines(r.stdout);
  const caseName = (i: number | undefined) =>
    i === undefined || i === 0xffff ? "initModule" : (cases[i]?.name ?? String(i));

  const findings: Finding[] = [];
  const seen = new Set<string>();
  for (const f of parsed.findings) {
    const key = `${f.code}/${f.entry}`;
    const def = FINDINGS[f.code ?? 0];
    if (!def || seen.has(key)) continue;
    seen.add(key);
    const entry = ENTRY_NAMES[f.entry ?? 0] ?? "?";
    findings.push({
      level: def[1],
      check: def[0],
      function: entry === "render" && isFx ? "renderFX" : entry,
      case: caseName(f.case),
      detail: def[2](f, isFx),
    });
  }

  let crash: BenchResult["crash"] = null;
  const block = parsed.block === null ? {} : { block: parsed.block };
  if (r.timedOut) {
    crash = {
      message: r.stallMs
        ? `the simulator printed nothing for ${Math.round(r.stallMs / 1000)} s (an endless loop?)`
        : `the simulator did not finish in ${Math.round((opts.timeoutMs ?? 900_000) / 1000)} s (an endless loop?)`,
      case: caseName(parsed.started ?? undefined),
      torn: !!parsed.torn,
      ...block,
    };
  } else if (parsed.errors.length) {
    throw new Error(`${name}: ${parsed.errors.join("; ")}`);
  } else if (r.code !== 0 || !parsed.done || parsed.results.length !== cases.length) {
    const text = r.stdout + r.stderr;
    const exc = /exception 0x([0-9a-f]+) at 0x([0-9a-f]+)/i.exec(text);
    const sig = /signal (\d+) \(([^)]*)\)/.exec(text);
    let what = "stopped without a report";
    if (exc) {
      const pc = Number.parseInt(exc[2]!, 16);
      const where = elfPath ? symbolAt(tc, elfPath, pc) : null;
      what = `${EXCAUSE[Number.parseInt(exc[1]!, 16)] ?? `exception 0x${exc[1]}`} at ${where ?? `0x${pc.toString(16)}`}`;
    } else if (sig) {
      what =
        sig[1] === "4"
          ? `signal 4 (${sig[2]}): an instruction the simulator can't run`
          : `signal ${sig[1]} (${sig[2]}): an access to unmapped memory (NULL page, wild pointer)`;
    }
    const lastLine = text
      .trim()
      .split("\n")
      .filter((l) => !/^[CRFTUKMDA] /.test(l))
      .slice(-1)[0];
    crash = {
      message: `${what}${parsed.torn ? ", rendering a state onNoteOn had only partly written" : ""}${!exc && !sig && lastLine ? ` (${lastLine.trim()})` : ""}`,
      case: caseName(parsed.started ?? undefined),
      torn: !!parsed.torn,
      ...block,
    };
  }

  const results: CaseResult[] = parsed.results.map((k, i) => ({
    case: cases[i]!,
    voices: k.voices ?? 0,
    blocks: k.blocks ?? 0,
    render: { n: k.render_n ?? 0, min: k.render_min ?? 0, max: k.render_max ?? 0, sum: k.render_sum ?? 0 },
    steady: { n: k.steady_n ?? 0, min: k.steady_min ?? 0, max: k.steady_max ?? 0, sum: k.steady_sum ?? 0 },
    block: { n: k.block_n ?? 0, max: k.block_max ?? 0, sum: k.block_sum ?? 0 },
    noteOnMax: k.on_max ?? 0,
    noteOffMax: k.off_max ?? 0,
    initMax: k.init_max ?? 0,
    callbackCycles: k.cb ?? 0,
    outHash: k.out ?? 0,
    ...(opts.dump ? { audio: joinBlocks(parsed.audio.get(i) ?? []) } : {}),
    ...(parsed.soaks.has(i) ? { soak: soakStats(parsed.soaks.get(i)!) } : {}),
  }));
  const stacks: Record<string, number> = {};
  for (const [k, name] of [
    ["module", "initModule"],
    ["init", "init"],
    ["on", "onNoteOn"],
    ["off", "onNoteOff"],
    ["render", isFx ? "renderFX" : "render"],
  ] as const) {
    if (parsed.stacks?.[k] !== undefined) stacks[name] = parsed.stacks[k];
  }
  return {
    slot,
    initModuleCycles: parsed.module?.cycles ?? 0,
    memRequest: parsed.module?.mem ?? 0,
    cases: results,
    stacks,
    scratch: parsed.stacks?.scratch ?? 0,
    findings,
    crash,
    seconds: (Date.now() - t0) / 1000,
  };
}

/** A soak case's "S" line. */
export function soakStats(k: Record<string, number>): SoakStats {
  return {
    seed: k.seed ?? 0,
    blocks: k.blocks ?? 0,
    notes: k.notes ?? 0,
    steals: k.steals ?? 0,
    torn: k.torn ?? 0,
    reinits: k.reinits ?? 0,
    isrNotes: k.isr ?? 0,
    render: {
      cycles: k.rmax ?? 0,
      block: k.rblock ?? 0,
      voice: k.rvoice ?? 0,
      track: k.rtrack ?? 0,
      params: Array.from({ length: 18 }, (_, i) => k[`w${String.fromCharCode(97 + i)}`] ?? 0),
    },
    block: { cycles: k.bmax ?? 0, block: k.bblock ?? 0, voices: k.bvoices ?? 0 },
  };
}

/** Run a program, killing it when it prints nothing for `stallMs` (an endless loop): `timedOut` then. */
function runWatched(cmd: string, args: string[], stallMs: number): Promise<RunResult & { stallMs: number }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    const out: string[] = [];
    const err: string[] = [];
    let timedOut = false;
    let timer: NodeJS.Timeout;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, stallMs);
    };
    arm();
    child.stdout.setEncoding("utf8").on("data", (d: string) => {
      out.push(d);
      arm();
    });
    child.stderr.setEncoding("utf8").on("data", (d: string) => err.push(d));
    child.on("error", (e) => err.push(String(e)));
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? (timedOut ? 124 : 1), stdout: out.join(""), stderr: err.join(""), timedOut, stallMs });
    });
  });
}

export interface SoakOptions {
  /** Simulators running at once, one case each. */
  jobs: number;
  slot?: number;
  /** -D macros for the engine's build (a diagnostic build). */
  defines?: readonly string[];
  /** A case that prints nothing for this long is stopped as a hang (default 120 s). */
  stallMs?: number;
  /** Called as each case ends, in the order they end. */
  onCase?: (index: number, run: BenchRun) => void;
  /** Every half-written state of each tear and the output hash (crashcheck --deep), not a sample of them. */
  deep?: boolean;
  /** A genome engine's genome (32 bytes) written into the slot image. */
  genome?: Uint8Array;
}

/** A soak run: every case's run merged, and every crash (a soak goes on past one). */
export interface SoakResult extends BenchResult {
  /** Every case that stopped, with its seed. */
  crashes: Array<NonNullable<BenchRun["crash"]> & { seed: number }>;
  jobs: number;
}

/** The soak (opz crashcheck --soak): the engine built once, each case in its own simulator, `jobs` at a time, each
 * case's driver in a work directory of its job (`build/bench/soak-jN`). */
export async function runSoak(
  e: EngineDir,
  tc: Toolchain,
  cases: readonly BenchCase[],
  opts: SoakOptions,
): Promise<SoakResult> {
  const t0 = Date.now();
  const build = deviceBuild(e, tc, opts.slot, opts.defines, benchBuildDir(e));
  if (!build.report.ok)
    throw new Error(`the device build of ${e.name} does not verify:\n${build.report.errors.join("\n")}`);
  const elf = parseElf32(new Uint8Array(readFileSync(build.elf)));
  const lay = layout(engineBlocks(elf, opts.genome), build.window.base, build.window.size);
  const img: Image = {
    name: e.name,
    slot: build.slot,
    window: build.window,
    isFx: e.kind === "fx",
    onTape: offeredOnTape(e),
    lay,
    elf: build.elf,
  };
  const runs: BenchRun[] = new Array(cases.length);
  const jobs = Math.max(1, Math.min(opts.jobs, cases.length));
  let next = 0;
  const worker = async (j: number) => {
    const work = join(e.build, "bench", `soak-j${j}`);
    mkdirSync(work, { recursive: true });
    while (next < cases.length) {
      const i = next++;
      const t = Date.now();
      const bo = { torn: true, deep: !!opts.deep };
      const driver = buildDriver(img, work, tc, [cases[i]!], bo);
      const r = await runWatched(tc.run, simArgs(driver), opts.stallMs ?? 120_000);
      runs[i] = interpret(img, work, tc, [cases[i]!], r, bo, t);
      opts.onCase?.(i, runs[i]);
    }
  };
  await Promise.all(Array.from({ length: jobs }, (_, j) => worker(j)));

  const findings: Finding[] = [];
  const seen = new Set<string>();
  const stacks: Record<string, number> = {};
  for (const r of runs) {
    for (const f of r.findings) {
      const key = `${f.check}/${f.function}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push(f);
    }
    for (const [k, v] of Object.entries(r.stacks)) stacks[k] = Math.max(stacks[k] ?? 0, v);
  }
  const crashes = runs.flatMap((r, i) => (r.crash ? [{ ...r.crash, seed: cases[i]!.soak?.seed ?? 0 }] : []));
  return {
    slot: build.slot,
    initModuleCycles: Math.max(...runs.map((r) => r.initModuleCycles)),
    memRequest: runs[0]?.memRequest ?? 0,
    cases: runs.flatMap((r) => r.cases),
    stacks,
    scratch: Math.max(...runs.map((r) => r.scratch)),
    findings,
    crash: crashes[0] ?? null,
    crashes,
    jobs,
    seconds: (Date.now() - t0) / 1000,
    build,
  };
}
