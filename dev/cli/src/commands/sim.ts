import { basename, resolve } from "node:path";
import type { Command } from "../command.ts";
import { loadEngine, rel } from "../engine/engine-dir.ts";
import { buildEngineForSim, describeRun, runScenario } from "../engine/sim.ts";
import { EXIT, exists, guard, parse, UsageError } from "../engine/util.ts";

const usage = `usage: opz sim <engine-dir> [scenario.scn] [-o out.wav] [--chain] [--fx2 MODEL] [-v] [--json]

Build the engine for the host and render its scenarios (all of tests/*.scn, or one) in opzsim, the model of the
OP-Z engine host (dev/sim/README.md), with the ABI checks on: state size, adding into out, per-voice globals,
writing all of an effect's out, master in place, voice level, voices freed, plus the scenario's expect lines.
WAVs go to <engine-dir>/build/sim/renders/<scenario>.wav.

  -o, --out FILE   write the WAV there (one scenario only)
  --chain          add the OS's chain after the engine (track filter, mixer, FX1 delay, FX2 reverb, master), as
                   a scenario's \`chain on\`; WAVs go to <scenario>.chain.wav. Goldens stay engine-only
  --fx2 MODEL      FX2's model in the chain: fdnreverb (TE's fdn reverb, the default) or reverb, unless a
                   scenario says \`fx2 …\`
  -v, --verbose    print opzsim's log: events, callbacks, levels, voices
  --json           print the reports as JSON

exit: 0 every scenario passed, 1 a scenario failed or the build failed, 2 usage`;

export default {
  summary: "render an engine's scenarios in the host simulator, with the ABI checks",
  usage,
  run: (args) =>
    guard(usage, () => {
      const { values, positionals } = parse(
        args,
        {
          out: { type: "string", short: "o" },
          chain: { type: "boolean" },
          fx2: { type: "string" },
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
      const fx2 = values.fx2;
      if (fx2 !== undefined && fx2 !== "fdnreverb" && fx2 !== "reverb")
        throw new UsageError("--fx2 is fdnreverb or reverb");
      const dylib = buildEngineForSim(e);
      const runs = scenarios.map((s) =>
        runScenario(e, dylib, s, { out: values.out, chain: values.chain, fx2, verbose: values.verbose }),
      );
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
      }
      return runs.every((r) => r.exit === 0) ? EXIT.ok : EXIT.failed;
    }),
} satisfies Command;
