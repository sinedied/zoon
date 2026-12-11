/**
 * The engine cleanup over the update-mode console, and the rename test that proves its two file commands.
 *
 * The edited registries were put on the unit beforehand by the file service (normal mode: stage.ts), as
 * user/settings/zoon-clean-*.json. The cleanup checks everything first (the unit, the OS, the staged files against
 * the plan's hashes, each registry unchanged since the check or holding the same entries, each file to delete against
 * its hash) and keeps a copy of every file it replaces or deletes. Then, system registry first: 0x37 renames the
 * staged file over plugs.json (yaffs2 replaces the target in one step), the listing and a read-back confirm it. Then
 * 0x29 deletes each unofficial engine file and the file service's inbox copies, the listing confirms it.
 */

import { sha256Hex } from "../hash.ts";
import { type Clock, ConsoleDevice, type SerialLink, systemClock, CONSOLE_TIMEOUTS as T } from "./device.ts";
import { type CleanupPlan, editRegistry, registryContent, serialOf } from "./engines.ts";
import { FirmwareError, RefusedError } from "./errors.ts";
import { KNOWN_OS, type KnownOs } from "./known.ts";
import type { Listing } from "./listing.ts";
import { judgeOs, type OsVerdict } from "./os.ts";
import {
  CONSOLE_WRITES_PROVEN,
  deleteFrame,
  INFO,
  READ_NAMES,
  readFrame,
  renameFrame,
  STAGED_UPLOADS,
  TEST_UPLOADS,
  TYPE_DELETE,
  TYPE_RENAME,
  uploadedNames,
} from "./protocol.ts";
import {
  defaultWait,
  pageWrites,
  readFile,
  readListing,
  readStats,
  replyLogs,
  type Steps,
  startConsole,
} from "./steps.ts";

/** How long a delete or rename may take to answer (its reply is not needed: the listing decides). */
const WRITE_REPLY_MS = 5000;

/** Files the bootloader's own logging may change during a session: not compared. */
function isLog(name: string): boolean {
  return name.startsWith("tmp/") || name.startsWith("logs/");
}

function sizes(listing: Listing): Map<string, number> {
  return new Map(listing.files.map((f) => [f.name, f.size]));
}

function hex(data: Uint8Array): string {
  return Array.from(data, (b) => b.toString(16).padStart(2, "0")).join(" ");
}

async function write(s: Steps, frame: Uint8Array, type: number, what: string): Promise<void> {
  s.log(what);
  const reply = await s.dev.request(frame, type, { firstMs: WRITE_REPLY_MS, idleMs: T.idleMs });
  if (reply) replyLogs(s, reply);
  s.log(reply?.payload ? `  reply: ${hex(reply.payload) || "empty"}` : "  no reply (the listing decides)");
}

async function osVerdict(s: Steps, listing: Listing, known: readonly KnownOs[]): Promise<OsVerdict> {
  const listed = sizes(listing);
  const names = READ_NAMES.filter((n) => listed.has(n));
  s.dev.allowReadsForThisRun(names, listing);
  const got = new Map<string, Uint8Array>();
  for (const n of names) got.set(n, await readFile(s, n, readFrame(n), listed.get(n) ?? null));
  const verdict = await judgeOs(got.get("os.crc32") ?? null, got.get("os.ldr") ?? null, known);
  for (const line of verdict.lines) s.log(`  ${line}`);
  return verdict;
}

export type CleanStep = "start" | "checks" | "rename" | "delete" | "verify";

export interface CleanProgress {
  step: CleanStep;
  /** 0 to 1. */
  value: number;
}

export interface EngineClean {
  serial: string | null;
  os: OsVerdict | null;
  statsBefore: string | null;
  statsAfter: string | null;
  pageWritesBefore: number | null;
  pageWritesAfter: number | null;
  listingBefore: Listing | null;
  listingAfter: Listing | null;
  /** Every file as it was before it was replaced or deleted, by name below /yaffs2/. */
  backups: Map<string, Uint8Array>;
  /** What was done, in order. */
  done: string[];
  /** Differences of the final listing that the plan doesn't explain. */
  problems: string[];
  log: string[];
  error: { step: CleanStep; message: string } | null;
}

