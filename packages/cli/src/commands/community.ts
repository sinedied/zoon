import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "../command.ts";
import { loadEngine, rel } from "../engine/engine-dir.ts";
import { move, planMove } from "../engine/move.ts";
import { COMMUNITY_REPO, linkSource, syncSource } from "../engine/sources.ts";
import { EXIT, guard, parse, paths, run, UsageError } from "../engine/util.ts";
import { markdown, type VerifyReport, verifyEngine } from "../engine/verify.ts";

const usage = `usage: opz community [--link] [--repo URL]
       opz community move <engine-dir> [--slot N] [--plug-id ID] [--author HANDLE] [--dry-run] [--json]
       opz community verify [engine-dir...] [--changed REF] [--no-device] [--quick] [--toolchain DIR] [--markdown] [--json]

The community engines (sinedied/zoon-community): engines OP-Z users make and contribute, in their own part of zoon's
memory slots and plug ids (dev/sdk/memory-slots.md § Community range), their rows in community/engines/README.md and
community/memory-slots.md. Commit their changes in community/ (git -C community), never in zoon.

opz community: clones the repository into community/ (git-ignored) or pulls it when it is there, then links each
community/engines/<name>/ as engines/<name>, so every command, page and skill finds them where the other engines are.
The links are listed in the repository's info/exclude, never committed.
  --link        only link what community/ holds, no clone or pull (CI checks it out itself)
  --repo URL    clone this repository instead (your fork); env ZOON_COMMUNITY_REPO does the same
                (default ${COMMUNITY_REPO})

opz community move: makes an engine created among zoon's (engines/<name>/, never released, not a private one) a
community engine: moves its folder to community/engines/ (linked back), gives it the community's next slot of its
class and plug id, moves its rows to the community's tables and raises engine_version and plug.version. On a
community engine, it moves it to another slot (--slot, or the next free one): what to do when another contribution
took its slot first. A unit that played it keeps the old plug: clear it from its slots.
  --slot N      a specific free slot of the community's
  --plug-id ID  a specific free plug id of the community's (an engine that is the community's already keeps its own)
  --author H    set plug.json's author (a GitHub handle)

opz community verify: the gate a community engine passes before it is published, and what zoon-community's CI runs:
  zoon        this zoon is the main CI verifies with: no commit or edit to its CLI, SDK or simulator that origin/main
              lacks or has (a warning, after a git fetch outside CI)
  identity    in community/, its slot and plug id the community's, recorded for it, used by no other engine, its name
              no TE engine's nor zoon's
  code        it includes only the SDK's headers, freestanding C headers and its own files, no asm outside
              #if defined(__bfin__), no file of another kind in its folder
  sdk         plug.json's required sdk_version, used for the engine only. The compiler, host and checks stay current
  build       the device build into its slot (the hang trap included), isolated in build/verify/
  release     opz catalog's checks (doc, icon, README, presets, author, status row with its CPU) and a CHANGELOG.md
  check       the manifest, every scenario in the simulator, the goldens
  dist        dist/<name>.engine is byte for byte a fresh build of its source
  wasm        dist/<name>.wasm against a fresh build with CI's wasi-sdk (dev/toolchain/wasi-sdk.sh): a warning,
              with another toolchain too
  crashcheck  opz crashcheck --full: 0 errors
  cycles      opz cycles within its kind's budget (no exceptions for community engines)
  loops       .agents/skills/opz-engine/scripts/loops.ts' list, to review
Default: every engine of community/engines/.
  --changed REF  only the engines community/'s commits since REF touched (a pull request's base)
  --no-device    identity, code, release and check only (no Blackfin toolchain)
  --quick        crashcheck without --full, cycles --quick
  --markdown     print each engine's summary for its pull request (slot, plug id, size, CPU, crash check)
  --json         print the reports as JSON

exit: 0 linked, moved or verified, 1 refused or a step failed, 2 usage, 3 no toolchain`;

function int(v: string | undefined, what: string): number | undefined {
  if (v === undefined) return undefined;
  if (!/^\d+$/.test(v)) throw new UsageError(`${what} must be a number`);
  return Number(v);
}

function sync(args: string[]): number {
  const { values } = parse(args, { link: { type: "boolean" }, repo: { type: "string" } }, 0);
  if (!values.link) {
    const s = syncSource("community", undefined, values.repo);
    if (s.action === "skipped") {
      console.error(`community: could not clone the community engines (${s.message})`);
      return EXIT.failed;
    }
    if (s.action === "pull failed")
      console.error(`community: git pull failed (${s.message}): linking community/ as it is`);
    else if (s.action !== "not a clone") console.log(`community: ${s.action} community/`);
  }
  const r = linkSource("community");
  for (const f of r.removed) console.log(`community: removed the stale link ${rel(f)}`);
  if (r.linked.length) console.log(`community: linked ${r.linked.map(rel).join(", ")}`);
  else console.log("community: no engines in community/ yet");
  for (const f of r.blocked) {
    console.error(`community: ${rel(f)} is in the way (another engine of that name): rename the community one`);
  }
  return r.blocked.length ? EXIT.failed : EXIT.ok;
}

