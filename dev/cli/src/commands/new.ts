import type { Command } from "../command.ts";
import { rel } from "../engine/engine-dir.ts";
import { planScaffold, scaffold } from "../engine/scaffold.ts";
import { EXIT, guard, parse, UsageError } from "../engine/util.ts";

const usage = `usage: opz new <name> --kind synth|drum|fx [--tape|--master] [--size 5|10|50] [--slot N] [--plug-id ID] [--dir DIR] [--dry-run] [--json]

Start an engine from the SDK template of its kind: engines/<name>/ with <name>.c, plug.json, presets.json,
tests/*.scn (and their golden hashes), README.md. Picks the next free plug id (from 62900) and the next free memory
slot of zoon's range, top down: the 5 KB class, then 10 KB when it is full (dev/sdk/memory-slots.md), and records the
slot there. Refuses teenage engineering's engine names and slots, and slots above 89.

  <name>          lowercase letters, digits and _, 2-24 characters (the device file is engines/<name>.engine)
  --kind K        synth (bass, lead, arp, chord), drum (kick, snare, perc, sample) or fx (FX1, FX2)
  --tape          with --kind fx: an effect for the tape track only (trackmask 0x400, "tape": true), with a tape
                  scenario and no goldens yet (dev/docs/host.md "Tape track")
  --master        with --kind fx: an effect for the master track only, from the master template (in place: out is
                  NULL there; trackmask 0x800, "master": true, a preset of the master bytes projects hold with P1 0;
                  dev/docs/host.md "Master")
  --size KB       slot class: 5, 10 or 50
  --slot N        a specific free slot instead of the next one
  --plug-id ID    a specific free plug id (62000-62999) instead of the next one
  --dir DIR       create <DIR>/<name>/ instead of engines/<name>/ (except dev/engines/inactive, the slot is recorded)
  --dry-run       only print what would be created
  --json          print the plan as JSON

exit: 0 created, 1 refused (name, slot, id), 2 usage`;

function int(v: string | undefined, what: string): number | undefined {
  if (v === undefined) return undefined;
  if (!/^\d+$/.test(v)) throw new UsageError(`${what} must be a number`);
  return Number(v);
}

export default {
  summary: "start an engine from an SDK template (free slot and plug id)",
  usage,
  run: (args) =>
    guard(usage, () => {
      const { values, positionals } = parse(
        args,
        {
          kind: { type: "string" },
          tape: { type: "boolean" },
          master: { type: "boolean" },
          size: { type: "string" },
          slot: { type: "string" },
          "plug-id": { type: "string" },
          dir: { type: "string" },
          "dry-run": { type: "boolean" },
          json: { type: "boolean" },
        },
        1,
      );
      const name = positionals[0];
      if (!name) throw new UsageError("missing <name>");
      if (!values.kind) throw new UsageError("missing --kind synth|drum|fx");
      let plan: ReturnType<typeof planScaffold>;
      try {
        plan = planScaffold({
          name,
          kind: values.kind,
          tape: !!values.tape,
          master: !!values.master,
          size: int(values.size, "--size"),
          slot: int(values.slot, "--slot"),
          plugId: int(values["plug-id"], "--plug-id"),
          into: values.dir,
        });
      } catch (e) {
        console.error(`opz new: ${(e as Error).message}`);
        return EXIT.failed;
      }
      const files = values["dry-run"] ? [] : scaffold(plan);
      if (values.json) {
        console.log(JSON.stringify({ ...plan, dryRun: !!values["dry-run"], files }, null, 2));
        return EXIT.ok;
      }
      console.log(
        `${plan.tape ? "tape " : plan.master ? "master " : ""}${plan.kind} engine ${plan.name}: plug id ${plan.plugId}, memory slot ${plan.slot} (${plan.classKb} KB)`,
      );
      if (values["dry-run"]) {
        console.log(`dry run: would create ${rel(plan.dest)}/ from ${rel(plan.template)}/`);
        return EXIT.ok;
      }
      for (const f of files) console.log(`  wrote ${rel(f)}`);
      const dir = rel(plan.dest);
      console.log(`next:
  edit ${dir}/${plan.name}.c, plug.json (summary, knob names), presets.json, tests/*.scn, README.md
  npm run opz -- sim ${dir}          render the scenarios (WAVs in ${dir}/build/sim/)
  npm run opz -- golden ${dir}       accept the renders as golden hashes
  npm run opz -- check ${dir}        scenarios, goldens and the device build
  npm run opz -- crashcheck ${dir}   then: cycles; to ship it: release, build, catalog`);
      return EXIT.ok;
    }),
} satisfies Command;