export interface EngineCleanOptions {
  link: SerialLink;
  plan: CleanupPlan;
  /** The serial of the unit the plan was made on (the check's 0x07): another unit is refused. */
  serial: string | null;
  /** Runs although 0x29 and 0x37 aren't proven on a unit yet (CONSOLE_WRITES_PROVEN). */
  experimental?: boolean;
  clock?: Clock;
  knownOs?: readonly KnownOs[];
  onProgress?: (p: CleanProgress) => void;
  wait?: (ms: number) => Promise<void>;
}

/** Why `plan` can't be run at all (before a port is opened), or null. */
export function cleanupProblem(plan: CleanupPlan, experimental: boolean): string | null {
  if (!CONSOLE_WRITES_PROVEN && !experimental) {
    return "The console's rename and delete aren't proven on a unit yet (opz firmware rename-test).";
  }
  if (plan.edits.length === 0 && plan.deletes.length === 0) return "Nothing to clean.";
  return null;
}

export async function engineClean(o: EngineCleanOptions): Promise<EngineClean> {
  const c: EngineClean = {
    serial: null,
    os: null,
    statsBefore: null,
    statsAfter: null,
    pageWritesBefore: null,
    pageWritesAfter: null,
    listingBefore: null,
    listingAfter: null,
    backups: new Map(),
    done: [],
    problems: [],
    log: [],
    error: null,
  };
  const log = (line: string) => c.log.push(line);
  let step: CleanStep = "start";
  const enter = (s: CleanStep, value: number) => {
    step = s;
    o.onProgress?.({ step: s, value });
  };
  const refused = cleanupProblem(o.plan, o.experimental === true);
  if (refused) {
    c.error = { step, message: refused };
    return c;
  }
  const dev = new ConsoleDevice({ link: o.link, clock: o.clock ?? systemClock, log });
  const steps: Steps = { dev, log, wait: o.wait ?? defaultWait };
  const { plan } = o;
  try {
    enter("start", 0);
    await startConsole(steps);
    const serialInfo = INFO.find((i) => i.name === "serial")!;
    log("0x07 serial");
    const reply = await dev.request(serialInfo.frame, serialInfo.type, { firstMs: T.infoFirstMs, idleMs: T.idleMs });
    c.serial = serialOf(reply?.payload);
    log(`  serial ${c.serial ?? "unknown"}`);
    if (o.serial && c.serial && o.serial !== c.serial) {
      throw new RefusedError(`this OP-Z is ${c.serial}, the plan is for ${o.serial}`);
    }
    c.statsBefore = await readStats(steps);
    c.pageWritesBefore = pageWrites(c.statsBefore);
    const before = (await readListing(steps)).listing;
    c.listingBefore = before;
    if (before.cut) throw new FirmwareError("the listing was cut at 32 KB");

    enter("checks", 0.1);
    c.os = await osVerdict(steps, before, o.knownOs ?? KNOWN_OS);
    if (c.os.problem || !c.os.version) throw new RefusedError(c.os.problem ?? "not a known OS");
    const listed = sizes(before);
    const staged = plan.edits.map((e) => ({ edit: e, ...uploadedNames(STAGED_UPLOADS[e.registry]) }));
    const deletes = plan.deletes.filter((d) => {
      if (listed.has(d.name)) return true;
      log(`  /yaffs2/${d.name} is already gone`);
      return false;
    });
    for (const s of staged) {
      if (listed.get(s.file) !== s.edit.after.length) {
        throw new RefusedError(`/yaffs2/${s.file} isn't on the OP-Z as staged: stage the plan again (normal mode)`);
      }
      if (!listed.has(s.edit.name)) throw new RefusedError(`/yaffs2/${s.edit.name} isn't on the OP-Z`);
    }
    for (const d of deletes) {
      if (listed.get(d.name) !== d.size) throw new RefusedError(`/yaffs2/${d.name} changed since the check`);
    }
    dev.allowReadsForThisRun([...staged.flatMap((s) => [s.file, s.edit.name]), ...deletes.map((d) => d.name)], before);
    for (const s of staged) {
      const data = await readFile(steps, s.file, readFrame(s.file), s.edit.after.length);
      if ((await sha256Hex(data)) !== s.edit.afterSha256) {
        throw new RefusedError(`/yaffs2/${s.file} isn't the staged registry: stage the plan again (normal mode)`);
      }
      const current = await readFile(steps, s.edit.name, readFrame(s.edit.name), listed.get(s.edit.name) ?? null);
      if ((await sha256Hex(current)) !== s.edit.beforeSha256) {
        const drop = { engines: new Set(s.edit.removedEngines), plugs: new Set(s.edit.removedPlugs) };
        let same = false;
        try {
          same = registryContent(editRegistry(current, drop).data) === registryContent(s.edit.after);
        } catch {
          same = false;
        }
        if (!same) throw new RefusedError(`/yaffs2/${s.edit.name} changed since the check: check again`);
        log(`  /yaffs2/${s.edit.name} was rewritten since the check, with the same entries`);
      }
      c.backups.set(s.edit.name, current);
    }
    for (const d of deletes) {
      const data = await readFile(steps, d.name, readFrame(d.name), d.size);
      if ((await sha256Hex(data)) !== d.sha256) throw new RefusedError(`/yaffs2/${d.name} changed since the check`);
      c.backups.set(d.name, data);
    }
    const inbox = staged.map((s) => s.inbox).filter((n) => listed.has(n));
    dev.allowWritesForThisRun(
      {
        renames: staged.map((s) => [s.file, s.edit.name] as const),
        deletes: [...deletes.map((d) => d.name), ...inbox],
      },
      before,
    );

    enter("rename", 0.4);
    for (const s of staged) {
      await write(
        steps,
        renameFrame(s.file, s.edit.name),
        TYPE_RENAME,
        `0x37 rename /yaffs2/${s.file} over ${s.edit.name}`,
      );
      const now = sizes((await readListing(steps)).listing);
      if (now.has(s.file)) {
        throw new FirmwareError(
          `the rename left /yaffs2/${s.file} in place: ${s.edit.name} is as it was` +
            (c.done.length ? ` (done before: ${c.done.join("; ")})` : ""),
        );
      }
      const data = await readFile(steps, s.edit.name, readFrame(s.edit.name), s.edit.after.length);
      if ((await sha256Hex(data)) !== s.edit.afterSha256) {
        throw new FirmwareError(`/yaffs2/${s.edit.name} isn't the staged registry after the rename`);
      }
      c.done.push(
        `${s.edit.name}: ${s.edit.removedEngines.length} engines, ${s.edit.removedPlugs.length} plugs removed`,
      );
    }

    enter("delete", 0.7);
    for (const name of [...deletes.map((d) => d.name), ...inbox]) {
      await write(steps, deleteFrame(name), TYPE_DELETE, `0x29 delete /yaffs2/${name}`);
    }
    enter("verify", 0.9);
    const after = (await readListing(steps)).listing;
    c.listingAfter = after;
    const now = sizes(after);
    const gone = [...deletes.map((d) => d.name), ...inbox];
    const left = gone.filter((n) => now.has(n));
    for (const n of gone) if (!now.has(n)) c.done.push(`deleted ${n}`);
    if (left.length) throw new FirmwareError(`still on the OP-Z after the delete: ${left.join(", ")}`);
    const expected = new Map(listed);
    for (const n of [...gone, ...staged.map((s) => s.file)]) expected.delete(n);
    for (const s of staged) expected.set(s.edit.name, s.edit.after.length);
    for (const [name, size] of expected) {
      if (isLog(name)) continue;
      if (!now.has(name)) c.problems.push(`${name} is gone`);
      else if (now.get(name) !== size) c.problems.push(`${name}: ${now.get(name)} bytes, was ${size}`);
    }
    for (const name of now.keys()) if (!expected.has(name) && !isLog(name)) c.problems.push(`${name} is new`);
    c.statsAfter = await readStats(steps);
    c.pageWritesAfter = pageWrites(c.statsAfter);
    log(`n_page_writes ${c.pageWritesBefore} before, ${c.pageWritesAfter} after`);
    enter("verify", 1);
  } catch (e) {
    c.error = { step, message: e instanceof Error ? e.message : String(e) };
    log(`STOPPED in ${step}: ${c.error.message}`);
  }
  return c;
}

