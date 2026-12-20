import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EngineKind } from "@zoon/core";
import { verifyEngine } from "@zoon/core";
import { writeWav } from "../ab/wav.ts";
import type { Command } from "../command.ts";
import { type BenchRun, type CaseResult, runBench, runBinaryBench } from "../engine/bench.ts";
import { cycleCases } from "../engine/cases.ts";
import { DEFINE_RE } from "../engine/device.ts";
import { fxTrack, loadEngine, rel } from "../engine/engine-dir.ts";
import { GENOME_OPTIONS, GENOME_USAGE, genomeOptions } from "../engine/genomes.ts";
import { type PoolTraffic, poolTraffic } from "../engine/sim.ts";
import { requireToolchain } from "../engine/toolchain.ts";
import { EXIT, guard, parse, table, UsageError } from "../engine/util.ts";

/** Cycles per sample per voice an instrument can afford: the OS kills notes above 265,000 cycles three blocks running
 * (290,000 in one) for its whole instrument stage, of which its own work takes ~61,500 with 19 voices sounding.
 * Effects: per sample, the same ballpark as a voice (target), never above `fxMax` in any block. Master: TE's chorus
 * costs 116.2 per sample in every block, P1 0 included (no branch: dev/docs/cpu.md § Master), and every project runs
 * it; an effect in its place that stays under it adds nothing, and never above the FX target in any block. */
export const BUDGET = {
  target: 150,
  steady: 167,
  block: 188,
  fxTarget: 150,
  fxMax: 200,
  masterTarget: 116,
  masterMax: 116,
} as const;

/** An effect's budget on its track: master's is TE's chorus's cost, the others' an instrument voice's. */
export function fxBudget(track: number): { target: number; max: number; label: string } {
  return track === 11
    ? { target: BUDGET.masterTarget, max: BUDGET.masterMax, label: "master (TE's chorus: 116 in every block)" }
    : { target: BUDGET.fxTarget, max: BUDGET.fxMax, label: "effect" };
}

function fxBudgetText(b: { target: number; max: number; label: string }): string {
  return b.target === b.max ? `${b.label}: at most ${b.max}` : `${b.label}: target ${b.target}, at most ${b.max}`;
}

/** The most bytes an effect may write to its pool in one renderFX call, the first blocks after init and those after
 * the OS zeroed the pool (a third STOP press: no init, the effect rebuilds what it keeps there) included. A bulk
 * clear or copy in the audio callback costs far more on the OP-Z than the simulator counts (space clearing 64 KB a
 * block: over 1,000 cycles per sample on the device, 312 simulated; it hung the unit). Distinct 32-byte lines: a
 * buffer rewritten every block stays in the data cache, a partial write still moves a line. space's blocks write up to
 * 8.6 KB of lines, its old bulk clear 65 KB. */
export const POOL_WRITE_MAX = 16384;

