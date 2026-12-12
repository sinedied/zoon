/**
 * `opz firmware check | stage | clean | rename-test`: the unofficial engines on an OP-Z, and their cleanup.
 *
 * check (update mode, read-only) reads both registries, the slot maps and every engine file, prints what is
 * official, zoon's or unofficial, and saves the reads and the cleanup plan. stage (normal mode, MIDI) puts the plan's
 * edited registries on the OP-Z with the file service. clean (update mode) renames them into place and deletes the
 * unofficial engine files. rename-test proves the two console commands the cleanup uses, on test files only.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { engineCheck } from "@zoon/core/firmware/check.ts";
import { cleanupProblem, engineClean, renameTest } from "@zoon/core/firmware/clean.ts";
import { type EngineReport, loadPlan, storePlan } from "@zoon/core/firmware/engines.ts";
import {
  CONSOLE_WRITES_PROVEN,
  deleteFrame,
  frameKey,
  renameFrame,
  STAGED_UPLOADS,
  TEST_UPLOADS,
  uploadedNames,
} from "@zoon/core/firmware/protocol.ts";
import { stageCleanup, stageTest } from "@zoon/core/firmware/stage.ts";
import type { FirmwareContext } from "./context.ts";
import { FirmwareError } from "./errors.ts";
import { checkOutputDir, display, safeJoin, utcStamp, writeInside } from "./output.ts";
import type { ConsoleArgs } from "./read.ts";

const KEEP = "keep it on this computer: it holds teenage engineering's files; never commit or share it";

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** The plan file: `plan.json` in `path`, or `path` itself. */
function planFile(path: string): string {
  const file = existsSync(path) && statSync(path).isDirectory() ? join(path, "plan.json") : path;
  if (!existsSync(file)) throw new FirmwareError(`${file}: no plan there (opz firmware check saves plan.json)`);
  return file;
}

/** The report as lines for the terminal. */
export function reportLines(r: EngineReport): string[] {
  const out: string[] = [];
  const where = (e: EngineReport["engines"][number]) => {
    const parts: string[] = [];
    const places = [...new Set(e.files.map((f) => f.place))];
    parts.push(places.length ? `files in ${places.join(", ")}` : "no file");
    for (const g of e.registered) parts.push(`${g.registry} registry, slot ${g.memoryslot}`);
    const plugs = [...new Set(e.plugs.map((p) => p.id))];
    if (plugs.length) parts.push(`plug${plugs.length > 1 ? "s" : ""} ${plugs.join(", ")}`);
    return parts.join("; ");
  };
  for (const kind of ["unofficial", "zoon"] as const) {
    const list = r.engines.filter((e) => e.kind === kind);
    out.push(`${kind} engines: ${list.length || "none"}`);
    for (const e of list) {
      out.push(`  ${e.name.padEnd(16)} ${where(e)}`);
      for (const n of e.notes) out.push(`  ${"".padEnd(16)} ${n}`);
    }
  }
  const official = r.engines.filter((e) => e.kind === "official");
  out.push(`official engines: ${official.length}`);
  for (const e of official.filter((x) => x.notes.length)) out.push(`  ${e.name.padEnd(16)} ${e.notes.join("; ")}`);
  out.push(
    !r.engines.some((e) => e.kind === "unofficial")
      ? "No unofficial engine on this OP-Z."
      : r.systemClean
        ? "system/content/ holds no unofficial engine: a factory reset (after a backup) is the safer fix for user/."
        : "system/content/ holds unofficial engines: a factory reset copies them back to user/.",
  );
  if (r.plan.edits.length || r.plan.deletes.length) {
    out.push("cleanup plan:");
    for (const e of r.plan.edits) {
      out.push(`  /yaffs2/${e.name}: remove ${e.removedEngines.join(", ") || "no engine"}`);
      out.push(`    and plugs ${e.removedPlugs.join(", ") || "none"} (${e.beforeSize} -> ${e.after.length} bytes)`);
    }
    for (const d of r.plan.deletes) out.push(`  delete /yaffs2/${d.name}`);
  }
  for (const w of r.warnings) out.push(`warning: ${w}`);
  for (const f of r.refusals) out.push(`refused: ${f}`);
  return out;
}

async function withLink<T>(
  a: ConsoleArgs,
  ctx: FirmwareContext,
  fn: (link: Awaited<ReturnType<FirmwareContext["openLink"]>>) => Promise<T>,
): Promise<T> {
  const port = a.port ?? (await ctx.findPort());
  await ctx.checkPort(port);
  ctx.io.out(`port ${port}`);
  const link = await ctx.openLink(port);
  try {
    return await fn(link);
  } finally {
    await link.close();
  }
}

