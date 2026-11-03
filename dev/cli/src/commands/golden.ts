import type { Command } from "../command.ts";
import { loadEngine, rel } from "../engine/engine-dir.ts";
import { buildEngineForSim, describeRun, goldenPath, readGolden, runScenario, writeGolden } from "../engine/sim.ts";
import { EXIT, guard, parse, UsageError } from "../engine/util.ts";

const usage = `usage: opz golden <engine-dir> [--json]

Render every scenario of the engine (tests/*.scn) in opzsim and write the SHA-256 of each render to
tests/golden/<scenario>.sha256: the reference \`opz check\` compares with. Only scenarios that pass (expectations
and ABI checks) get a golden hash. Listen to <engine-dir>/build/sim/renders/*.wav and review the diff before
committing: a changed hash means the engine sounds different.

exit: 0 every hash written or unchanged, 1 a scenario failed (its hash is left alone), 2 usage`;

export default {
  summary: "render the scenarios and write their golden hashes",
  usage,
  run: (args) =>
    guard(usage, () => {
      const { values, positionals } = parse(args, { json: { type: "boolean" } }, 1);
      if (!positionals[0]) throw new UsageError("missing <engine-dir>");
      const e = loadEngine(positionals[0]);
      if (!e.scenarios.length) throw new UsageError(`${rel(e.dir)} has no tests/*.scn`);
      const dylib = buildEngineForSim(e);
      const results = e.scenarios.map((s) => {
        const r = runScenario(e, dylib, s);
        const before = readGolden(e, r.name);
        let status: "new" | "changed" | "unchanged" | "failed" = "failed";
        if (r.exit === 0 && r.sha256) {
          status = before === null ? "new" : before === r.sha256 ? "unchanged" : "changed";
          if (status !== "unchanged") writeGolden(e, r.name, r.sha256);
        }
        return { r, status };
      });
      if (values.json) {
        console.log(
          JSON.stringify(
            results.map(({ r, status }) => ({
              scenario: r.name,
              status,
              sha256: r.sha256,
              golden: goldenPath(e, r.name),
            })),
            null,
            2,
          ),
        );
      } else {
        for (const { r, status } of results) {
          console.log(
            `${status.padEnd(9)} ${rel(goldenPath(e, r.name))}${r.sha256 ? `  ${r.sha256.slice(0, 16)}…` : ""}`,
          );
          if (status === "failed") console.log(describeRun(r).replace(/^/gm, "          "));
        }
      }
      return results.every((x) => x.status !== "failed") ? EXIT.ok : EXIT.failed;
    }),
} satisfies Command;
