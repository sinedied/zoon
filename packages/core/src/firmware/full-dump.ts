/**
 * A full dump over the update-mode console, as the recovery page makes it: the bootloader's version texts and serial
 * number, the yaffs2 statistics, the listing, every listed file whose name passes the checks (each size checked
 * against the listing, the OS files first and checked against the known versions), os.crc32 and os.ldr read again and
 * compared, then the statistics again. Only the read-only frames of ConsoleDevice's whitelist. A file cut short is
 * read again, up to READ_TRIES times, then it stops and returns what it read: a later call with `resume` goes on from
 * there.
 */

import { bytesEqual } from "../bytes.ts";
import { crc32 } from "../crc32.ts";
import {
  type Clock,
  ConsoleDevice,
  type Reply,
  type SerialLink,
  systemClock,
  CONSOLE_TIMEOUTS as T,
} from "./device.ts";
import { FirmwareError } from "./errors.ts";
import { KNOWN_OS, type KnownOs } from "./known.ts";
import { type ListedFile, type Listing, parseListing, planReads, type ReadPlan } from "./listing.ts";
import { judgeOs, type OsVerdict } from "./os.ts";
import {
  INFO,
  type InfoName,
  LIST,
  READ,
  READ_NAMES,
  type ReadName,
  readFrame,
  STATS,
  TYPE_LIST,
  TYPE_READ_FILE,
  TYPE_STATS,
} from "./protocol.ts";

export type DumpStage = "versions" | "stats-before" | "listing" | "files" | "reread" | "stats-after";

/** Each stage's share of the one progress value, planned in advance so it only moves forward. */
const WEIGHT: Readonly<Record<DumpStage, number>> = {
  versions: 0.01,
  "stats-before": 0.01,
  listing: 0.01,
  files: 0.94,
  reread: 0.02,
  "stats-after": 0.01,
};
const STAGES = Object.keys(WEIGHT) as DumpStage[];

function stageStart(stage: DumpStage): number {
  let at = 0;
  for (const s of STAGES) {
    if (s === stage) return at;
    at += WEIGHT[s];
  }
  return at;
}

export interface DumpProgress {
  stage: DumpStage;
  /** The whole run, 0 to 1. */
  value: number;
  /** While files are read: the one being read, and how far. */
  file?: string;
  filesDone?: number;
  filesTotal?: number;
  bytesDone?: number;
  bytesTotal?: number;
}

export interface FullDump {
  /** The bootloader's version texts and serial number (0x02, 0x35, 0x07): null when it didn't answer. */
  info: Partial<Record<InfoName, Uint8Array | null>>;
  statsBefore: string | null;
  pageWritesBefore: number | null;
  listingBytes: Uint8Array | null;
  listing: Listing | null;
  skipped: ReadPlan["skipped"];
  /** Every file read, by its name below /yaffs2/, in reading order. */
  files: Map<string, Uint8Array>;
  /** Their total size as listed (what a complete read holds). */
  filesBytes: number;
  filesTotal: number;
  os: OsVerdict | null;
  /** os.crc32 and os.ldr read a second time. */
  reread: Map<ReadName, Uint8Array>;
  /** The second read equals the first; null when not made. */
  rereadIdentical: boolean | null;
  statsAfter: string | null;
  pageWritesAfter: number | null;
  /** How many times the dump went on after stopping (fullDump's `resume`). */
  resumed: number;
  /** What was sent and what came back, line by line. */
  log: string[];
  /** Where it stopped and why; null when every stage ran. */
  error: { stage: DumpStage; message: string } | null;
}

export interface FullDumpOptions {
  link: SerialLink;
  clock?: Clock;
  knownOs?: readonly KnownOs[];
  /** Each step forward, with the dump as read so far. */
  onProgress?: (p: DumpProgress, dump: Readonly<FullDump>) => void;
  /**
   * A dump that stopped, to go on with: its listing and the files it read are kept, the statistics are read again
   * (the counters start at each power-on, so "nothing written" is checked over the session that ends the dump).
   */
  resume?: Readonly<FullDump>;
  /** The pause before a file is read again (tests skip it). */
  wait?: (ms: number) => Promise<void>;
}

/** How many times a file cut short is read before the dump stops. */
export const READ_TRIES = 5;
/** The pause before each new try: a lost byte is rare, a short wait lets the line settle, the last try waits longer. */
const RETRY_WAIT_MS = [1000, 2000, 3000, 10000];

