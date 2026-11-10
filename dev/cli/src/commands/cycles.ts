import type { Command } from "../command.ts";
import { type BenchResult, type CaseResult, runBench } from "../engine/bench.ts";
import { cycleCases } from "../engine/cases.ts";
import { fxTrack, loadEngine, rel } from "../engine/engine-dir.ts";
import { requireToolchain } from "../engine/toolchain.ts";
import { EXIT, guard, parse, table, UsageError } from "../engine/util.ts";

/** Cycles per sample per voice an instrument can afford: the OS kills notes above 265,000 cycles three blocks running
 * (290,000 in one) for its whole instrument stage, of which its own work takes ~61,500 with 19 voices sounding. */
export const BUDGET = { target: 150, steady: 167, block: 188, fxTarget: 600 } as const;

const usage = `usage: opz cycles <engine-dir> [--quick] [--toolchain DIR] [--json]

Measure the engine's Blackfin cycles in the GNU Blackfin simulator (bfin-elf-run), on its device build: every case
(P1/P2 corners, knobs moving, a release, ${19} voices at once; synths also up to the top notes, past Nyquist and
with the LFO on pitch; effects with notes on their track) reports the
cycles per sample of one render call, mean (steady state) and max. Budgets per sample: instruments target
${BUDGET.target} per voice, ~${BUDGET.steady} sustained and ~${BUDGET.block} in any single block before the OS
starts killing notes; effects target ${BUDGET.fxTarget}. The simulator counts one cycle per instruction (no stalls):
treat the numbers as a floor.

  --quick           24 blocks per case instead of 100
  --slot N          link for another slot than plug.json's (SDK templates have none)
  --toolchain DIR   the bfin-elf toolchain (default: $OPZ_BFIN_TOOLCHAIN or ~/opt/bfin-elf)
  --json            print the results as JSON

exit: 0 within budget, 1 over budget, crashed or build failed, 2 usage, 3 no toolchain (dev/toolchain/setup.sh)`;

export interface CycleSummary {
  case: string;
  group: string;
  voices: number;
  meanPerSample: number;
  maxPerSample: number;
  verdict: "ok" | "tight" | "over";
}

export function summarise(c: CaseResult, isFx: boolean): CycleSummary {
  const steady = c.steady.n ? c.steady.sum / c.steady.n : c.render.n ? c.render.sum / c.render.n : 0;
  const mean = steady / 64;
  const max = c.render.max / 64;
  const verdict = isFx
    ? max <= BUDGET.fxTarget
      ? "ok"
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
  };
}

export function cyclesReport(r: BenchResult, isFx: boolean) {
  const cases = r.cases.map((c) => summarise(c, isFx));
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
    guard(usage, () => {
      const { values, positionals } = parse(
        args,
        {
          quick: { type: "boolean" },
          toolchain: { type: "string" },
          slot: { type: "string" },
          json: { type: "boolean" },
        },
        1,
      );
      if (!positionals[0]) throw new UsageError("missing <engine-dir>");
      const e = loadEngine(positionals[0]);
      const slot = values.slot === undefined ? undefined : Number(values.slot);
      if (slot !== undefined && !Number.isInteger(slot)) throw new UsageError("--slot must be a number");
      if (slot === undefined && e.template) throw new UsageError("an SDK template has no slot: pass --slot N");
      const tc = requireToolchain(values.toolchain, true);
      const isFx = e.kind === "fx";
      const r = runBench(e, tc, cycleCases(e.kind, values.quick, fxTrack(e)), { slot });
      const rep = cyclesReport(r, isFx);
      if (values.json) {
        console.log(
          JSON.stringify(
            {
              engine: e.name,
              kind: e.kind,
              slot: r.build.slot,
              budget: isFx ? { perSample: BUDGET.fxTarget } : BUDGET,
              initModuleCycles: r.initModuleCycles,
              memRequest: r.memRequest,
              ...rep,
              crash: r.crash,
            },
            null,
            2,
          ),
        );
      } else {
        const unit = isFx ? "cycles/sample" : "cycles/sample/voice";
        console.log(
          `${e.name} (${e.kind}, slot ${r.build.slot}): ${unit}, ${r.cases.length} cases in ${r.seconds.toFixed(1)} s`,
        );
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
              ? `${BUDGET.fxTarget}`
              : `target ${BUDGET.target}, sustained ${BUDGET.steady}, one block ${BUDGET.block}`
          }: ${rep.verdict}`,
        );
        console.log(
          `initModule ${r.initModuleCycles} cycles, memRequest ${r.memRequest} bytes; bench files in ${rel(r.build.elf.replace(/[^/]+$/, "bench"))}`,
        );
        if (r.crash) console.log(`CRASH in case "${r.crash.case}": ${r.crash.message} (run opz crashcheck)`);
      }
      return r.crash || rep.verdict === "over" ? EXIT.failed : EXIT.ok;
    }),
} satisfies Command;
