import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { engineGroup } from "@zoon/core";
import type { Command } from "../command.ts";
import { readAllocations, updateAllocation } from "../engine/allocations.ts";
import { loadEngine } from "../engine/engine-dir.ts";
import { readEngineStatus, readReadmeStatus, writeEngineStatus, writeReadmeStatus } from "../engine/engine-status.ts";
import { engineRange, rangeTables } from "../engine/ranges.ts";
import { CURRENT_SDK, publicationProblem } from "../engine/sdk.ts";
import { EXIT, guard, parse, paths, ROOT, rel, UsageError } from "../engine/util.ts";

const usage = `usage: opz release <engine-dir> [--dry-run] [--json]

Mark an engine released: its row in dev/sdk/memory-slots.md, its row in the status table of engines/README.md and
its README's status badge say "released" (fill in its CPU in the status table from opz cycles). A community
engine's rows are in community/memory-slots.md and community/engines/README.md. Its first release sets
sdk_version in plug.json to the current SDK. An existing pin never changes automatically. Its plug id stays
the one opz new gave it: the OP-Z updates a plug in place only under its id, so the build tried on an OP-Z and the
released one are the same plug.
Then run opz build and opz catalog to check it (doc, icon.svg, the status row) and copy
build/<name>.engine to dist/. To ship a new version of a released engine, raise engine_version and plug.version
together in plug.json, rebuild, and run opz catalog. Test engines (dev/engines/test) are never released.

  --dry-run   only print what would change
  --json      print the result as JSON

exit: 0 released (or already released), 1 refused (a test engine, no slot row), 2 usage`;

const command = {
  summary: "mark an engine released in the slot and status tables (before opz catalog); its plug id stays",
  usage,
  run: (args: string[], root = ROOT) =>
    guard(usage, async () => {
      const { values, positionals } = parse(args, { "dry-run": { type: "boolean" }, json: { type: "boolean" } });
      if (positionals.length !== 1) throw new UsageError("give one engine folder");
      const e = loadEngine(positionals[0]!);
      const name = e.manifest.name;
      const plugId = e.manifest.plug.id;
      const say = (o: Record<string, unknown>, text: string) =>
        console.log(values.json ? JSON.stringify({ engine: name, plugId, ...o }) : text);
      if (resolve(e.dir).startsWith(resolve(paths(root).testEngines))) {
        console.error(`${name}: a test engine (dev/engines/test) is never released`);
        return EXIT.failed;
      }
      const range = engineRange(e.dir, root);
      const tables = rangeTables(range, root);
      const slotRow = readAllocations(root, range).find((a) => a.engine === name && !a.status.startsWith("retired"));
      if (!slotRow) {
        console.error(`${name}: no row in ${tables.slotsName}; add it by hand first`);
        return EXIT.failed;
      }
      const statusRow = readEngineStatus(root, range).find((r) => r.engine === name);
      if (slotRow.status === "released" && statusRow?.status === "released" && readReadmeStatus(e.dir) === "released") {
        say({ changed: false }, `${name}: already released as plug ${plugId}; nothing to do`);
        return EXIT.ok;
      }
      const pin = range === "community" && e.manifest.sdk_version === undefined;
      if (pin) {
        if (slotRow.status === "released" || statusRow?.status === "released") {
          console.error(`${name}: already released without sdk_version. Identify its original SDK before pinning it.`);
          return EXIT.failed;
        }
        e.manifest.sdk_version = CURRENT_SDK;
      }
      const problem = publicationProblem(e, root);
      if (problem) {
        console.error(`${name}: ${problem}`);
        return EXIT.failed;
      }
      if (!values["dry-run"]) {
        if (pin) {
          const file = join(e.dir, "plug.json");
          const text = readFileSync(file, "utf8");
          const pinned = text.replace(/(\s*)("engine_version"\s*:)/, `$1"sdk_version": ${CURRENT_SDK},$1$2`);
          if (pinned === text) throw new UsageError(`missing engine_version in ${rel(file)}`);
          writeFileSync(file, pinned);
        }
        updateAllocation(name, { plugId, status: "released" }, root, range);
        if (!writeEngineStatus({ engine: name, kind: engineGroup(e.manifest), status: "released" }, root, range)) {
          console.error(`warning: ${tables.statusName} has no status table; add the engine's row by hand`);
        }
        if (!writeReadmeStatus(e.dir, "released")) console.error(`warning: no ${rel(e.dir)}/README.md for its badge`);
      }
      say(
        {
          changed: !values["dry-run"],
          dryRun: Boolean(values["dry-run"]),
          ...(pin ? { sdk_version: CURRENT_SDK } : {}),
        },
        `${name}: released as plug ${plugId}${values["dry-run"] ? " (dry run, nothing written)" : ""}\n` +
          (pin ? `  ${values["dry-run"] ? "would set" : "set"} sdk_version to ${CURRENT_SDK} in plug.json\n` : "") +
          `next: write its CPU (opz cycles) in ${tables.statusName}'s status table, then\n` +
          `      npm run opz -- build ${rel(e.dir)} && npm run opz -- catalog ${rel(e.dir)}`,
      );
      return EXIT.ok;
    }),
} satisfies Command;

export default command;