export async function cmdCheck(a: ConsoleArgs, ctx: FirmwareContext): Promise<number> {
  const { out } = ctx.io;
  if (a.dryRun) {
    out("dry run: no port is opened. The check sends the read-only frames `opz firmware frames` lists, then one");
    out("0x19 read per registry, slot map and engine file in the device's own listing. It writes nothing.");
    return 0;
  }
  const stamp = utcStamp(ctx.now());
  if (a.out) checkOutputDir(a.out, ctx);
  const c = await withLink(a, ctx, (link) =>
    engineCheck({
      link,
      clock: ctx.clock,
      knownOs: ctx.knownOs,
      zoonEngines: ctx.zoonEngines(),
      onProgress: (p) => ctx.io.progress(`  ${Math.round(p.value * 100)}%${p.file ? ` ${p.file}` : ""}`),
    }),
  );
  ctx.io.endProgress();
  const dir = checkOutputDir(a.out ?? join(ctx.dumpRoot, c.os?.version ?? "unknown", "engines", stamp), ctx);
  await mkdir(dir, { recursive: true });
  const save = (name: string, data: Uint8Array | string) => writeInside(dir, join(dir, name), data, false);
  for (const [name, data] of c.files) await writeInside(dir, safeJoin(join(dir, "files"), name), data, false);
  if (c.listingBytes) await save("listing.txt", c.listingBytes);
  for (const [name, data] of Object.entries(c.info)) if (data) await save(`${name}.txt`, data);
  if (c.statsBefore) await save("stats-before.txt", c.statsBefore);
  if (c.statsAfter) await save("stats-after.txt", c.statsAfter);
  await save("log.txt", `${c.log.join("\n")}\n`);
  if (c.error || !c.report) {
    ctx.io.err(`stopped: ${c.error ?? "no report"}`);
    ctx.io.err(`kept what was read in ${display(dir, ctx.repoRoot)}`);
    return 1;
  }
  const r = c.report;
  out(`OP-Z ${c.serial ?? "(serial unknown)"}, OS ${c.os?.version ?? "unknown"}`);
  for (const line of reportLines(r)) out(line);
  await save(
    "check.json",
    json({
      tool: "opz firmware check",
      createdAt: ctx.now().toISOString(),
      serial: c.serial,
      os: c.os?.version ?? null,
      pageWrites: { before: c.pageWritesBefore, after: c.pageWritesAfter },
      systemClean: r.systemClean,
      engines: r.engines,
      refusals: r.refusals,
      warnings: r.warnings,
    }),
  );
  if (r.plan.edits.length || r.plan.deletes.length) {
    await save("plan.json", json(storePlan(r.plan, { createdAt: ctx.now(), serial: c.serial })));
    out(
      r.refusals.length ? "plan saved, but refused (above)" : `next: opz firmware stage ${display(dir, ctx.repoRoot)}`,
    );
  }
  out(`saved ${display(dir, ctx.repoRoot)}: ${KEEP}`);
  return 0;
}

export interface StageArgs {
  plan?: string;
  test: boolean;
  /** Part of the OP-Z's MIDI port names (default "OP-Z"). */
  match?: string;
}

export async function cmdStage(a: StageArgs, ctx: FirmwareContext): Promise<number> {
  const { out } = ctx.io;
  const loaded = a.test ? null : await loadPlan(readFileSync(planFile(a.plan ?? "."), "utf8"));
  const link = await ctx.openOpz(a.match);
  try {
    out(`MIDI ${link.name}`);
    const progress = (p: { phase: string; file?: string; done: number; total: number }) =>
      ctx.io.progress(`  ${p.phase} ${p.file ?? ""} ${p.done}/${p.total}`);
    const result = loaded
      ? await stageCleanup(link.opz, loaded.plan, loaded.serial, progress)
      : await stageTest(link.opz, progress);
    ctx.io.endProgress();
    out(`staged ${result.pushed.join(", ")} on ${result.serial ?? "the OP-Z"} (the same push again was skipped)`);
    out(
      a.test
        ? "next: switch the OP-Z off, then on while holding SCREEN, and run opz firmware rename-test"
        : `next: switch the OP-Z off, then on while holding SCREEN, and run opz firmware clean ${a.plan ?? "."} --experimental`,
    );
    return 0;
  } finally {
    await link.close();
  }
}

export interface CleanArgs extends ConsoleArgs {
  plan: string;
  experimental: boolean;
}

