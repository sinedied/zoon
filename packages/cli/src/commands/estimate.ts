import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseLdr, verifyEngine } from "@zoon/core";
import type { Command } from "../command.ts";
import { estimate, type HwLoop, parseListing } from "../engine/estimate.ts";
import { EXIT, guard, parse, paths, run, ToolchainMissing, table, UsageError } from "../engine/util.ts";

const LANGUAGE = "blackfinplus:LE:32:default";

const usage = `usage: opz estimate <file.engine> [--ghidra PATH] [--json]

A static cycle estimate of an engine binary, for engines the GNU simulator can't run (TE's use Blackfin+
instructions): Ghidra disassembles it (headless, with the Blackfin+ extension, language ${LANGUAGE}) from its export
entries, and render's or renderFX's hardware loops are counted in issue slots (one per instruction or parallel
bundle: one cycle each, no stalls). Per call = what runs outside the loops (at most once) plus each top-level loop's
count x its body (nested loops multiplied in); loops counted by a register are listed but not counted. Divided by
the 64 frames of a block, that is cycles per sample: a floor, comparable with opz cycles. Every file goes to a
temporary directory, removed after the run (TE's engines stay out of the repository).

  --ghidra PATH   Ghidra's support/analyzeHeadless (default: $OPZ_GHIDRA, then Homebrew's ghidra, then the one
                  next to ghidraRun on the PATH)
  --json          print the estimate as JSON

exit: 0 done, 1 failed, 2 usage, 3 no Ghidra`;

function findHeadless(given?: string): string {
  const candidates = [given, process.env.OPZ_GHIDRA];
  for (const cellar of ["/opt/homebrew/Cellar/ghidra", "/usr/local/Cellar/ghidra"]) {
    if (!existsSync(cellar)) continue;
    for (const v of readdirSync(cellar).sort().reverse())
      candidates.push(join(cellar, v, "libexec/support/analyzeHeadless"));
  }
  const which = run("which", ["ghidraRun"]);
  if (which.code === 0 && which.stdout.trim()) {
    const bin = dirname(realpathSync(which.stdout.trim()));
    candidates.push(join(bin, "support/analyzeHeadless"), join(bin, "../libexec/support/analyzeHeadless"));
  }
  const found = candidates.find((c) => c && existsSync(c));
  if (!found)
    throw new ToolchainMissing(
      "Ghidra's analyzeHeadless not found: install Ghidra (and its Blackfin+ extension) or pass --ghidra",
    );
  return found;
}

function loopRows(loops: readonly HwLoop[], depth = 0): string[][] {
  return loops.flatMap((l) => [
    [
      `${"  ".repeat(depth)}0x${l.setup.toString(16)}`,
      `${l.counter} = ${l.count ?? l.countText}`,
      String(l.ownSlots),
      l.cost === null ? "?" : String(l.cost),
      l.cost === null ? "?" : (l.cost / 64).toFixed(1),
    ],
    ...loopRows(l.children, depth + 1),
  ]);
}

export default {
  summary: "Static cycle estimate of an .engine binary (Ghidra, Blackfin+): for engines the simulator can't run",
  usage,
  run: (args) =>
    guard(usage, () => {
      const { values, positionals } = parse(args, { ghidra: { type: "string" }, json: { type: "boolean" } }, 1);
      const file = positionals[0];
      if (!file) throw new UsageError("missing <file.engine>");
      const bytes = new Uint8Array(readFileSync(file));
      const rep = verifyEngine(bytes, {});
      if (!rep.window || !rep.kind) throw new UsageError(`${file}: not an engine (${rep.errors.join("; ")})`);
      const headless = findHeadless(values.ghidra);
      const base = rep.window.base;
      const image = new Uint8Array(rep.window.size);
      let end = 0;
      for (const b of parseLdr(bytes).blocks) {
        if (b.flags & 0x1100 || !b.count) continue;
        image.set(b.payload, b.target - base);
        end = Math.max(end, b.target - base + b.count);
      }
      const entries = [...rep.exports].sort((a, b) => a.target - b.target);
      const renderName = rep.kind === "effect" ? "renderFX" : "render";
      const render = entries.find((e) => e.name === renderName);
      if (!render) throw new UsageError(`${file}: no ${renderName} export`);
      const next = entries.find((e) => e.target > render.target)?.target ?? base + end;
      const work = mkdtempSync(join(tmpdir(), "opz-estimate-"));
      try {
        const bin = join(work, "image.bin");
        const listing = join(work, "listing.txt");
        writeFileSync(bin, image.subarray(0, end));
        mkdirSync(join(work, "proj"));
        const r = run(headless, [
          join(work, "proj"),
          "estimate",
          "-import",
          bin,
          "-processor",
          LANGUAGE,
          "-loader",
          "BinaryLoader",
          "-loader-baseAddr",
          `0x${base.toString(16)}`,
          "-noanalysis",
          "-scriptPath",
          join(paths().root, "packages/cli/ghidra"),
          "-postScript",
          "DumpListing.java",
          listing,
          ...entries.map((e) => e.target.toString(16)),
          "-deleteProject",
        ]);
        if (!existsSync(listing)) {
          const tail = (r.stdout + r.stderr).trim().split("\n").slice(-5).join("\n");
          throw new Error(`Ghidra produced no listing (is the Blackfin+ extension installed?):\n${tail}`);
        }
        const est = estimate(parseListing(readFileSync(listing, "utf8")), render.target, next);
        const name = file.replace(/^.*\//, "");
        if (values.json) {
          console.log(
            JSON.stringify(
              {
                engine: name,
                kind: rep.kind,
                slot: rep.slot,
                render: `0x${render.target.toString(16)}`,
                ...est,
                perSample: est.perCall / 64,
              },
              (k, v) => (k === "setup" || k === "start" || k === "end" ? `0x${(v as number).toString(16)}` : v),
              2,
            ),
          );
        } else {
          console.log(
            `${name} (${rep.kind}, slot ${rep.slot}): ${renderName} at 0x${render.target.toString(16)}, ${est.instructions} instructions, ${est.slots} issue slots`,
          );
          console.log(table([["loop", "count", "own slots", "per call", "per sample"], ...loopRows(est.loops)]));
          console.log(
            `outside the loops: ${est.outside} issue slots (at most once per call)\n` +
              `per call at most ${est.perCall} cycles = ${(est.perCall / 64).toFixed(1)} per sample (every loop counted: loops on separate paths add up here)`,
          );
        }
        return EXIT.ok;
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    }),
} satisfies Command;
