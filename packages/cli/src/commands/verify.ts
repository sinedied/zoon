import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type EngineKind, isProbeIdentity, verifyEngine } from "@zoon/core";
import type { Command } from "../command.ts";
import { formatReport } from "../engine/device.ts";
import { loadEngine, rel } from "../engine/engine-dir.ts";
import { EXIT, exists, guard, parse, UsageError } from "../engine/util.ts";

const usage = `usage: opz verify <file.engine|engine-dir> [--slot N] [--kind synth|drum|fx] [--json]

Check a built .engine the way the OP-Z OS loader does before it is installed: every header's 0xAD marker and
checksum, every block inside the slot window, the export table at the slot base with initModule, init, onNoteOn,
onNoteOff and render (instruments) or renderFX (effects), plus zoon's slot rules (never a teenage engineering or
unproven slot, never above 89). An engine folder means its build/<name>.engine, checked against plug.json's slot and
kind.

  --slot N    the slot to check against (default: plug.json's, or inferred from the load addresses)
  --kind K    the plug kind the engine must match
  --json      print the report as JSON

exit: 0 pass, 1 fail, 2 usage`;

export default {
  summary: "check a .engine with the OP-Z loader's checks (marker, checksum, slot window, exports)",
  usage,
  run: (args) =>
    guard(usage, () => {
      const { values, positionals } = parse(
        args,
        { slot: { type: "string" }, kind: { type: "string" }, json: { type: "boolean" } },
        1,
      );
      const target = positionals[0];
      if (!target) throw new UsageError("missing <file.engine|engine-dir>");
      if (!exists(target)) throw new UsageError(`no such file or folder: ${target}`);
      let file = target;
      let slot = values.slot === undefined ? undefined : Number(values.slot);
      let kind = values.kind as EngineKind | undefined;
      let probe = false;
      if (slot !== undefined && !Number.isInteger(slot)) throw new UsageError("--slot must be a number");
      if (kind !== undefined && !["synth", "drum", "fx"].includes(kind))
        throw new UsageError("--kind is synth, drum or fx");
      if (statSync(target).isDirectory()) {
        const e = loadEngine(target);
        file = join(e.build, `${e.name}.engine`);
        if (!exists(file)) {
          console.error(`opz verify: ${rel(file)} does not exist: run opz build ${rel(e.dir)}`);
          return EXIT.failed;
        }
        slot ??= e.template ? undefined : e.manifest.memoryslot;
        kind ??= e.kind;
        probe = isProbeIdentity(e.manifest);
      }
      const report = verifyEngine(new Uint8Array(readFileSync(file)), { slot, kind, probe });
      if (values.json) {
        console.log(
          JSON.stringify({ file: rel(file), ...report, blocks: report.blocks.map(({ payload, ...b }) => b) }, null, 2),
        );
      } else {
        console.log(`engine   ${rel(file)}`);
        console.log(formatReport(report));
      }
      return report.ok ? EXIT.ok : EXIT.failed;
    }),
} satisfies Command;