/** The page-write counter of a 0x27 statistics text: unchanged before and after, nothing was written. */
export function pageWrites(stats: string): number | null {
  const m = /n_page_writes\.*\s*(-?\d+)/.exec(stats);
  return m ? Number(m[1]) : null;
}

const UTF8 = new TextDecoder();

function isReadName(name: string): name is ReadName {
  return (READ_NAMES as readonly string[]).includes(name);
}

function bytesRead(d: Readonly<FullDump>): number {
  let n = 0;
  for (const data of d.files.values()) n += data.length;
  return n;
}

/** Where a dump that stopped had got to, on the one progress scale. */
function progressOf(d: Readonly<FullDump>): number {
  if (!d.listing) return stageStart(d.statsBefore === null ? "versions" : "listing");
  if (d.filesBytes === 0) return stageStart("reread");
  return stageStart("files") + (WEIGHT.files * Math.min(bytesRead(d), d.filesBytes)) / d.filesBytes;
}

function emptyDump(): FullDump {
  return {
    info: {},
    statsBefore: null,
    pageWritesBefore: null,
    listingBytes: null,
    listing: null,
    skipped: [],
    files: new Map(),
    filesBytes: 0,
    filesTotal: 0,
    os: null,
    reread: new Map(),
    rereadIdentical: null,
    statsAfter: null,
    pageWritesAfter: null,
    resumed: 0,
    log: [],
    error: null,
  };
}