const usage = `usage: opz cycles <engine-dir> [--quick] [--define NAME[=VALUE]]... [--genome G | --genomes N [--genome-seed S]]
                  [--release-sdk] [--dump DIR] [--toolchain DIR] [--json]
       opz cycles --binary FILE.engine [--kind synth|drum|fx] [--track NAME] [--slot N] [--quick] [--dump DIR] [--json]

Measure the engine's Blackfin cycles in the GNU Blackfin simulator (bfin-elf-run), on its device build: every case
(P1/P2 corners, knobs moving, a release, ${19} voices at once; synths also up to the top notes, past Nyquist and
with the LFO on pitch; effects with notes on their track, every FX key with the knobs moving, the OS's LFO and
word streams, a long random walk with key changes, the input going silent and coming back, on master a full-scale
input) reports the cycles per sample of one render call, mean (steady state) and max. Budgets per sample:
instruments target ${BUDGET.target} per voice, ~${BUDGET.steady} sustained and ~${BUDGET.block} in any single block before
the OS starts killing notes; effects target ${BUDGET.fxTarget}, at most ${BUDGET.fxMax} in any block; an effect for the
master track alone (it runs on track 11, out = NULL, in place) at most ${BUDGET.masterMax} in every block, what TE's
chorus costs there. The simulator counts one cycle per instruction or parallel bundle, plus fixed extra cycles for
a few (a jump 5, a branch taken 5 or 9, a predicted one not taken 9, a multi-register push 14 and pop 11, LINK 3, a
32-bit multiply 3) and no pipeline stalls: treat the numbers as a floor. Memory isn't timed: an effect's pool is in
the OP-Z's external memory, where each access can cost many cycles; for effects the "pool" line counts, on the host,
the accesses and 32-byte lines its costliest FX key makes per block (keep per-block buffers on the stack), and the
"pool writes" line the most bytes one block writes to the pool (distinct 32-byte lines), the first blocks after init
and after the OS zeroes the pool (a third STOP press, no init) included: over ${POOL_WRITE_MAX / 1024} KB fails (a bulk clear in renderFX; clear in init or read lines as silence until written).

  --release-sdk     measure the engine built with plug.json's SDK, keeping the current bench
  --quick           fewer blocks per case (24, effects' extra cases 48)
  --define NAME[=V] a C macro for a diagnostic build (repeatable), as opz build
  --slot N          link for another slot than plug.json's (SDK templates have none); with --binary, the slot the
                    file loads into (default: the window that holds its blocks)
  --binary FILE     measure an .engine file as it is, without its source: an engine zoon didn't build (TE's,
                    from a local backup). Its bytes stay in a temporary directory, removed after the run
  --kind KIND       with --binary: synth, drum or fx (default: fx for an effect, synth for an instrument)
  --track NAME      with --binary and an effect: fx1 (default), fx2, tape or master
${GENOME_USAGE}: the
                   slot image's genome block rewritten as an install does; with --genomes, a line each and the worst
  --dump DIR        also write each case's device output as a WAV in DIR (NN-<case>.wav, 32-bit stereo, 44.1 kHz;
                    a gap between retriggers as silence): what the device build renders, an .engine file's too
  --toolchain DIR   the bfin-elf toolchain (default: $OPZ_BFIN_TOOLCHAIN or ~/opt/bfin-elf)
  --json            print the results as JSON, with each case's output hash (outHash): two builds of an engine
                    with the same hashes render the same bits on the device build (its inline asm against a copy
                    with the asm turned off, say), which the goldens can't show

exit: 0 within budget, 1 over budget, a block writing over ${POOL_WRITE_MAX / 1024} KB to the pool, crashed or build failed, 2 usage, 3 no
toolchain (dev/toolchain/setup.sh)`;

export interface CycleSummary {
  case: string;
  group: string;
  voices: number;
  meanPerSample: number;
  maxPerSample: number;
  verdict: "ok" | "tight" | "over";
  /** The case's output hash (8 hex digits): equal across builds that render the same bits. */
  outHash: string;
}

export function summarise(c: CaseResult, isFx: boolean, track = 8): CycleSummary {
  const steady = c.steady.n ? c.steady.sum / c.steady.n : c.render.n ? c.render.sum / c.render.n : 0;
  const mean = steady / 64;
  const max = c.render.max / 64;
  const fx = fxBudget(track);
  const verdict = isFx
    ? max <= fx.target
      ? "ok"
      : max <= fx.max
        ? "tight"
        : "over"
    : max <= BUDGET.target
      ? "ok"
      : mean <= BUDGET.steady && max <= BUDGET.block
        ? "tight"
        : "over";
  return {
    case: c.case.name,
    group: c.case.group,
    voices: c.voices,
    meanPerSample: Math.round(mean * 10) / 10,
    maxPerSample: Math.round(max * 10) / 10,
    verdict,
    outHash: c.outHash.toString(16).padStart(8, "0"),
  };
}

export function cyclesReport(r: BenchRun, isFx: boolean, track = 8) {
  const cases = r.cases.map((c) => summarise(c, isFx, track));
  const worstMax = Math.max(0, ...cases.map((c) => c.maxPerSample));
  const worstMean = Math.max(0, ...cases.map((c) => c.meanPerSample));
  const meanAll = cases.length
    ? Math.round((cases.reduce((n, c) => n + c.meanPerSample, 0) / cases.length) * 10) / 10
    : 0;
  const verdict = cases.some((c) => c.verdict === "over")
    ? "over"
    : cases.some((c) => c.verdict === "tight")
      ? "tight"
      : "ok";
  return { cases, worstMax, worstMean, meanAll, verdict };
}

