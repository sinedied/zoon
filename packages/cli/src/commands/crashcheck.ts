import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { type Preset, validatePresets } from "@zoon/core";
import type { Command } from "../command.ts";
import {
  type BenchRun,
  type Finding,
  runBench,
  runSoak,
  type SoakStats,
  TRACE_BLOCKS,
  traceBench,
  traceCases,
} from "../engine/bench.ts";
import { crashCases, SOAK_CASE_BLOCKS, soakCases } from "../engine/cases.ts";
import { benchBuildDir, deviceBuild } from "../engine/device.ts";
import { fxTrack, loadEngine, offeredTracks, readJson, rel } from "../engine/engine-dir.ts";
import { GENOME_OPTIONS, GENOME_USAGE, genomeOptions } from "../engine/genomes.ts";
import { ddrLoops, STACK_ERROR, STACK_WARN, staticChecks } from "../engine/static-checks.ts";
import { requireToolchain } from "../engine/toolchain.ts";
import { auditFindings } from "../engine/trace-audit.ts";
import { EXIT, exists, guard, parse, UsageError } from "../engine/util.ts";

const usage = `usage: opz crashcheck <engine-dir> [--full | --trace | --soak BLOCKS [--seed S] [--jobs N] [--deep]]
                       [--genome G | --genomes N [--genome-seed S]] [--define NAME[=V]]... [--static-only] [--slot N]
                       [--release-sdk] [--toolchain DIR] [--json]

Look for what crashes or silently corrupts an OP-Z, on the engine's device build. An exception inside an engine
reboots the OP-Z; a write outside its own memory, or a register the OS relies on left changed, corrupts it.

static (bfin-elf-objdump): instructions an engine must never run (EXCPT, RAISE, CLI/STI, IDLE, RTI/RTX/RTN/RTE,
  system registers, cache flushes, undecodable data), writes to L0-L3, library division calls (no trap on 0:
  check the divisor), worst-case stack per entry point (warning above ${STACK_WARN} bytes, error above ${STACK_ERROR}).
runtime (bfin-elf-run, every call of every case): the simulator's own faults (NULL page, unmapped or misaligned
  access, illegal instruction, endless loop), registers handed back (L0-L3, callee-saved, SP), writes past the
  voice state (280 bytes) or FX state (200), the output buffer, the envelope, the FX buffer, into params or the FX
  input, around the input (master: the main mix in place), into the engine's own code and constants or past its .bss,
  the stack used per entry point, scratch use, and on a tape effect the state word at 0x18 (0: TE's tape reads it
  after a plug switch).
cases: P1/P2 corners, every preset (held, then the knobs moving), P1/P2 words outside the knob range, the OS's
  extreme parameter streams (full-speed LFO, every word at 0 and 0x7FFFFFFF, jumps with notes), pitch words past
  Nyquist (FX: pitch bend extremes), note storms, notes re-sent with params = NULL (FX), note-off twice, every
  device voice at once, and renders on states onNoteOn has only partly written (the OS can render mid-onNoteOn);
  effects: the pool zeroed without init, and the plug selected again while it plays (another plug's leftovers in
  its state and pool, then init).

  --release-sdk     check the engine built with plug.json's SDK, keeping the current checks
  --full            longer cases (64 blocks instead of 24)
  --trace           the trace audit, for the two OP-Z hangs no simulator reproduces: the cases (cut to ${TRACE_BLOCKS} blocks,
                    no half-written note-ons) split over --jobs simulators, each traced (instructions and registers).
                    Each executed branch's wrong side, and each return or indirect jump's previous target, is walked
                    for a load through a P or I register into a window that hangs the core (SPI2, SMC, MMRs: an
                    error, elsewhere outside L1, L2 and DDR: a warning, dev/docs/engines.md rule 10). Each hardware
                    loop that stores to external memory (the slot's statics, the FX pool) needs a CSYNC or SSYNC
                    before the engine returns to the OS (an error, rule 12). Minutes per
                    run: force each mode with --define. Run it before an engine goes on an OP-Z
  --soak BLOCKS     instead of the cases, a soak: BLOCKS blocks of random events (latches, knobs turning at any speed,
                    LFO words, note-ons and steals on random voices, note-offs, glides, extreme pitch; effects: notes,
                    re-sends, bend, loud and silent input, plug re-selects, pool wipes), every check on every call.
                    Cases of ${SOAK_CASE_BLOCKS} blocks, case i on seed S + i: instruments on one of their tracks or
                    all at once (sharing the engine's statics), effects on one. One note-on in eight is also rendered
                    on 4 of its half-written states, picked at random. Reports the costliest render and block
                    with what to replay; a case that prints nothing for 2 minutes is stopped as a hang (an endless
                    loop: what freezes an OP-Z)
  --seed S          the soak's first seed (default 1): --soak B --seed S replays the first B blocks of seed S's case
  --jobs N          soak cases, or the trace's simulators, run at once (default: half the cores)
  --deep            the soak renders every half-written state of those note-ons, not 4: slower (ph3 by 40%), the
                    same events, to confirm a freeze or a crash on a seed's replay
${GENOME_USAGE}: the
                   slot image's genome block rewritten as an install does; --genomes runs the cases (not a soak)
                   once per genome, a line each
  --define NAME[=V] build the engine with -D NAME[=V] (a diagnostic build)
  --static-only     skip the simulator
  --slot N          link for another slot than plug.json's (SDK templates have none)
  --toolchain DIR   the bfin-elf toolchain (default: $OPZ_BFIN_TOOLCHAIN or ~/opt/bfin-elf)
  --json            print the report as JSON

exit: 0 no errors (warnings allowed), 1 errors found or the build failed, 2 usage, 3 no toolchain (dev/toolchain/setup.sh)`;