export async function fullDump(o: FullDumpOptions): Promise<FullDump> {
  const r = o.resume;
  const d: FullDump = r
    ? {
        ...r,
        files: new Map(r.files),
        reread: r.rereadIdentical === null ? new Map() : new Map(r.reread),
        statsAfter: null,
        pageWritesAfter: null,
        info: { ...r.info },
        resumed: r.resumed + 1,
        log: [...r.log],
        error: null,
      }
    : emptyDump();
  // OS files that contradicted each other are read again
  if (d.os?.problem) {
    for (const name of READ_NAMES) d.files.delete(name);
    d.os = null;
  }
  const log = (line: string) => d.log.push(line);
  const wait = o.wait ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const dev = new ConsoleDevice({ link: o.link, clock: o.clock ?? systemClock, log });
  // a file read again starts over, and a dump that goes on starts where it stopped: the value only moves forward
  let high = r ? progressOf(d) : 0;
  const report = (p: DumpProgress) => {
    high = Math.max(high, p.value);
    o.onProgress?.({ ...p, value: high }, d);
  };
  let stage: DumpStage = "stats-before";
  const enter = (s: DumpStage) => {
    stage = s;
    report({ stage: s, value: stageStart(s) });
  };
  const replyLogs = (reply: Reply) => {
    for (const line of reply.logs) log(`  << LOG ${line}`);
  };

  const stats = async (): Promise<string> => {
    log("0x27 yaffs2 statistics");
    const reply = await dev.request(STATS, TYPE_STATS, { firstMs: T.statsFirstMs, idleMs: T.idleMs });
    if (reply) replyLogs(reply);
    if (!reply?.payload) throw new FirmwareError("no reply to the statistics");
    return UTF8.decode(reply.payload);
  };

  /**
   * Reads one file. A reply cut short or of the wrong size (bytes lost on the way: the bootloader sends the whole
   * file again) is read again after a pause, up to READ_TRIES times. No reply to the first try is a missing file.
   */
  const read = async (name: string, frame: Uint8Array, size: number | null, onBytes?: (got: number) => void) => {
    let first: string | null = null;
    for (let tries = 1; ; tries++) {
      log(`0x19 read /yaffs2/${name}${tries > 1 ? ` (try ${tries} of ${READ_TRIES})` : ""}`);
      const reply = await dev.request(frame, TYPE_READ_FILE, {
        firstMs: T.readFirstMs,
        idleMs: T.idleMs,
        progress: (got) => onBytes?.(got),
      });
      if (reply) replyLogs(reply);
      let problem: string;
      if (reply?.payload) {
        const data = reply.payload;
        log(`  size ${data.length}  crc32 ${crc32(data).toString(16).padStart(8, "0")}`);
        if (size === null || data.length === size) return data;
        problem = `${name}: ${data.length} bytes, the listing says ${size}`;
      } else if (reply && (reply.got > 0 || reply.announced > 0)) {
        problem = `${name}: ${reply.got} of ${reply.announced} bytes, then silence`;
      } else if (first) {
        problem = `${name}: no reply`;
      } else {
        throw new FirmwareError(`${name}: no reply in ${T.readFirstMs / 1000} s`);
      }
      first ??= problem;
      if (tries >= READ_TRIES) throw new FirmwareError(`${first} (${READ_TRIES} tries)`);
      const ms = RETRY_WAIT_MS[tries - 1];
      log(`  ${problem}: reading it again in ${ms / 1000} s`);
      await wait(ms);
      await dev.drain();
    }
  };

  try {
    if (r) log(`GOING ON after: ${r.error?.message ?? "a stop"}`);
    const asked = INFO.every((i) => i.name in d.info);
    enter(asked ? "stats-before" : "versions");
    log("PING (warm-up: the first frame after the port opens may be lost)");
    await dev.ping(T.warmUpPingMs);
    await dev.drain();
    log("PING (liveness)");
    if (!(await dev.ping(T.pingMs))) throw new FirmwareError("no reply to a ping");
    if (!asked) {
      // information only: no reply is noted, never a reason to stop
      for (const i of INFO) {
        log(`0x${i.type.toString(16).padStart(2, "0")} ${i.name}`);
        const reply = await dev.request(i.frame, i.type, { firstMs: T.infoFirstMs, idleMs: T.idleMs });
        if (reply) replyLogs(reply);
        d.info[i.name] = reply?.payload ?? null;
        log(reply?.payload ? `  ${reply.payload.length} bytes` : "  no reply");
      }
      enter("stats-before");
    }
    const before = await stats();
    if (r && d.pageWritesBefore !== null) log(`  n_page_writes ${d.pageWritesBefore} in the session before`);
    d.statsBefore = before;
    d.pageWritesBefore = pageWrites(before);

    if (!d.listing) {
      enter("listing");
      log("0x21 file listing with sizes");
      const reply = await dev.request(LIST, TYPE_LIST, { firstMs: T.listFirstMs, idleMs: T.idleMs });
      if (reply) replyLogs(reply);
      if (!reply?.payload) throw new FirmwareError("no reply to the listing");
      d.listingBytes = reply.payload;
      d.listing = parseListing(UTF8.decode(reply.payload));
      const listed = planReads(d.listing);
      d.skipped = listed.skipped;
      d.filesTotal = listed.reads.length;
      d.filesBytes = listed.reads.reduce((n, f) => n + f.size, 0);
    } else log(`listing: the one read before (${d.files.size} of ${d.filesTotal} files read)`);
    const plan = planReads(d.listing);
    dev.allowReadsForThisRun(
      plan.reads.map((f) => f.name),
      d.listing,
    );

    enter("files");
    const base = stageStart("files");
    let done = bytesRead(d);
    const readListed = async (f: ListedFile) => {
      const at = (got: number) =>
        report({
          stage: "files",
          value: base + (d.filesBytes > 0 ? (WEIGHT.files * Math.min(d.filesBytes, done + got)) / d.filesBytes : 0),
          file: f.name,
          filesDone: d.files.size,
          filesTotal: d.filesTotal,
          bytesDone: done + got,
          bytesTotal: d.filesBytes,
        });
      at(0);
      const data = await read(f.name, readFrame(f.name), f.size, at);
      d.files.set(f.name, data);
      done += f.size;
      at(0);
    };
    const osReads = plan.reads.filter((f) => isReadName(f.name));
    for (const f of osReads) if (!d.files.has(f.name)) await readListed(f);
    if (osReads.length > 0 && !d.os) {
      d.os = await judgeOs(d.files.get("os.crc32") ?? null, d.files.get("os.ldr") ?? null, o.knownOs ?? KNOWN_OS);
      for (const line of d.os.lines) log(`  ${line}`);
      if (d.os.problem) throw new FirmwareError(d.os.problem);
    }
    for (const f of plan.reads) if (!isReadName(f.name) && !d.files.has(f.name)) await readListed(f);

    if (d.rereadIdentical === null) {
      enter("reread");
      const again = READ_NAMES.filter((name) => d.files.has(name));
      for (const name of again) d.reread.set(name, await read(name, READ[name], d.files.get(name)?.length ?? null));
      if (again.length > 0) {
        d.rereadIdentical = again.every((name) => bytesEqual(d.reread.get(name)!, d.files.get(name)!));
        log(d.rereadIdentical ? "  identical to the first read" : "  DIFFERENT from the first read");
      }
    }

    enter("stats-after");
    d.statsAfter = await stats();
    d.pageWritesAfter = pageWrites(d.statsAfter);
    log(`n_page_writes ${d.pageWritesBefore} before, ${d.pageWritesAfter} after`);
    report({ stage: "stats-after", value: 1 });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    d.error = { stage, message };
    log(`STOPPED in ${stage}: ${message}`);
  }
  return d;
}