function moveCommand(args: string[]): number {
  const { values, positionals } = parse(
    args,
    {
      slot: { type: "string" },
      "plug-id": { type: "string" },
      author: { type: "string" },
      "dry-run": { type: "boolean" },
      json: { type: "boolean" },
    },
    1,
  );
  if (!positionals[0]) throw new UsageError("missing <engine-dir>");
  let plan: ReturnType<typeof planMove>;
  try {
    plan = planMove({
      dir: positionals[0],
      slot: int(values.slot, "--slot"),
      plugId: int(values["plug-id"], "--plug-id"),
      author: values.author,
    });
  } catch (e) {
    console.error(`opz community move: ${(e as Error).message}`);
    return EXIT.failed;
  }
  const files = values["dry-run"] ? [] : move(plan);
  if (values.json) {
    console.log(JSON.stringify({ ...plan, dryRun: !!values["dry-run"], files: files.map(rel) }, null, 2));
    return EXIT.ok;
  }
  const what = plan.action === "adopt" ? "a community engine" : "in another of the community's slots";
  console.log(
    `${plan.name}: ${what}${values["dry-run"] ? " (dry run, nothing written)" : ""}\n` +
      `  memory slot ${plan.from.slot} → ${plan.to.slot} (${plan.to.classKb} KB), plug id ${plan.from.plugId} → ${plan.to.plugId}\n` +
      `  engine_version and plug.version → ${plan.versions.engine}, ${plan.versions.plug}` +
      (plan.action === "adopt"
        ? `\n  ${rel(plan.from.dir)}/ → ${rel(plan.to.dir)}/ (linked as engines/${plan.name})`
        : ""),
  );
  if (values["dry-run"]) return EXIT.ok;
  for (const f of files) console.log(`  wrote ${rel(f)}`);
  console.log(`next:
  npm run opz -- check engines/${plan.name} && npm run opz -- build engines/${plan.name}
  commit in community/ (git -C community)${plan.action === "adopt" ? ", and zoon's tables here (its rows are gone)" : ""}
  on an OP-Z that had it: install it again (the app), restart, then clear the old plug ${plan.from.plugId === plan.to.plugId ? "" : `(id ${plan.from.plugId}) `}from its slots`);
  return EXIT.ok;
}

/** The community engines community/'s commits since `ref` touched. */
function changedEngines(ref: string): string[] {
  const community = paths().community;
  const r = run("git", ["-C", community, "diff", "--name-only", `${ref}...HEAD`, "--", "engines/"]);
  if (r.code !== 0) throw new UsageError(`git diff ${ref}...HEAD in community/ failed: ${r.stderr.trim()}`);
  const names = new Set(
    r.stdout
      .split("\n")
      .map((l) => l.split("/")[1])
      .filter((n): n is string => !!n),
  );
  return [...names].filter((n) => existsSync(join(community, "engines", n, "plug.json"))).sort();
}

function verifyCommand(args: string[]): number {
  const { values, positionals } = parse(args, {
    changed: { type: "string" },
    "no-device": { type: "boolean" },
    quick: { type: "boolean" },
    toolchain: { type: "string" },
    markdown: { type: "boolean" },
    json: { type: "boolean" },
  });
  const p = paths();
  if (!existsSync(p.communitySlotsTable)) {
    console.error("opz community verify: no community/: run npm run community first");
    return EXIT.failed;
  }
  const all = existsSync(p.communityEngines)
    ? readdirSync(p.communityEngines)
        .filter((n) => existsSync(join(p.communityEngines, n, "plug.json")))
        .sort()
    : [];
  const dirs = positionals.length
    ? positionals
    : (values.changed ? changedEngines(values.changed) : all).map((n) => join(p.engines, n));
  if (!dirs.length) {
    console.log(values.changed ? `community: no engine changed since ${values.changed}` : "community: no engines yet");
    return EXIT.ok;
  }
  const reports: VerifyReport[] = dirs.map((d) =>
    verifyEngine(loadEngine(d), {
      device: !values["no-device"],
      quick: !!values.quick,
      ...(values.toolchain ? { toolchain: values.toolchain } : {}),
    }),
  );
  if (values.json) {
    console.log(
      JSON.stringify(
        reports.map((r) => ({ ...r, dir: rel(r.dir) })),
        null,
        2,
      ),
    );
  } else if (values.markdown) {
    console.log(reports.map((r) => `### ${r.name}\n\n${markdown(r)}`).join("\n\n"));
  } else {
    for (const r of reports) {
      console.log(`community engine ${rel(r.dir)}: ${r.ok ? "ready" : "not ready"}`);
      for (const s of r.steps) {
        const [first, ...rest] = s.detail.split("\n");
        console.log(`  ${s.status.padEnd(4)}  ${s.step.padEnd(10)} ${first ?? ""}`);
        for (const line of rest) console.log(`                   ${line}`);
      }
    }
  }
  const toolchain = reports.some((r) =>
    r.steps.some((s) => s.step === "build" && /no Blackfin toolchain/.test(s.detail)),
  );
  return reports.every((r) => r.ok) ? EXIT.ok : toolchain ? EXIT.toolchain : EXIT.failed;
}

export default {
  summary: "the community engines: clone and link them, move an engine into them, verify one before publishing",
  usage,
  run: (args) =>
    guard(usage, () => {
      const [sub, ...rest] = args;
      if (sub === "move") return moveCommand(rest);
      if (sub === "verify") return verifyCommand(rest);
      return sync(args);
    }),
} satisfies Command;
