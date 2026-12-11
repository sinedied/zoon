/**
 * The console steps every update-mode run shares: the two pings, the statistics, the listing and a file read that is
 * tried again when cut short. Only frames of the session's ConsoleDevice whitelist.
 */

import { crc32 } from "../crc32.ts";
import { type ConsoleDevice, type Reply, CONSOLE_TIMEOUTS as T } from "./device.ts";
import { FirmwareError } from "./errors.ts";
import { type Listing, parseListing } from "./listing.ts";
import { LIST, STATS, TYPE_LIST, TYPE_READ_FILE, TYPE_STATS } from "./protocol.ts";

/** How many times a file cut short is read before giving up. */
export const READ_TRIES = 5;
/** The pause before each new try: a lost byte is rare, a short wait lets the line settle, the last try waits longer. */
export const RETRY_WAIT_MS = [1000, 2000, 3000, 10000];

const UTF8 = new TextDecoder();

/** The page-write counter of a 0x27 statistics text: unchanged before and after, nothing was written. */
export function pageWrites(stats: string): number | null {
  const m = /n_page_writes\.*\s*(-?\d+)/.exec(stats);
  return m ? Number(m[1]) : null;
}

export interface Steps {
  dev: ConsoleDevice;
  log: (line: string) => void;
  /** The pause before a file is read again (tests skip it). */
  wait: (ms: number) => Promise<void>;
}

export function replyLogs(s: Steps, reply: Reply): void {
  for (const line of reply.logs) s.log(`  << LOG ${line}`);
}

/** A warm-up ping (the first frame after the port opens may be lost), then one that must be answered. */
export async function startConsole(s: Steps): Promise<void> {
  s.log("PING (warm-up: the first frame after the port opens may be lost)");
  await s.dev.ping(T.warmUpPingMs);
  await s.dev.drain();
  s.log("PING (liveness)");
  if (!(await s.dev.ping(T.pingMs))) throw new FirmwareError("no reply to a ping");
}

export async function readStats(s: Steps): Promise<string> {
  s.log("0x27 yaffs2 statistics");
  const reply = await s.dev.request(STATS, TYPE_STATS, { firstMs: T.statsFirstMs, idleMs: T.idleMs });
  if (reply) replyLogs(s, reply);
  if (!reply?.payload) throw new FirmwareError("no reply to the statistics");
  return UTF8.decode(reply.payload);
}

export async function readListing(s: Steps): Promise<{ bytes: Uint8Array; listing: Listing }> {
  s.log("0x21 file listing with sizes");
  const reply = await s.dev.request(LIST, TYPE_LIST, { firstMs: T.listFirstMs, idleMs: T.idleMs });
  if (reply) replyLogs(s, reply);
  if (!reply?.payload) throw new FirmwareError("no reply to the listing");
  return { bytes: reply.payload, listing: parseListing(UTF8.decode(reply.payload)) };
}

/**
 * Reads one file with `frame`. A reply cut short or of the wrong size (bytes lost on the way: the bootloader sends
 * the whole file again) is read again after a pause, up to READ_TRIES times. No reply to the first try is a missing
 * file.
 */
export async function readFile(
  s: Steps,
  name: string,
  frame: Uint8Array,
  size: number | null,
  onBytes?: (got: number) => void,
): Promise<Uint8Array> {
  let first: string | null = null;
  for (let tries = 1; ; tries++) {
    s.log(`0x19 read /yaffs2/${name}${tries > 1 ? ` (try ${tries} of ${READ_TRIES})` : ""}`);
    const reply = await s.dev.request(frame, TYPE_READ_FILE, {
      firstMs: T.readFirstMs,
      idleMs: T.idleMs,
      progress: (got) => onBytes?.(got),
    });
    if (reply) replyLogs(s, reply);
    let problem: string;
    if (reply?.payload) {
      const data = reply.payload;
      s.log(`  size ${data.length}  crc32 ${crc32(data).toString(16).padStart(8, "0")}`);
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
    s.log(`  ${problem}: reading it again in ${ms / 1000} s`);
    await s.wait(ms);
    await s.dev.drain();
  }
}

export const defaultWait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