export default {
  summary: "Blackfin cycles per sample of the device build, per case, against the OP-Z's budget",
  usage,
  run: (args) =>
    guard(usage, async () => {
      const { values, positionals } = parse(
        args,
        {
          "release-sdk": { type: "boolean" },
          quick: { type: "boolean" },
          toolchain: { type: "string" },
          slot: { type: "string" },
          json: { type: "boolean" },
          define: { type: "string", multiple: true },
          binary: { type: "string" },
          kind: { type: "string" },
          track: { type: "string" },
          dump: { type: "string" },
          ...GENOME_OPTIONS,
        },
        1,
      );
      if (values.binary) {
        if (values["release-sdk"]) throw new UsageError("--release-sdk needs engine source, not --binary");
        if (values.define) throw new UsageError("--define builds an engine from its source: not with --binary");
        return binary(values);
      }
      if (values.kind || values.track) throw new UsageError("--kind and --track go with --binary");
      if (!positionals[0]) throw new UsageError("missing <engine-dir>");
      const e = loadEngine(positionals[0], values["release-sdk"]);
      const slot = values.slot === undefined ? undefined : Number(values.slot);
      if (slot !== undefined && !Number.isInteger(slot)) throw new UsageError("--slot must be a number");
      if (slot === undefined && e.template) throw new UsageError("an SDK template has no slot: pass --slot N");
      const tc = requireToolchain(values.toolchain, true);
      const isFx = e.kind === "fx";
      const defines = values.define ?? [];
      for (const d of defines) if (!DEFINE_RE.test(d)) throw new UsageError(`--define ${d}: NAME or NAME=VALUE`);
      const track = fxTrack(e);
      const genomes = await genomeOptions(values, e.manifest.genome);
      if (genomes && genomes.length > 1) {
        if (values.dump) throw new UsageError("--dump goes with a single genome");
        const runs = genomes.map((g) => {
          const r = runBench(e, tc, cycleCases(e.kind, values.quick, track), { slot, defines, genome: g.bytes });
          return { genome: g.hex, label: g.label, crash: r.crash, ...cyclesReport(r, isFx, track) };
        });
        const worst = runs.reduce((a, r) => (r.worstMax > a.worstMax ? r : a), runs[0]!);
        const failed = runs.some((r) => r.crash || r.verdict === "over");
        if (values.json) {
          console.log(JSON.stringify({ engine: e.name, budget: BUDGET, genomes: runs }, null, 2));
        } else {
          console.log(`${e.name}: ${genomes.length} genomes (seed ${values["genome-seed"] ?? 1})`);
          for (const r of runs) {
            console.log(
              `  ${r.label}  mean ${r.worstMean.toFixed(1)}  worst block ${r.worstMax.toFixed(1)}  ${r.verdict}${r.crash ? `  CRASH: ${r.crash.message}` : ""}`,
            );
          }
          console.log(`worst: ${worst.worstMax} (genome ${worst.genome}, replay with --genome ${worst.genome})`);
        }
        return failed ? EXIT.failed : EXIT.ok;
      }
      const r = runBench(e, tc, cycleCases(e.kind, values.quick, track), {
        slot,
        defines,
        dump: !!values.dump,
        genome: genomes?.[0]?.bytes,
      });
      if (values.dump) writeDump(values.dump, r);
      const rep = cyclesReport(r, isFx, track);
      /* the pool's traffic at the costliest FX key: the external memory the cycles above don't time */
      let pool: PoolTraffic | null = null;
      if (isFx && !r.crash) {
        const keyed = r.cases.filter((c) => c.case.fxKey !== undefined);
        const worst = keyed.reduce((a, c) => (c.render.max > a.render.max ? c : a), keyed[0]!);
        pool = poolTraffic(e, worst?.case.fxKey ?? 5, track, values.quick, defines);
      }
      if (values.json) {
        console.log(
          JSON.stringify(
            {
              engine: e.name,
              kind: e.kind,
              slot: r.build.slot,
              track: isFx ? track : undefined,
              budget: isFx ? { perSample: fxBudget(track).target, max: fxBudget(track).max } : BUDGET,
              initModuleCycles: r.initModuleCycles,
              memRequest: r.memRequest,
              ...rep,
              pool,
              poolWriteMax: isFx ? POOL_WRITE_MAX : undefined,
              poolWriteOver: pool ? poolWriteOver(pool) : undefined,
              crash: r.crash,
            },
            null,
            2,
          ),
        );
      } else {
        printReport(
          `${e.name} (${e.kind}${isFx ? `, track ${track}` : ""}, slot ${r.build.slot})`,
          r,
          rep,
          isFx,
          track,
        );
        if (pool) console.log(poolLine(pool));
        console.log(
          `initModule ${r.initModuleCycles} cycles, memRequest ${r.memRequest} bytes; bench files in ${rel(join(e.build, "bench"))}`,
        );
        if (r.crash) console.log(`CRASH in case "${r.crash.case}": ${r.crash.message} (run opz crashcheck)`);
      }
      return r.crash || rep.verdict === "over" || (pool && poolWriteOver(pool)) ? EXIT.failed : EXIT.ok;
    }),
} satisfies Command;