// --- the rename test (H-U2) ---

/** The rename test's files, staged in normal mode (stageTest). */
export const TEST_CONTENT = Object.freeze({
  a: "zoon rename test: file A\n",
  b: "zoon rename test: file B\n",
} as const);

export interface RenameTest {
  /** 0x37 replaced the existing target (yaffs2's rename); false: it left both files; null: not known. */
  renameReplaces: boolean | null;
  /** 0x29 removed every test file. */
  deleted: boolean | null;
  pageWritesBefore: number | null;
  pageWritesAfter: number | null;
  statsBefore: string | null;
  statsAfter: string | null;
  log: string[];
  error: string | null;
}

/**
 * Renames user/settings/zoon-test-a.txt over zoon-test-b.txt, reads the target back, then deletes both and the file
 * service's inbox copies: the listing and the statistics around each step. Only those four names can be written.
 */
export async function renameTest(o: {
  link: SerialLink;
  clock?: Clock;
  wait?: (ms: number) => Promise<void>;
}): Promise<RenameTest> {
  const t: RenameTest = {
    renameReplaces: null,
    deleted: null,
    pageWritesBefore: null,
    pageWritesAfter: null,
    statsBefore: null,
    statsAfter: null,
    log: [],
    error: null,
  };
  const log = (line: string) => t.log.push(line);
  const dev = new ConsoleDevice({ link: o.link, clock: o.clock ?? systemClock, log });
  const steps: Steps = { dev, log, wait: o.wait ?? defaultWait };
  const a = uploadedNames(TEST_UPLOADS.a);
  const b = uploadedNames(TEST_UPLOADS.b);
  const text = (data: Uint8Array) => new TextDecoder().decode(data);
  try {
    await startConsole(steps);
    t.statsBefore = await readStats(steps);
    t.pageWritesBefore = pageWrites(t.statsBefore);
    const before = (await readListing(steps)).listing;
    const listed = sizes(before);
    for (const n of [a.file, b.file]) {
      if (!listed.has(n)) throw new FirmwareError(`/yaffs2/${n} isn't on the OP-Z: stage the test first (normal mode)`);
    }
    dev.allowReadsForThisRun([a.file, b.file], before);
    if (text(await readFile(steps, a.file, readFrame(a.file), listed.get(a.file) ?? null)) !== TEST_CONTENT.a) {
      throw new FirmwareError(`/yaffs2/${a.file} isn't the test's file`);
    }
    if (text(await readFile(steps, b.file, readFrame(b.file), listed.get(b.file) ?? null)) !== TEST_CONTENT.b) {
      throw new FirmwareError(`/yaffs2/${b.file} isn't the test's file`);
    }
    const all = [a.file, b.file, a.inbox, b.inbox].filter((n) => listed.has(n));
    dev.allowWritesForThisRun({ renames: [[a.file, b.file]], deletes: all }, before);
    await write(steps, renameFrame(a.file, b.file), TYPE_RENAME, `0x37 rename /yaffs2/${a.file} over ${b.file}`);
    const mid = sizes((await readListing(steps)).listing);
    const target = mid.has(b.file)
      ? text(await readFile(steps, b.file, readFrame(b.file), mid.get(b.file) ?? null))
      : "";
    if (!mid.has(a.file) && target === TEST_CONTENT.a) t.renameReplaces = true;
    else if (mid.has(a.file) && target === TEST_CONTENT.b) t.renameReplaces = false;
    log(`  rename replaces the target: ${t.renameReplaces ?? "unclear"}`);
    for (const n of all) {
      if (n === a.file && !mid.has(a.file)) continue;
      await write(steps, deleteFrame(n), TYPE_DELETE, `0x29 delete /yaffs2/${n}`);
    }
    const end = sizes((await readListing(steps)).listing);
    t.deleted = [a.file, b.file, a.inbox, b.inbox].every((n) => !end.has(n));
    log(`  every test file deleted: ${t.deleted}`);
    t.statsAfter = await readStats(steps);
    t.pageWritesAfter = pageWrites(t.statsAfter);
    log(`n_page_writes ${t.pageWritesBefore} before, ${t.pageWritesAfter} after`);
  } catch (e) {
    t.error = e instanceof Error ? e.message : String(e);
    log(`STOPPED: ${t.error}`);
  }
  return t;
}
