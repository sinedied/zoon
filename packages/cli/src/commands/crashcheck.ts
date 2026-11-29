import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Preset, validatePresets } from "@zoon/core";
import type { Command } from "../command.ts";
import { type Finding, runBench } from "../engine/bench.ts";
import { crashCases } from "../engine/cases.ts";
import { benchBuildDir, deviceBuild } from "../engine/device.ts";
import { fxTrack, loadEngine, readJson, rel } from "../engine/engine-dir.ts";
import { STACK_ERROR, STACK_WARN, staticChecks } from "../engine/static-checks.ts";
import { requireToolchain } from "../engine/toolchain.ts";
import { EXIT, exists, guard, parse, UsageError } from "../engine/util.ts";

const usage = `usage: opz crashcheck <engine-dir> [--full] [--static-only] [--toolchain DIR] [--json]

Look for what crashes or silently corrupts an OP-Z, on the engine's device build. An exception inside an engine
reboots the OP-Z; a write outside its own memory, or a register the OS relies on left changed, corrupts it.

static (bfin-elf-objdump): instructions an engine must never run (EXCPT, RAISE, CLI/STI, IDLE, RTI/RTX/RTN/RTE,
  system registers, cache flushes, undecodable data), writes to L0-L3, library division calls (no trap on 0:
  check the divisor), worst-case stack per entry point (warning above ${STACK_WARN} bytes, error above ${STACK_ERROR}).
runtime (bfin-elf-run, every call of every case): the simulator's own faults (NULL page, unmapped or misaligned
  access, illegal instruction, endless loop), registers handed back (L0-L3, callee-saved, SP), writes past the
  voice state (280 bytes) or FX state (200), the output buffer, the envelope, the FX buffer, into params or the FX
  input, around the input (master: the main mix in place), into the engine's own code and constants or past its .bss,
  the stack used per entry point, scratch use.
cases: P1/P2 corners, every preset (held, then the knobs moving), P1/P2 words outside the knob range, the OS's
  extreme parameter streams (full-speed LFO, every word at 0 and 0x7FFFFFFF, jumps with notes), pitch words past
  Nyquist (FX: pitch bend extremes), note storms, notes re-sent with params = NULL (FX), note-off twice, every
  device voice at once, and renders on states onNoteOn has only partly written (the OS can render mid-onNoteOn);
  effects: the pool zeroed without init, and the plug selected again while it plays (another plug's leftovers in
  its state and pool, then init).

  --full            longer cases (64 blocks instead of 24)
  --static-only     skip the simulator
  --slot N          link for another slot than plug.json's (SDK templates have none)
  --toolchain DIR   the bfin-elf toolchain (default: $OPZ_BFIN_TOOLCHAIN or ~/opt/bfin-elf)
  --json            print the report as JSON

exit: 0 no errors (warnings allowed), 1 errors found or the build failed, 2 usage, 3 no toolchain (dev/toolchain/setup.sh)`;

export default {
  summary: "look for what crashes an OP-Z: static checks and the device build under stress in bfin-elf-run",
  usage,
  run: (args) =>
    guard(usage, () => {
      const { values, positionals } = parse(
        args,
        {
          full: { type: "boolean" },
          "static-only": { type: "boolean" },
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

      const allCases = crashCases(e.kind, presets, !values.full, fxTrack(e));
      if (values["static-only"]) {
        const b = deviceBuild(e, tc, slot, [], benchBuildDir(e));
        if (!b.report.ok) throw new Error(`the device build does not verify:\n${b.report.errors.join("\n")}`);
        usedSlot = b.slot;
        const st = staticChecks(readFileSync(b.lst, "utf8"));
        ({ stack, divisions, callbacks } = st);
        findings.push(...st.findings);
      } else {
        const r = runBench(e, tc, allCases, { torn: true, slot });
        usedSlot = r.build.slot;
        const st = staticChecks(readFileSync(r.build.lst, "utf8"));
        ({ stack, divisions, callbacks } = st);
        findings.push(...st.findings, ...r.findings);
        used = r.stacks;
        scratch = r.scratch;
        crash = r.crash;
        cases = r.cases.length;
        seconds = r.seconds;
        if (crash) {
          findings.push({
            level: "error",
            check: "crash",
            function: "",
            case: crash.case ?? "",
            detail: `${crash.message}: on the device this reboots the OP-Z`,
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
            },
            null,
            2,
          ),
        );
      } else {
        const verdict = errors ? "FAIL" : warnings ? "ok, with warnings" : "ok";
        console.log(
          `${e.name} (slot ${usedSlot}): ${verdict}: ${errors} error(s), ${warnings} warning(s)${values["static-only"] ? " (static only)" : `, ${cases} of ${allCases.length} cases run in ${seconds.toFixed(1)} s`}`,
        );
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