export default {
  summary: "look for what crashes an OP-Z: static checks and the device build under stress in bfin-elf-run",
  usage,
  run: (args) =>
    guard(usage, async () => {
      const { values, positionals } = parse(
        args,
        {
          "release-sdk": { type: "boolean" },
          full: { type: "boolean" },
          "static-only": { type: "boolean" },
          toolchain: { type: "string" },
          slot: { type: "string" },
          json: { type: "boolean" },
          soak: { type: "string" },
          seed: { type: "string" },
          jobs: { type: "string" },
          deep: { type: "boolean" },
          trace: { type: "boolean" },
          define: { type: "string", multiple: true },
          ...GENOME_OPTIONS,
        },
        1,
      );
      if (!positionals[0]) throw new UsageError("missing <engine-dir>");
      const e = loadEngine(positionals[0], values["release-sdk"]);
      const genomes = await genomeOptions(values, e.manifest.genome);
      const genome = genomes?.length === 1 ? genomes[0]!.bytes : undefined;
      const slot = values.slot === undefined ? undefined : Number(values.slot);
      if (slot !== undefined && !Number.isInteger(slot)) throw new UsageError("--slot must be a number");
      if (slot === undefined && e.template) throw new UsageError("an SDK template has no slot: pass --slot N");
      const soakBlocks = values.soak === undefined ? null : Number(values.soak);
      if (soakBlocks !== null && (!Number.isInteger(soakBlocks) || soakBlocks < 1))
        throw new UsageError("--soak needs a number of blocks");
      if (soakBlocks !== null && (values.full || values["static-only"]))
        throw new UsageError("--soak replaces --full's cases and needs the simulator");
      if (soakBlocks === null && (values.seed !== undefined || values.deep))
        throw new UsageError("--seed and --deep go with --soak");
      if (soakBlocks === null && !values.trace && values.jobs !== undefined)
        throw new UsageError("--jobs goes with --soak or --trace");
      const trace = !!values.trace;
      if (trace && (soakBlocks !== null || values.full || values["static-only"]))
        throw new UsageError("--trace runs its own cases in the simulator: not with --soak, --full or --static-only");
      const deep = !!values.deep;
      const replayDeep = deep ? " --deep" : "";
      const seed = values.seed === undefined ? 1 : Number(values.seed);
      if (!Number.isInteger(seed) || seed < 1 || seed + Math.ceil((soakBlocks ?? 0) / SOAK_CASE_BLOCKS) > 2 ** 32)
        throw new UsageError("--seed must be a whole number from 1");
      const jobs =
        values.jobs === undefined ? Math.max(1, Math.floor(availableParallelism() / 2)) : Number(values.jobs);
      if (!Number.isInteger(jobs) || jobs < 1) throw new UsageError("--jobs must be a number from 1");
      const defines = values.define ?? [];
      const tc = requireToolchain(values.toolchain, !values["static-only"]);
      const presetsFile = join(e.dir, typeof e.manifest.presets === "string" ? e.manifest.presets : "presets.json");
      let presets: Preset[] = [];
      if (exists(presetsFile)) {
        const raw = readJson(presetsFile);
        if (validatePresets(raw, e.kind).errors.length === 0) presets = raw as Preset[];
        else console.error(`opz crashcheck: ${rel(presetsFile)} is not valid (opz check); its presets are skipped`);
      }

      const findings: Finding[] = [];
      let stack: Record<string, number> = {};
      let used: Record<string, number> = {};
      let scratch = 0;
      let crash = null;
      let cases = 0;
      let seconds = 0;
      let usedSlot = slot ?? e.manifest.memoryslot;
      let divisions: Record<string, string[]> = {};
      let callbacks: string[] = [];

      const allCases =
        soakBlocks !== null
          ? soakCases(e.kind, offeredTracks(e), soakBlocks, seed, presets)
          : trace
            ? traceCases(crashCases(e.kind, presets, true, fxTrack(e)))
            : crashCases(e.kind, presets, !values.full, fxTrack(e));
      let audit: Awaited<ReturnType<typeof traceBench>>["audit"] | null = null;
      let soak: ReturnType<typeof soakSummary> | null = null;
      let crashes: Array<NonNullable<BenchRun["crash"]> & { seed?: number }> = [];
      if (values["static-only"]) {
        const b = deviceBuild(e, tc, slot, defines, benchBuildDir(e));
        if (!b.report.ok) throw new Error(`the device build does not verify:\n${b.report.errors.join("\n")}`);
        usedSlot = b.slot;
        const listing = readFileSync(b.lst, "utf8");
        const st = staticChecks(listing);
        ({ stack, divisions, callbacks } = st);
        findings.push(...st.findings, ...ddrLoops(listing, b.window));
      } else {
        const progress = (i: number, run: BenchRun) => {
          if (values.json) return;
          const c = run.cases[0];
          const s = c?.soak;
          const what = run.crash
            ? `STOPPED${run.crash.block === undefined ? "" : ` after block ${run.crash.block}`}: ${run.crash.message}`
            : s
              ? `${s.notes} notes, costliest render ${(s.render.cycles / 64).toFixed(1)} cycles/sample (block ${s.render.block})`
              : "no report";
          console.log(`  ${allCases[i]!.name}: ${what} [${run.seconds.toFixed(0)} s]`);
        };
        if (soakBlocks !== null && !values.json)
          console.log(
            `${e.name}: soaking ${soakBlocks} blocks${deep ? " (deep)" : ""} in ${allCases.length} case(s), seeds ${seed}-${seed + allCases.length - 1}, ${Math.min(jobs, allCases.length)} at a time`,
          );
        if (genomes && genomes.length > 1) {
          if (soakBlocks !== null || trace)
            throw new UsageError("--genomes runs the cases: soak or trace one genome at a time (--genome)");
          let failed = false;
          for (const g of genomes) {
            const r = runBench(e, tc, allCases, { torn: true, slot, defines, genome: g.bytes });
            const errors = r.findings.filter((f) => f.level === "error").length + (r.crash ? 1 : 0);
            failed ||= errors > 0;
            console.log(
              `  ${g.label}: ${errors} error(s)${r.crash ? `, STOPPED: ${r.crash.message}` : ""}${errors ? ` (replay with --genome ${g.hex})` : ""}`,
            );
          }
          console.log(`${e.name}: ${genomes.length} genomes, ${failed ? "errors found" : "ok"}`);
          return failed ? EXIT.failed : EXIT.ok;
        }
        const soaked =
          soakBlocks === null
            ? null
            : await runSoak(e, tc, allCases, { jobs, slot, defines, deep, onCase: progress, genome });
        const traced = trace ? await traceBench(e, tc, allCases, { slot, defines, genome, jobs }) : null;
        const r = soaked ?? traced ?? runBench(e, tc, allCases, { torn: true, slot, defines, genome });
        if (traced) audit = traced.audit;
        usedSlot = r.build.slot;
        crashes = soaked ? soaked.crashes : r.crash ? [r.crash] : [];
        if (soakBlocks !== null)
          soak = soakSummary(
            r.cases.flatMap((c) => (c.soak ? [c.soak] : [])),
            r.cases,
          );
        const listing = readFileSync(r.build.lst, "utf8");
        const st = staticChecks(listing);
        ({ stack, divisions, callbacks } = st);
        /* the trace reads every store's address: the static warning would only repeat its findings */
        findings.push(
          ...st.findings,
          ...r.findings,
          ...(audit ? auditFindings(audit) : ddrLoops(listing, r.build.window)),
        );
        used = r.stacks;
        scratch = r.scratch;
        crash = r.crash;
        cases = r.cases.length;
        seconds = r.seconds;
        for (const c of crashes) {
          const hang = /endless loop/.test(c.message);
          findings.push({
            level: "error",
            check: hang ? "hang" : "crash",
            function: "",
            case: c.case ?? "",
            detail:
              `${c.message}${c.block === undefined ? "" : ` (after block ${c.block})`}: on the device this ${hang ? "freezes" : "reboots"} the OP-Z` +
              (c.seed
                ? `; replay: opz crashcheck ${rel(e.dir)} --soak ${(c.block ?? 0) + 256} --seed ${c.seed} --jobs 1${replayDeep}`
                : ""),
          });
        }
        for (const [fn, n] of Object.entries(used)) {
          if (n > STACK_ERROR)
            findings.push({
              level: "error",
              check: "stack (used)",
              function: fn,
              case: "",
              detail: `${n} bytes in one call (limit ${STACK_ERROR})`,
            });
          else if (n > STACK_WARN && (stack[fn] ?? 0) <= STACK_WARN) {
            findings.push({
              level: "warning",
              check: "stack (used)",
              function: fn,
              case: "",
              detail: `${n} bytes in one call (warning above ${STACK_WARN})`,
            });
          }
        }
      }
      const errors = findings.filter((f) => f.level === "error").length;
      const warnings = findings.filter((f) => f.level === "warning").length;
      if (values.json) {
        console.log(
          JSON.stringify(
            {
              engine: e.name,
              slot: usedSlot,
              ok: errors === 0,
              errors,
              warnings,
              cases,
              staticStack: stack,
              usedStack: used,
              scratch,
              divisions,
              callbacks,
              findings,
              crash,
              ...(soak ? { soak: { blocks: soakBlocks, seed, jobs, deep, ...soak, crashes } } : {}),
              ...(audit ? { trace: { ...audit, hits: undefined } } : {}),
            },
            null,
            2,
          ),
        );
      } else {
        const verdict = errors ? "FAIL" : warnings ? "ok, with warnings" : "ok";
        const ran = values["static-only"]
          ? " (static only)"
          : soak
            ? `, soak of ${soakBlocks} blocks: ${cases} of ${allCases.length} cases in ${seconds.toFixed(1)} s`
            : `, ${cases} of ${allCases.length} cases run in ${seconds.toFixed(1)} s`;
        console.log(`${e.name} (slot ${usedSlot}): ${verdict}: ${errors} error(s), ${warnings} warning(s)${ran}`);
        if (audit)
          console.log(
            `  trace: ${audit.instructions} engine instructions, ${audit.branches} branches and ${audit.returns} returns ` +
              `walked (${audit.changed} returns or indirect jumps to another target than their last), ` +
              `${audit.loopRuns} hardware loop runs (${audit.ddrLoopRuns} storing to external memory)`,
          );
        if (soak?.render) {
          const r = soak.render;
          console.log(
            `  costliest render: ${r.cycles} cycles, ${(r.cycles / 64).toFixed(1)} cycles/sample (seed ${r.seed}, block ${r.block}, ` +
              `voice ${r.voice}${e.kind === "fx" ? "" : ` on track ${r.track}`}); replay: --soak ${r.block + 1} --seed ${r.seed} --jobs 1${replayDeep}`,
          );
          console.log(`    its parameter bytes: ${r.params.map((w) => (w >>> 23) & 255).join(" ")}`);
          const b = soak.block!;
          console.log(
            `  costliest block: ${b.cycles} cycles, ${(b.cycles / 64).toFixed(1)} cycles/sample over ${b.voices} voice(s) (seed ${b.seed}, block ${b.block})`,
          );
          console.log(
            `  mean render ${soak.meanRender.toFixed(1)} cycles/sample; ${soak.notes} notes, ${soak.steals} steals, ` +
              `${soak.torn} note-ons rendered half-written` +
              (e.kind === "fx"
                ? ""
                : `, ${soak.isrNotes} started inside a render, ${soak.reinits} on another plug's leftovers`),
          );
        }
        const fns = [...new Set([...Object.keys(stack), ...Object.keys(used)])];
        console.log(
          `  stack bytes (static worst case / used): ${fns
            .map(
              (f) =>
                `${f} ${stack[f] ?? "?"}${used[f] !== undefined ? `/${used[f]}` : ""}${callbacks.includes(f) ? "+host" : ""}`,
            )
            .join(", ")}`,
        );
        if (!values["static-only"]) console.log(`  scratch buffer used: ${scratch} bytes`);
        if (Object.keys(divisions).length) {
          console.log(
            `  library divisions (no trap on 0: check the divisors): ${Object.entries(divisions)
              .map(([f, h]) => `${f} -> ${h.join(", ")}`)
              .join("; ")}`,
          );
        }
        for (const f of findings.filter((x) => x.level !== "note")) {
          console.log(
            `  ${f.level.padEnd(7)} ${f.check}${f.function ? ` in ${f.function}` : ""}${f.case ? ` (case "${f.case}")` : ""}: ${f.detail}`,
          );
        }
      }
      return errors ? EXIT.failed : EXIT.ok;
    }),
} satisfies Command;

/** The soak's totals over its cases: the costliest render and block of all, with their seeds. */
function soakSummary(stats: readonly SoakStats[], cases: readonly { render: { n: number; sum: number } }[]) {
  const top = <T extends { cycles: number }>(pick: (s: SoakStats) => T) =>
    stats.reduce<(T & { seed: number }) | null>((best, s) => {
      const x = pick(s);
      return !best || x.cycles > best.cycles ? { ...x, seed: s.seed } : best;
    }, null);
  const n = cases.reduce((a, c) => a + c.render.n, 0);
  return {
    notes: stats.reduce((a, s) => a + s.notes, 0),
    steals: stats.reduce((a, s) => a + s.steals, 0),
    torn: stats.reduce((a, s) => a + s.torn, 0),
    reinits: stats.reduce((a, s) => a + s.reinits, 0),
    isrNotes: stats.reduce((a, s) => a + s.isrNotes, 0),
    meanRender: n ? cases.reduce((a, c) => a + c.render.sum, 0) / n / 64 : 0,
    render: top((s) => s.render),
    block: top((s) => s.block),
  };
}
