import { join } from "node:path";
import { validateManifest, validatePresets, ZOON_SLOTS } from "@zoon/core";
import type { Command } from "../command.ts";
import { deviceBuild } from "../engine/device.ts";
import {
  type EngineDir,
  listEngines,
  listTemplates,
  listTestEngines,
  loadEngine,
  readJson,
  rel,
} from "../engine/engine-dir.ts";
import { badgeMismatch } from "../engine/engine-status.ts";
import { engineRange, rangeProblems } from "../engine/ranges.ts";
import { buildEngineForSim, describeRun, readGolden, runScenario } from "../engine/sim.ts";
import { findToolchain } from "../engine/toolchain.ts";
import { EXIT, exists, guard, parse } from "../engine/util.ts";

const usage = `usage: opz check [engine-dir...] [--release-sdk] [--no-device] [--toolchain DIR] [--json]

The engine test command (CI-friendly). For each engine (default: every engines/*/ and dev/engines/test/*/ with a
plug.json, and the SDK templates):
  manifest  plug.json and presets.json against the schema (packages/core/src/engine/manifest.ts); a warning when the
            README's status badge and the engine's row of engines/README.md disagree
  sim       every tests/*.scn in opzsim with the ABI checks; warnings fail too
  golden    every render matches tests/golden/<scenario>.sha256 (write them with opz golden)
  device    the Blackfin build links into its slot and verifies (SDK templates: in slot ${ZOON_SLOTS[5][0]}, the 5 KB class);
            skipped, not failed, when the toolchain is missing
Crash checks and cycle counts are separate: opz crashcheck, opz cycles.

  --release-sdk     verify each engine with its sdk_version in build/verify/ (required for community releases)
  --no-device       skip the device build
  --toolchain DIR   the bfin-elf toolchain (default: $OPZ_BFIN_TOOLCHAIN or ~/opt/bfin-elf)
  --json            print the results as JSON

exit: 0 every step passed or was skipped, 1 a step failed, 2 usage`;

type Status = "ok" | "fail" | "skip";

interface Step {
  step: string;
  status: Status;
  detail: string;
}

function checkEngine(e: EngineDir, device: boolean, toolchain?: string): Step[] {
  const steps: Step[] = [];
  const add = (step: string, status: Status, detail: string) => steps.push({ step, status, detail });

  const m = validateManifest(e.manifest);
  const placeholders = (msg: string) => e.template && /^(memoryslot|plug\.id):/.test(msg);
  const mErrors = m.errors.filter((x) => !placeholders(x));
  const presetsFile = join(e.dir, typeof e.manifest.presets === "string" ? e.manifest.presets : "presets.json");
  const p = exists(presetsFile)
    ? validatePresets(readJson(presetsFile), e.kind)
    : { errors: [`no ${rel(presetsFile)}`], warnings: [] };
  const problems = [...mErrors.map((x) => `plug.json ${x}`), ...p.errors.map((x) => `presets ${x}`)];
  if (!e.template) problems.push(...rangeProblems(e.manifest, engineRange(e.dir)).map((x) => `plug.json ${x}`));
  const notes = [...m.warnings.map((x) => `plug.json ${x}`), ...p.warnings.map((x) => `presets ${x}`)];
  const badge = e.template ? undefined : badgeMismatch(e.dir, e.manifest.name);
  if (badge) notes.push(badge);
  add(
    "manifest",
    problems.length ? "fail" : "ok",
    [...problems, ...notes.map((x) => `warning: ${x}`)].join("\n") || "plug.json, presets.json",
  );

  if (!e.scenarios.length) {
    add("sim", "fail", "no tests/*.scn");
  } else {
    let dylib: string | null = null;
    try {
      dylib = buildEngineForSim(e);
    } catch (err) {
      add("sim", "fail", (err as Error).message);
    }
    if (dylib) {
      const runs = e.scenarios.map((s) => runScenario(e, dylib, s));
      const failed = runs.filter((r) => r.exit !== 0);
      add(
        "sim",
        failed.length ? "fail" : "ok",
        failed.length
          ? failed.map((r) => `${r.name}: ${describeRun(r)}`).join("\n")
          : `${runs.length} scenario(s): ${runs.map((r) => r.name).join(", ")}`,
      );
      const golden = runs
        .filter((r) => r.exit === 0)
        .map((r) => ({ r, want: readGolden(e, r.name) }))
        .filter(({ r, want }) => want !== r.sha256)
        .map(({ r, want }) =>
          want ? `${r.name}: the render changed (opz golden to accept it)` : `${r.name}: no golden hash (opz golden)`,
        );
      add(
        "golden",
        golden.length || failed.length ? "fail" : "ok",
        golden.length ? golden.join("\n") : failed.length ? "not compared: a scenario failed" : `${runs.length} match`,
      );
    }
  }

  if (!device) {
    add("device", "skip", "--no-device");
  } else {
    const tc = findToolchain(toolchain);
    if (!tc) {
      add("device", "skip", "no Blackfin toolchain (dev/toolchain/setup.sh, or --toolchain DIR)");
    } else {
      try {
        const b = deviceBuild(e, tc, e.template ? ZOON_SLOTS[5][0] : undefined);
        const r = b.report;
        add(
          "device",
          r.ok ? "ok" : "fail",
          r.ok
            ? `${r.used} of ${b.window.size} bytes of slot ${b.slot} (${b.window.classKb} KB), ${rel(b.engine)}`
            : r.errors.join("\n"),
        );
      } catch (err) {
        add("device", "fail", (err as Error).message);
      }
    }
  }
  return steps;
}

export default {
  summary: "test engines: manifest, scenarios with ABI checks, golden renders, device build (CI)",
  usage,
  run: (args) =>
    guard(usage, () => {
      const { values, positionals } = parse(args, {
        "release-sdk": { type: "boolean" },
        "no-device": { type: "boolean" },
        toolchain: { type: "string" },
        json: { type: "boolean" },
      });
      const dirs = positionals.length ? positionals : [...listEngines(), ...listTestEngines(), ...listTemplates()];
      const results = dirs.map((d) => {
        const e = loadEngine(d, values["release-sdk"]);
        return { engine: e, steps: checkEngine(e, !values["no-device"], values.toolchain) };
      });
      const ok = results.every((r) => r.steps.every((s) => s.status !== "fail"));
      if (values.json) {
        console.log(
          JSON.stringify(
            {
              ok,
              engines: results.map((r) => ({
                dir: rel(r.engine.dir),
                name: r.engine.name,
                kind: r.engine.kind,
                steps: r.steps,
              })),
            },
            null,
            2,
          ),
        );
      } else {
        for (const r of results) {
          console.log(`${r.engine.template ? "template" : r.engine.kind} ${rel(r.engine.dir)}`);
          for (const s of r.steps) {
            const [first, ...rest] = s.detail.split("\n");
            console.log(`  ${s.status.padEnd(4)}  ${s.step.padEnd(8)} ${first ?? ""}`);
            for (const line of rest) console.log(`                 ${line}`);
          }
        }
        const counts = { ok: 0, fail: 0, skip: 0 };
        for (const st of results.flatMap((r) => r.steps)) counts[st.status]++;
        console.log(
          `check: ${results.length} engine(s), ${counts.ok} ok, ${counts.fail} failed, ${counts.skip} skipped`,
        );
      }
      return ok ? EXIT.ok : EXIT.failed;
    }),
} satisfies Command;
