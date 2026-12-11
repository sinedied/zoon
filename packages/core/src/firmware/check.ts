/**
 * The engine check over the update-mode console, read-only: the bootloader's versions and serial number, the
 * statistics, the listing, the OS checked against the known versions, then both registries, the slot maps and every
 * engine file, judged by judgeEngines. The statistics again at the end: a check writes nothing.
 */

import { type Clock, ConsoleDevice, type SerialLink, systemClock, CONSOLE_TIMEOUTS as T } from "./device.ts";
import { checkReads, type EngineReport, judgeEngines, serialOf } from "./engines.ts";
import { FirmwareError } from "./errors.ts";
import { KNOWN_OS, type KnownOs } from "./known.ts";
import type { Listing } from "./listing.ts";
import { judgeOs, type OsVerdict } from "./os.ts";
import { INFO, type InfoName, READ, READ_NAMES, readFrame } from "./protocol.ts";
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

export interface CheckProgress {
  /** 0 to 1. */
  value: number;
  /** The file being read. */
  file?: string;
}

export interface EngineCheck {
  info: Partial<Record<InfoName, Uint8Array | null>>;
  /** From the 0x07 reply. */
  serial: string | null;
  os: OsVerdict | null;
  statsBefore: string | null;
  statsAfter: string | null;
  pageWritesBefore: number | null;
  pageWritesAfter: number | null;
  listingBytes: Uint8Array | null;
  listing: Listing | null;
  /** Every file read, by name below /yaffs2/. */
  files: Map<string, Uint8Array>;
  /** Null when the check stopped before it. */
  report: EngineReport | null;
  log: string[];
  error: string | null;
}

export interface EngineCheckOptions {
  link: SerialLink;
  clock?: Clock;
  knownOs?: readonly KnownOs[];
  /** zoon's engine names (the catalog): never unofficial. */
  zoonEngines?: ReadonlySet<string>;
  onProgress?: (p: CheckProgress) => void;
  wait?: (ms: number) => Promise<void>;
}

export async function engineCheck(o: EngineCheckOptions): Promise<EngineCheck> {
  const c: EngineCheck = {
    info: {},
    serial: null,
    os: null,
    statsBefore: null,
    statsAfter: null,
    pageWritesBefore: null,
    pageWritesAfter: null,
    listingBytes: null,
    listing: null,
    files: new Map(),
    report: null,
    log: [],
    error: null,
  };
  const log = (line: string) => c.log.push(line);
  const dev = new ConsoleDevice({ link: o.link, clock: o.clock ?? systemClock, log });
  const steps: Steps = { dev, log, wait: o.wait ?? defaultWait };
  const progress = (value: number, file?: string) => o.onProgress?.({ value, file });
  try {
    progress(0);
    await startConsole(steps);
    for (const i of INFO) {
      log(`0x${i.type.toString(16).padStart(2, "0")} ${i.name}`);
      const reply = await dev.request(i.frame, i.type, { firstMs: T.infoFirstMs, idleMs: T.idleMs });
      if (reply) replyLogs(steps, reply);
      c.info[i.name] = reply?.payload ?? null;
    }
    c.serial = serialOf(c.info.serial);
    log(`  serial ${c.serial ?? "unknown"}`);
    c.statsBefore = await readStats(steps);
    c.pageWritesBefore = pageWrites(c.statsBefore);
    progress(0.02);
    const got = await readListing(steps);
    c.listingBytes = got.bytes;
    c.listing = got.listing;
    const listed = new Map(c.listing.files.map((f) => [f.name, f.size]));
    const names = [...READ_NAMES.filter((n) => listed.has(n)), ...checkReads(c.listing)];
    dev.allowReadsForThisRun(names, c.listing);
    const total = names.reduce((n, name) => n + (listed.get(name) ?? 0), 0);
    let done = 0;
    for (const name of names) {
      const size = listed.get(name) ?? null;
      const at = (bytes: number) => progress(0.05 + (0.9 * (done + bytes)) / Math.max(total, 1), name);
      at(0);
      const frame = (READ as Record<string, Uint8Array>)[name] ?? readFrame(name);
      c.files.set(name, await readFile(steps, name, frame, size, at));
      done += size ?? 0;
      if (name === "os.ldr" || (name === "os.crc32" && !listed.has("os.ldr"))) {
        c.os = await judgeOs(c.files.get("os.crc32") ?? null, c.files.get("os.ldr") ?? null, o.knownOs ?? KNOWN_OS);
        for (const line of c.os.lines) log(`  ${line}`);
        if (c.os.problem) throw new FirmwareError(c.os.problem);
      }
    }
    c.statsAfter = await readStats(steps);
    c.pageWritesAfter = pageWrites(c.statsAfter);
    log(`n_page_writes ${c.pageWritesBefore} before, ${c.pageWritesAfter} after`);
    c.report = await judgeEngines({ listing: c.listing, files: c.files, zoonEngines: o.zoonEngines });
    if (!c.os?.version) {
      c.report.refusals.unshift("The OS isn't a version zoon knows (os.ldr checked by its hash): nothing is changed.");
    }
    if (c.pageWritesBefore === null || c.pageWritesBefore !== c.pageWritesAfter) {
      c.report.warnings.push("The page-write counter moved during a read-only check.");
    }
    progress(1);
  } catch (e) {
    c.error = e instanceof Error ? e.message : String(e);
    log(`STOPPED: ${c.error}`);
  }
  return c;
}