const TRACKS: Record<string, number> = { fx1: 8, fx2: 9, tape: 10, master: 11 };

/** A case's device output (interleaved stereo Q31) as a 32-bit stereo WAV at 44.1 kHz. */
export function dumpWav(audio: Int32Array): Uint8Array {
  const frames = audio.length >> 1;
  const l = new Float64Array(frames);
  const r = new Float64Array(frames);
  for (let i = 0; i < frames; i++) {
    l[i] = audio[2 * i]! / 2147483648;
    r[i] = audio[2 * i + 1]! / 2147483648;
  }
  return writeWav({ rate: 44100, channels: [l, r] }, 32);
}

/** The file name of case i in a dump directory. */
export function dumpName(i: number, name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return `${String(i).padStart(2, "0")}-${slug}.wav`;
}

/** --dump DIR: each case's output as a WAV. */
function writeDump(dir: string, r: BenchRun): void {
  mkdirSync(dir, { recursive: true });
  r.cases.forEach((c, i) => {
    if (c.audio) writeFileSync(join(dir, dumpName(i, c.case.name)), dumpWav(c.audio));
  });
  console.error(`wrote ${r.cases.length} case outputs to ${dir}`);
}

/** --binary: an .engine file without its source. */
function binary(values: {
  binary?: string;
  kind?: string;
  track?: string;
  slot?: string;
  quick?: boolean;
  toolchain?: string;
  json?: boolean;
  dump?: string;
}): number {
  const file = values.binary!;
  const slot = values.slot === undefined ? undefined : Number(values.slot);
  if (slot !== undefined && !Number.isInteger(slot)) throw new UsageError("--slot must be a number");
  const exported = verifyEngine(new Uint8Array(readFileSync(file)), { slot }).kind;
  if (!exported) throw new UsageError(`${file}: no render or renderFX export`);
  const kind = (values.kind ?? (exported === "effect" ? "fx" : "synth")) as EngineKind;
  if (!["synth", "drum", "fx"].includes(kind)) throw new UsageError("--kind must be synth, drum or fx");
  if ((kind === "fx") !== (exported === "effect"))
    throw new UsageError(
      `${file} exports ${exported === "effect" ? "renderFX (an effect)" : "render (an instrument)"}`,
    );
  const track = values.track === undefined ? 8 : TRACKS[values.track];
  if (track === undefined) throw new UsageError("--track must be fx1, fx2, tape or master");
  if (values.track && kind !== "fx") throw new UsageError("--track is for effects");
  const tc = requireToolchain(values.toolchain, true);
  const isFx = kind === "fx";
  const r = runBinaryBench(file, isFx, tc, cycleCases(kind, values.quick, track), { slot, dump: !!values.dump });
  if (values.dump) writeDump(values.dump, r);
  const rep = cyclesReport(r, isFx, track);
  const initMax = Math.max(0, ...r.cases.map((c) => c.initMax));
  const name = file.replace(/^.*\//, "");
  if (values.json) {
    console.log(
      JSON.stringify(
        {
          engine: name,
          kind,
          slot: r.slot,
          track: isFx ? track : undefined,
          budget: isFx ? { perSample: fxBudget(track).target, max: fxBudget(track).max } : BUDGET,
          initModuleCycles: r.initModuleCycles,
          initMaxCycles: initMax,
          memRequest: r.memRequest,
          ...rep,
          crash: r.crash,
        },
        null,
        2,
      ),
    );
  } else {
    printReport(`${name} (${kind}${isFx ? `, track ${track}` : ""}, slot ${r.slot}, binary)`, r, rep, isFx, track);
    console.log(
      `initModule ${r.initModuleCycles} cycles, init up to ${initMax} cycles, memRequest ${r.memRequest} bytes`,
    );
    if (r.crash) console.log(`CRASH in case "${r.crash.case}": ${r.crash.message}`);
    if (r.crash && /illegal instruction/i.test(r.crash.message))
      console.log(
        "an instruction the GNU simulator doesn't know: probably Blackfin+ (TE builds for the BF70x). For a static estimate: opz estimate FILE",
      );
  }
  return r.crash || rep.verdict === "over" ? EXIT.failed : EXIT.ok;
}

/** What zoon's effects that played on an OP-Z make at most, per block (dev/docs/cpu.md § Effects' memory). */
export const POOL_PROVEN = { accesses: 1500, lines: 32 } as const;

/** Whether one block writes more than POOL_WRITE_MAX bytes to the pool (`opz cycles` fails). */
export const poolWriteOver = (p: PoolTraffic): boolean => p.written.max > POOL_WRITE_MAX;

const kib = (n: number) => (n / 1024).toFixed(1);

/** The pool line: an effect's accesses to its pool per block (the costliest FX key), which the cycles don't time, and
 * the most it writes in one block. */
export function poolLine(p: PoolTraffic): string {
  const over = p.accesses.median > POOL_PROVEN.accesses || p.lines.median > POOL_PROVEN.lines;
  return (
    `pool: ${p.accesses.median} accesses to ${p.lines.median} distinct 32-byte lines (${kib(p.lines.median * 32)} KB) ` +
    `per block at FX key ${p.key} (median of ${p.blocks} blocks, at most ${p.accesses.max} / ${p.lines.max}; counted ` +
    "on the host). External memory: not in the cycles above." +
    (over
      ? ` WARNING: past what zoon's effects proven on an OP-Z make (${POOL_PROVEN.accesses} / ${POOL_PROVEN.lines}): ` +
        "keep per-block buffers on the stack, measure on the device"
      : "") +
    `\npool writes (distinct lines): ${kib(p.written.max)} KB at most in one block (block ${p.written.maxBlock} after init; ` +
    `${kib(p.written.median)} KB typical), ${kib(p.initWritten)} KB in init; at most ${kib(POOL_WRITE_MAX)} KB a block: ` +
    (poolWriteOver(p)
      ? "OVER. A bulk clear or copy in renderFX: external memory's writes cost several times what the simulator " +
        "counts. Clear in init (up to an FX2 pool, as TE's reverbs) or read lines as silence until written"
      : "ok")
  );
}

function printReport(title: string, r: BenchRun, rep: ReturnType<typeof cyclesReport>, isFx: boolean, track = 8): void {
  const unit = isFx ? "cycles/sample" : "cycles/sample/voice";
  console.log(`${title}: ${unit}, ${r.cases.length} cases in ${r.seconds.toFixed(1)} s`);
  console.log(
    table([
      ["case", "voices", "mean", "max", ""],
      ...rep.cases.map((c) => [
        c.case,
        String(c.voices),
        c.meanPerSample.toFixed(1),
        c.maxPerSample.toFixed(1),
        c.verdict,
      ]),
    ]),
  );
  console.log(
    `worst: max ${rep.worstMax.toFixed(1)}, mean ${rep.worstMean.toFixed(1)} (mean over cases ${rep.meanAll.toFixed(1)}); budget ${
      isFx
        ? fxBudgetText(fxBudget(track))
        : `target ${BUDGET.target}, sustained ${BUDGET.steady}, one block ${BUDGET.block}`
    }: ${rep.verdict}`,
  );
}
