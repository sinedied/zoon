import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { engineGroup, PLUG_IDS, prettyJson } from "@op-zoo/core";
import type { Command } from "../command.ts";
import { pickReleasedPlugId, updateAllocation, usedResources } from "../engine/allocations.ts";
import { loadEngine } from "../engine/engine-dir.ts";
import { writeEngineStatus } from "../engine/engine-status.ts";
import { EXIT, guard, parse, rel, UsageError } from "../engine/util.ts";

const usage = `usage: opz release <engine-dir> [--dry-run] [--json]

Give a test engine its released identity: the first free released plug id (62000-62899) goes into plug.json, its
row in dev/sdk/memory-slots.md (status "released") and its row in the status table of engines/README.md (status
"released": fill in its CPU from opz cycles). Then run opz build (catalog wants a build newer than plug.json)
and opz catalog to check it (doc, icon.svg, no tweaks, the status row) and copy build/<name>.engine to dist/.
An engine that already has a released id is left as it is. To ship a new version of a released engine, raise
engine_version and plug.version together in plug.json instead, rebuild, and run opz catalog.

  --dry-run   only print what would change
  --json      print the result as JSON

exit: 0 released (or already released), 1 refused (no free id), 2 usage`;

const command: Command = {
  summary: "give a test engine a released plug id and record it (before opz catalog)",
  usage,
  run: (args) =>
    guard(usage, async () => {
      const { values, positionals } = parse(args, { "dry-run": { type: "boolean" }, json: { type: "boolean" } });
      if (positionals.length !== 1) throw new UsageError("give one engine folder");
      const e = loadEngine(positionals[0]!);
      const name = e.manifest.name;
      const current = e.manifest.plug.id;
      const say = (o: Record<string, unknown>, text: string) =>
        console.log(values.json ? JSON.stringify({ engine: name, ...o }) : text);
      if (current >= PLUG_IDS.released.first && current <= PLUG_IDS.released.last) {
        say({ plugId: current, changed: false }, `${name}: already released as plug ${current}; nothing to do`);
        return EXIT.ok;
      }
      const used = usedResources().ids;
      used.delete(current);
      const id = pickReleasedPlugId(used);
      if (id === null) {
        console.error(`${name}: no free released plug id left in ${PLUG_IDS.released.first}-${PLUG_IDS.released.last}`);
        return EXIT.failed;
      }
      if (!values["dry-run"]) {
        const path = join(e.dir, "plug.json");
        const manifest = JSON.parse(readFileSync(path, "utf8"));
        manifest.plug.id = id;
        writeFileSync(path, prettyJson(manifest));
        if (!updateAllocation(name, { plugId: id, status: "released" })) {
          console.error(`warning: ${name} has no row in dev/sdk/memory-slots.md; add it by hand`);
        }
        if (!writeEngineStatus({ engine: name, kind: engineGroup(e.manifest), status: "released" })) {
          console.error("warning: engines/README.md has no status table; add the engine's row by hand");
        }
      }
      say(
        { plugId: id, previous: current, changed: !values["dry-run"], dryRun: Boolean(values["dry-run"]) },
        `${name}: plug ${current} → ${id}${values["dry-run"] ? " (dry run, nothing written)" : ""}\n` +
          `next: write its CPU (opz cycles) in engines/README.md's status table, then\n` +
          `      npm run opz -- build ${rel(e.dir)} && npm run opz -- catalog ${rel(e.dir)}`,
      );
      return EXIT.ok;
    }),
};

export default command;
