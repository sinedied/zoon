import { basename, resolve } from "node:path";
import type { Command } from "../command.ts";
import { loadEngine, rel } from "../engine/engine-dir.ts";
import { GENOME_OPTIONS, GENOME_USAGE, genomeOptions } from "../engine/genomes.ts";
import { buildEngineForSim, describeRun, FX_MODELS, runScenario, type ScenarioRun } from "../engine/sim.ts";
import { EXIT, exists, guard, parse, UsageError } from "../engine/util.ts";

const usage = `usage: opz sim <engine-dir> [scenario.scn] [-o out.wav] [--chain] [--fx1 MODEL] [--fx2 MODEL] [--source DIR]
               [--genome G | --genomes N [--genome-seed S]] [-v] [--json]

Build the engine for the host and render its scenarios (all of tests/*.scn, or one) in opzsim, the model of the
OP-Z engine host (dev/sim/README.md), with the ABI checks on: state size, adding into out, per-voice globals,
writing all of an effect's out, master in place, voice level, voices freed, plus the scenario's expect lines.
WAVs go to <engine-dir>/build/sim/renders/<scenario>.wav.

  -o, --out FILE   write the WAV there (one scenario only)
  --chain          add the OS's chain after the engine (track filter, mixer, FX1 delay, FX2 reverb, master), as
                   a scenario's \`chain on\`; WAVs go to <scenario>.chain.wav. Goldens stay engine-only
  --fx1 MODEL      FX1's model in the chain unless a scenario says \`fx1 …\`: delay (default), reverb, dist,
                   crush, fdnreverb, chorus2 (zoon's models of TE's effects)
  --fx2 MODEL      FX2's, unless \`fx2 …\`: fdnreverb (default), reverb, dist, crush, chorus2
  --source DIR     for an effect: a synth engine playing the instrument tracks into it (else a scenario's
                   \`source DIR\`); with the chain on it reaches the effect through its sends
${GENOME_USAGE}
                   (over a scenario's \`genome\` line). WAVs go to <scenario>.<first 8 digits>.wav. With --genomes,
                   each scenario's spread of peak and RMS over them: their expect lines must hold for every one
  -v, --verbose    print opzsim's log: events, callbacks, levels, voices
  --json           print the reports as JSON

exit: 0 every scenario passed, 1 a scenario failed or the build failed, 2 usage`;

export default {
  summary: "render an engine's scenarios in the host simulator, with the ABI checks",
  usage,
  run: (args) =>
    guard(usage, async () => {
      const { values, positionals } = parse(
        args,
        {
          out: { type: "string", short: "o" },
          chain: { type: "boolean" },
          fx1: { type: "string" },
          fx2: { type: "string" },
          source: { type: "string" },
          ...GENOME_OPTIONS,
          verbose: { type: "boolean", short: "v" },
          json: { type: "boolean" },
        },
        2,
      );
      if (!positionals[0]) throw new UsageError("missing <engine-dir>");
      const e = loadEngine(positionals[0]);
      let scenarios = e.scenarios;
      if (positionals[1]) {
        const s = resolve(positionals[1]);
        if (!exists(s)) throw new UsageError(`no scenario ${positionals[1]}`);
        scenarios = [s];
      }
      if (!scenarios.length) throw new UsageError(`${rel(e.dir)} has no tests/*.scn`);
      if (values.out && scenarios.length > 1) throw new UsageError("-o needs a single scenario");
      const { fx1, fx2 } = values;
      if (fx1 !== undefined && !(FX_MODELS.fx1 as readonly string[]).includes(fx1))
        throw new UsageError(`--fx1 is one of ${FX_MODELS.fx1.join(", ")}`);
      if (fx2 !== undefined && !(FX_MODELS.fx2 as readonly string[]).includes(fx2))
        throw new UsageError(`--fx2 is one of ${FX_MODELS.fx2.join(", ")}`);
      const genomes = await genomeOptions(values, e.manifest.genome);
      if (genomes && genomes.length > 1 && values.out) throw new UsageError("-o goes with a single genome");
      const dylib = buildEngineForSim(e);
      const runs: ScenarioRun[] = [];
      for (const genome of genomes ?? [null]) {
        for (const s of scenarios) {
          runs.push(
            runScenario(e, dylib, s, {
              out: values.out,
              chain: values.chain,
              fx1,
              fx2,
              verbose: values.verbose,
              source: values.source ? resolve(values.source) : undefined,
              genome: genome ? { hex: genome.hex, label: genome.label } : undefined,
            }),
          );
        }
      }
      if (values.json) {
        console.log(
          JSON.stringify(
            runs.map((r) => ({ ...r, log: undefined })),
            null,
            2,
          ),
        );
      } else {
        for (const r of runs) {
          if (values.verbose) process.stderr.write(r.log);
          const rep = r.report;
          const facts = rep
            ? `peak ${rep.peak_dbfs.toFixed(1)} dBFS${rep.voice_peak_dbfs !== undefined ? `, one voice ${rep.voice_peak_dbfs.toFixed(1)} dBFS` : ""}, ${(rep.frames / 44100).toFixed(2)} s`
            : "";
          console.log(
            `${r.exit === 0 ? "ok  " : "FAIL"} ${basename(r.scenario)}${facts ? `: ${facts}` : ""} → ${rel(r.wav)}`,
          );
          if (r.exit !== 0 && !values.verbose) console.log(describeRun(r).replace(/^/gm, "     "));
        }
        if (genomes && genomes.length > 1) {
          console.log(`over ${genomes.length} genomes (seed ${values["genome-seed"] ?? 1}):`);
          for (const s of scenarios) {
            const reps = runs.filter((r) => r.scenario === s && r.report).map((r) => r.report!);
            const range = (xs: number[]) => `${Math.min(...xs).toFixed(1)} .. ${Math.max(...xs).toFixed(1)}`;
            console.log(
              `  ${basename(s)}: peak ${range(reps.map((r) => r.peak_dbfs))} dBFS, rms ${range(reps.map((r) => r.rms_dbfs))} dBFS`,
            );
          }
        }
      }
      return runs.every((r) => r.exit === 0) ? EXIT.ok : EXIT.failed;
    }),
} satisfies Command;