export async function cmdClean(a: CleanArgs, ctx: FirmwareContext): Promise<number> {
  const { out, err } = ctx.io;
  const file = planFile(a.plan);
  const { plan, serial, createdAt } = await loadPlan(readFileSync(file, "utf8"));
  out(`plan of ${createdAt} for ${serial ?? "an OP-Z of unknown serial"}:`);
  for (const e of plan.edits) {
    out(`  rename /yaffs2/${uploadedNames(STAGED_UPLOADS[e.registry]).file} over ${e.name}`);
    out(`    (removes ${e.removedEngines.join(", ") || "no engine"}; plugs ${e.removedPlugs.join(", ") || "none"})`);
  }
  for (const d of plan.deletes) out(`  delete /yaffs2/${d.name}`);
  if (a.dryRun) {
    out("dry run: no port is opened. The frames, after the read-only checks:");
    for (const e of plan.edits)
      out(`  ${frameKey(renameFrame(uploadedNames(STAGED_UPLOADS[e.registry]).file, e.name))}`);
    for (const d of plan.deletes) out(`  ${frameKey(deleteFrame(d.name))}`);
    for (const e of plan.edits) out(`  ${frameKey(deleteFrame(uploadedNames(STAGED_UPLOADS[e.registry]).inbox))}`);
    return 0;
  }
  const problem = cleanupProblem(plan, a.experimental);
  if (problem) {
    err(problem);
    if (!CONSOLE_WRITES_PROVEN) err("Add --experimental to run it anyway, on your own unit first.");
    return 1;
  }
  if (!CONSOLE_WRITES_PROVEN) err("!!! EXPERIMENTAL: the console's rename and delete aren't proven on a unit yet");
  const stamp = utcStamp(ctx.now());
  const dir = checkOutputDir(a.out ?? join(file, "..", `clean-${stamp}`), ctx);
  const c = await withLink(a, ctx, (link) =>
    engineClean({
      link,
      plan,
      serial,
      experimental: a.experimental,
      clock: ctx.clock,
      knownOs: ctx.knownOs,
      onProgress: (p) => ctx.io.progress(`  ${p.step} ${Math.round(p.value * 100)}%`),
    }),
  );
  ctx.io.endProgress();
  await mkdir(dir, { recursive: true });
  for (const [name, data] of c.backups) await writeInside(dir, safeJoin(join(dir, "backups"), name), data, false);
  await writeInside(dir, join(dir, "log.txt"), `${c.log.join("\n")}\n`, false);
  await writeInside(
    dir,
    join(dir, "clean.json"),
    json({
      tool: "opz firmware clean",
      createdAt: ctx.now().toISOString(),
      serial: c.serial,
      os: c.os?.version ?? null,
      done: c.done,
      problems: c.problems,
      error: c.error,
      pageWrites: { before: c.pageWritesBefore, after: c.pageWritesAfter },
    }),
    false,
  );
  for (const d of c.done) out(`  ${d}`);
  for (const p of c.problems) err(`  unexpected: ${p}`);
  out(`saved ${display(dir, ctx.repoRoot)} (the files before the change in backups/): ${KEEP}`);
  if (c.error) {
    err(`stopped in ${c.error.step}: ${c.error.message}`);
    return 1;
  }
  out("done: switch the OP-Z off with the knob, then on normally");
  return c.problems.length ? 1 : 0;
}

export async function cmdRenameTest(a: ConsoleArgs, ctx: FirmwareContext): Promise<number> {
  const { out, err } = ctx.io;
  const names = Object.values(TEST_UPLOADS).flatMap((u) => Object.values(uploadedNames(u)));
  if (a.dryRun) {
    out("dry run: no port is opened. After the read-only checks:");
    out(`  ${frameKey(renameFrame(uploadedNames(TEST_UPLOADS.a).file, uploadedNames(TEST_UPLOADS.b).file))}`);
    for (const n of names) out(`  ${frameKey(deleteFrame(n))}`);
    return 0;
  }
  const stamp = utcStamp(ctx.now());
  const dir = checkOutputDir(a.out ?? join(ctx.dumpRoot, "console", stamp), ctx);
  const t = await withLink(a, ctx, (link) => renameTest({ link, clock: ctx.clock }));
  await mkdir(dir, { recursive: true });
  await writeInside(dir, join(dir, "log.txt"), `${t.log.join("\n")}\n`, false);
  const { log: _log, ...result } = t;
  await writeInside(dir, join(dir, "rename-test.json"), json({ tool: "opz firmware rename-test", ...result }), false);
  out(`rename replaces an existing file: ${t.renameReplaces ?? "unclear"}`);
  out(`delete removed every test file: ${t.deleted ?? "unclear"}`);
  out(`n_page_writes ${t.pageWritesBefore} before, ${t.pageWritesAfter} after`);
  out(`saved ${display(dir, ctx.repoRoot)}`);
  if (t.error) {
    err(`stopped: ${t.error}`);
    return 1;
  }
  return t.renameReplaces && t.deleted ? 0 : 1;
}
