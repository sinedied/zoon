/**
 * `opz firmware read | list | stats | ping | frames`: the update-mode console subcommands. Independent implementation,
 * initially informed by op-free's `tools/opz_os_read.py`, plus an experimental read of every listed file. Every frame
 * goes through ConsoleDevice.send() and its whitelist; nothing typed on the command line becomes a frame except the
 * choice among those frames.
 */

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { FirmwareContext } from "./context.ts";
import { ConsoleDevice, type SerialLink } from "./device.ts";
import { FirmwareError } from "./errors.ts";
import { crc32, crc32Hex, digest, type FileDigest, sha256Hex } from "./hash.ts";
import type { KnownOs } from "./known.ts";
import { type ListedFile, parseListing, planReads } from "./listing.ts";
import { checkOutputDir, display, safeJoin, utcStamp, writeInside } from "./output.ts";
import {
  FRAMES,
  frameKey,
  LIST,
  MAX_NAME,
  PING,
  READ,
  READ_NAMES,
  type ReadName,
  readFrame,
  STATS,
  TYPE_LIST,
  TYPE_READ_FILE,
  TYPE_STATS,
} from "./protocol.ts";

/** Timeouts established by the initial firmware research. */
export const TIMEOUTS = Object.freeze({
  warmUpPingMs: 1000,
  pingMs: 2000,
  idleMs: 3000,
  statsFirstMs: 5000,
  listFirstMs: 15000,
  readFirstMs: 5000,
});

export interface ConsoleArgs {
  port?: string;
  dryRun: boolean;
  out?: string;
}

export interface ReadArgs extends ConsoleArgs {
  name?: ReadName;
  all: boolean;
}

interface DeviceFile extends FileDigest {
  devicePath: string;
}

const SOURCE_KIND = "OP-Z update-mode console";
const KEEP = "keep it on this computer: it is teenage engineering's code; never commit or share it";

function isReadName(name: string): name is ReadName {
  return (READ_NAMES as readonly string[]).includes(name);
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function describe(data: Uint8Array): string {
  const crc = crc32(data);
  return `size ${data.length}  crc32 ${crc} (0x${crc32Hex(crc).toUpperCase()})  sha256 ${sha256Hex(data)}`;
}

async function withDevice(
  a: ConsoleArgs,
  ctx: FirmwareContext,
  fn: (dev: ConsoleDevice, port: string | null) => Promise<number>,
): Promise<number> {
  let link: SerialLink | null = null;
  let port: string | null = null;
  if (a.dryRun) {
    ctx.io.out("dry run: no port is opened; these are the exact bytes that would be sent");
  } else {
    port = a.port ?? (await ctx.findPort());
    await ctx.checkPort(port);
    ctx.io.out(`port ${port}`);
    link = await ctx.openLink(port);
  }
  const dev = new ConsoleDevice({ link, clock: ctx.clock, log: ctx.io.out });
  try {
    return await fn(dev, port);
  } finally {
    await dev.close();
  }
}

/** The port-open reset eats the first frame written: ping twice and require the second pong. */
async function start(dev: ConsoleDevice, ctx: FirmwareContext): Promise<void> {
  ctx.io.out("PING (warm-up: the first frame after the port opens may be lost)");
  await dev.ping(TIMEOUTS.warmUpPingMs);
  await dev.drain();
  ctx.io.out("PING (liveness)");
  if (dev.dryRun) {
    await dev.send(PING);
    return;
  }
  if (!(await dev.ping(TIMEOUTS.pingMs))) {
    throw new FirmwareError(
      "no PONG: not sending anything else. Is the OP-Z in update mode (hold SCREEN at power-on)?",
    );
  }
  ctx.io.out("  pong");
}

function showLogs(ctx: FirmwareContext, logs: string[]): void {
  for (const line of logs) ctx.io.out(`  << LOG ${JSON.stringify(line).slice(1, -1)}`);
}

/** Reads /yaffs2/<name> with `frame`; null in a dry run. Throws on silence (missing file) or a short read. */
async function readOne(
  dev: ConsoleDevice,
  ctx: FirmwareContext,
  name: string,
  frame: Uint8Array,
): Promise<Uint8Array | null> {
  ctx.io.out(`0x19 read /yaffs2/${name}`);
  const reply = await dev.request(frame, TYPE_READ_FILE, {
    firstMs: TIMEOUTS.readFirstMs,
    idleMs: TIMEOUTS.idleMs,
    progress: (got, total) => ctx.io.progress(`  ${got} / ${total} bytes`),
  });
  ctx.io.endProgress();
  if (!reply) return null;
  showLogs(ctx, reply.logs);
  if (reply.payload === null) {
    if (reply.got > 0 || reply.announced > 0) {
      throw new FirmwareError(
        `/yaffs2/${name}: short read, ${reply.got} of ${reply.announced} bytes, then silence; nothing saved. ` +
          "Read once more before judging",
      );
    }
    throw new FirmwareError(
      `/yaffs2/${name}: no reply in ${TIMEOUTS.readFirstMs / 1000} s: the file is missing ` +
        "(the bootloader answers nothing then)",
    );
  }
  ctx.io.out(`  ${describe(reply.payload)}`);
  return reply.payload;
}

export interface OsVerdict {
  /** The known version, or null (unknown, or not determined). */
  version: string | null;
  /** Why the files cannot be trusted (a damaged read, or files that contradict each other); null when fine. */
  problem: string | null;
  lines: string[];
}

/**
 * Checks os.crc32 and os.ldr against each other and the known versions. Both read: a known version must match on
 * both; an unknown one must at least agree with itself (os.ldr's CRC-32 equals os.crc32). One read: known or not.
 */
export function judgeOs(crcFile: Uint8Array | null, ldr: Uint8Array | null, known: readonly KnownOs[]): OsVerdict {
  const lines: string[] = [];
  let crcValue: number | null = null;
  let byCrc: KnownOs | undefined;
  if (crcFile) {
    const text = Buffer.from(crcFile).toString("latin1").trim();
    if (!/^\d{1,10}$/.test(text) || Number(text) > 0xffffffff) {
      return { version: null, problem: "os.crc32 does not hold a decimal CRC-32", lines };
    }
    crcValue = Number(text);
    byCrc = known.find((k) => k.crc32 === crcValue);
    lines.push(`os.crc32 says ${text}: ${byCrc ? `${byCrc.version} -> MATCH` : "no known version"}`);
  }
  let bySha: KnownOs | undefined;
  let ldrCrc = 0;
  if (ldr) {
    const sha = sha256Hex(ldr);
    ldrCrc = crc32(ldr);
    bySha = known.find((k) => k.sha256 === sha && k.size === ldr.length && k.crc32 === ldrCrc);
    lines.push(`os.ldr: ${bySha ? `${bySha.version} (size, CRC-32 and SHA-256) -> MATCH` : "no known version"}`);
  }
  if (crcFile && ldr) {
    if (bySha && byCrc === bySha) return { version: bySha.version, problem: null, lines };
    if (bySha) return { version: null, problem: `os.ldr is ${bySha.version}'s but os.crc32 says ${crcValue}`, lines };
    if (byCrc) {
      return {
        version: null,
        problem:
          `os.crc32 says ${byCrc.version} but os.ldr is DIFFERENT (size ${ldr.length}, CRC-32 ${ldrCrc}; ` +
          `${byCrc.version}: ${byCrc.size}, ${byCrc.crc32})`,
        lines,
      };
    }
    if (ldrCrc !== crcValue) {
      return {
        version: null,
        problem: `os.ldr's CRC-32 is ${ldrCrc} but os.crc32 says ${crcValue}: a damaged read, or damaged files`,
        lines,
      };
    }
    lines.push("os.ldr's CRC-32 matches os.crc32");
    return { version: null, problem: null, lines };
  }
  if (ldr && !bySha) lines.push("os.ldr is not cross-checked with os.crc32 (`opz firmware read` reads both)");
  return { version: (ldr ? bySha?.version : byCrc?.version) ?? null, problem: null, lines };
}

function reportVersion(ctx: FirmwareContext, version: string | null): void {
  if (version) {
    ctx.io.out(`OP-Z OS ${version}: matches the known values`);
    return;
  }
  ctx.io.err("!!! NOT a known OS version: saved under unknown/, but no known hash vouches for these files.");
}

function deviceDir(ctx: FirmwareContext, a: ConsoleArgs, version: string | null, stamp: string): string {
  return checkOutputDir(a.out ?? join(ctx.dumpRoot, version ?? "unknown", "device", stamp), ctx);
}

export async function cmdRead(a: ReadArgs, ctx: FirmwareContext): Promise<number> {
  const stamp = utcStamp(ctx.now());
  if (!a.dryRun) deviceDir(ctx, a, null, stamp);
  return withDevice(a, ctx, async (dev, port) => {
    if (a.all) return readAll(dev, port, a, ctx, stamp);
    await start(dev, ctx);
    const names: ReadName[] = a.name ? [a.name] : ["os.crc32", "os.ldr"];
    const got = new Map<ReadName, Uint8Array>();
    for (const name of names) {
      const data = await readOne(dev, ctx, name, READ[name]);
      if (data) got.set(name, data);
    }
    if (dev.dryRun) return 0;
    const verdict = judgeOs(got.get("os.crc32") ?? null, got.get("os.ldr") ?? null, ctx.knownOs);
    for (const line of verdict.lines) ctx.io.out(`  ${line}`);
    if (verdict.problem) throw new FirmwareError(`${verdict.problem}; nothing saved. Read once more before judging`);

    const dir = deviceDir(ctx, a, verdict.version, stamp);
    await mkdir(dir, { recursive: true });
    const files: DeviceFile[] = [];
    for (const [name, data] of got) {
      await writeInside(dir, join(dir, name), data, false);
      files.push({ ...digest(name, data), devicePath: `/yaffs2/${name}` });
    }
    const dump = {
      tool: "opz firmware read",
      createdAt: ctx.now().toISOString(),
      source: { kind: SOURCE_KIND, port },
      version: verdict.version ?? "unknown",
      known: verdict.version !== null,
      experimental: false,
      files,
    };
    await writeInside(dir, join(dir, "dump.json"), json(dump), false);
    reportVersion(ctx, verdict.version);
    ctx.io.out(`saved ${display(dir, ctx.repoRoot)}: ${KEEP}`);
    return 0;
  });
}

/** --experimental-all: list, then read every listed file whose name passes checkReadName; stop at the first error. */
async function readAll(
  dev: ConsoleDevice,
  port: string | null,
  a: ReadArgs,
  ctx: FirmwareContext,
  stamp: string,
): Promise<number> {
  const { out, err } = ctx.io;
  err(
    "!!! EXPERIMENTAL: --experimental-all reads every file in the OP-Z's own listing whose name passes strict checks",
  );
  await start(dev, ctx);
  out("0x21 file listing with sizes");
  const reply = await dev.request(LIST, TYPE_LIST, { firstMs: TIMEOUTS.listFirstMs, idleMs: TIMEOUTS.idleMs });
  if (!reply) {
    out(
      "then one 0x19 read per listed file whose name passes the checks (os.crc32 and os.ldr first). Those frames " +
        "are built from the device's own listing, so a dry run cannot show them",
    );
    return 0;
  }
  showLogs(ctx, reply.logs);
  if (reply.payload === null) throw new FirmwareError("no listing reply: nothing read, nothing saved");
  const listingBytes = reply.payload;
  const listing = parseListing(Buffer.from(listingBytes).toString("utf8"));
  const plan = planReads(listing);
  out(`  ${listing.files.length} files, ${listing.folders.length} folders in the listing`);
  if (listing.cut) out("  the listing was cut at 32 KB: files after the cut are not read");
  if (listing.unparsed.length) out(`  ${listing.unparsed.length} lines not understood (kept in listing.txt)`);
  out(`  ${plan.reads.length} files to read, ${plan.skipped.length} skipped`);
  for (const s of plan.skipped) out(`  skip ${JSON.stringify(`/yaffs2/${s.name}`)}: ${s.reason}`);
  dev.allowReadsForThisRun(
    plan.reads.map((f) => f.name),
    listing,
  );

  let verdict: OsVerdict = { version: null, problem: null, lines: [] };
  let dir: string | null = null;
  const files: DeviceFile[] = [];
  const openDir = async (): Promise<string> => {
    if (dir) return dir;
    const d = deviceDir(ctx, a, verdict.version, stamp);
    await mkdir(d, { recursive: true });
    await writeInside(d, join(d, "listing.txt"), listingBytes, false);
    dir = d;
    return d;
  };
  const save = async (name: string, data: Uint8Array) => {
    const d = await openDir();
    await writeInside(d, safeJoin(join(d, "files"), name), data, false);
    files.push({ ...digest(`files/${name}`, data), devicePath: `/yaffs2/${name}` });
  };
  const readListed = async (f: ListedFile): Promise<Uint8Array> => {
    const data = await readOne(dev, ctx, f.name, readFrame(f.name));
    if (!data) throw new FirmwareError("no data in a run that opened a port");
    if (data.length !== f.size) {
      throw new FirmwareError(`/yaffs2/${f.name}: ${data.length} bytes, the listing says ${f.size}; not saved`);
    }
    return data;
  };

  let error: string | null = null;
  try {
    const osFiles = new Map<string, Uint8Array>();
    for (const f of plan.reads.filter((r) => isReadName(r.name))) osFiles.set(f.name, await readListed(f));
    if (osFiles.size > 0) {
      verdict = judgeOs(osFiles.get("os.crc32") ?? null, osFiles.get("os.ldr") ?? null, ctx.knownOs);
      for (const line of verdict.lines) out(`  ${line}`);
      if (verdict.problem) throw new FirmwareError(`${verdict.problem}; the OS files are not saved`);
    }
    await openDir();
    for (const [name, data] of osFiles) await save(name, data);
    for (const f of plan.reads) {
      if (!isReadName(f.name)) await save(f.name, await readListed(f));
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }

  const d = await openDir();
  const dump = {
    tool: "opz firmware read --experimental-all",
    createdAt: ctx.now().toISOString(),
    experimental: true,
    source: { kind: SOURCE_KIND, port },
    version: verdict.version ?? "unknown",
    known: verdict.version !== null,
    complete: error === null,
    ...(error === null ? {} : { error }),
    listing: {
      path: "listing.txt",
      cut: listing.cut,
      files: listing.files.length,
      folders: listing.folders.length,
      unparsed: listing.unparsed.length,
    },
    maxName: MAX_NAME,
    skipped: plan.skipped,
    files,
  };
  await writeInside(d, join(d, "dump.json"), json(dump), false);
  if (error !== null) {
    err(`opz firmware read: ${error}`);
    err(`EXPERIMENTAL run stopped at the first error; kept listing.txt, dump.json and ${files.length} complete files`);
    err(`in ${display(d, ctx.repoRoot)}`);
    return 1;
  }
  reportVersion(ctx, verdict.version);
  out(`EXPERIMENTAL: read ${files.length} files, skipped ${plan.skipped.length}`);
  out(`saved ${display(d, ctx.repoRoot)}: ${KEEP}`);
  return 0;
}

function consoleDir(ctx: FirmwareContext, a: ConsoleArgs, stamp: string): string {
  return checkOutputDir(a.out ?? join(ctx.dumpRoot, "console", stamp), ctx);
}

export async function cmdList(a: ConsoleArgs, ctx: FirmwareContext): Promise<number> {
  const stamp = utcStamp(ctx.now());
  if (!a.dryRun) consoleDir(ctx, a, stamp);
  return withDevice(a, ctx, async (dev) => {
    await start(dev, ctx);
    ctx.io.out("0x21 file listing with sizes");
    const reply = await dev.request(LIST, TYPE_LIST, { firstMs: TIMEOUTS.listFirstMs, idleMs: TIMEOUTS.idleMs });
    if (!reply) return 0;
    showLogs(ctx, reply.logs);
    if (reply.payload === null) throw new FirmwareError("no listing reply");
    const listing = parseListing(Buffer.from(reply.payload).toString("utf8"));
    for (const name of READ_NAMES) {
      const f = listing.files.find((x) => x.name === name);
      ctx.io.out(f ? `  /yaffs2/${name}: ${f.size}` : `  no /yaffs2/${name} in the listing`);
    }
    const ldr = listing.files.find((x) => x.name === "os.ldr");
    if (ldr) {
      const k = ctx.knownOs.find((o) => o.size === ldr.size);
      ctx.io.out(k ? `  os.ldr has ${k.version}'s size` : "  os.ldr has the size of no known version");
    }
    if (listing.cut) ctx.io.out("  (the listing was cut at 32 KB)");
    const plan = planReads(listing);
    ctx.io.out(
      `  ${listing.lineCount} lines: ${listing.files.length} files, ${listing.folders.length} folders; ` +
        `${plan.reads.length} names pass the --experimental-all checks, ${plan.skipped.length} would be skipped`,
    );
    const dir = consoleDir(ctx, a, stamp);
    await mkdir(dir, { recursive: true });
    await writeInside(dir, join(dir, "listing.txt"), reply.payload, false);
    ctx.io.out(`saved ${display(join(dir, "listing.txt"), ctx.repoRoot)}`);
    return 0;
  });
}

export function pageWrites(stats: string): number | null {
  const m = /n_page_writes\.*\s*(-?\d+)/.exec(stats);
  return m ? Number(m[1]) : null;
}

export async function cmdStats(a: ConsoleArgs, ctx: FirmwareContext): Promise<number> {
  const stamp = utcStamp(ctx.now());
  if (!a.dryRun) consoleDir(ctx, a, stamp);
  return withDevice(a, ctx, async (dev) => {
    await start(dev, ctx);
    ctx.io.out("0x27 yaffs2 statistics");
    const reply = await dev.request(STATS, TYPE_STATS, { firstMs: TIMEOUTS.statsFirstMs, idleMs: TIMEOUTS.idleMs });
    if (!reply) return 0;
    showLogs(ctx, reply.logs);
    if (reply.payload === null) throw new FirmwareError("no statistics reply");
    const text = Buffer.from(reply.payload).toString("utf8");
    ctx.io.out(text);
    const dir = consoleDir(ctx, a, stamp);
    await mkdir(dir, { recursive: true });
    await writeInside(dir, join(dir, "stats.txt"), reply.payload, false);
    ctx.io.out(`n_page_writes ${pageWrites(text)}; saved ${display(join(dir, "stats.txt"), ctx.repoRoot)}`);
    return 0;
  });
}

export async function cmdPing(a: ConsoleArgs, ctx: FirmwareContext): Promise<number> {
  return withDevice(a, ctx, async (dev) => {
    await start(dev, ctx);
    return 0;
  });
}

export function cmdFrames(ctx: FirmwareContext): number {
  ctx.io.out("Every frame `opz firmware` can send (ConsoleDevice.send() refuses any other byte string):");
  for (const [label, frame] of FRAMES) ctx.io.out(`  ${label.padEnd(14)} ${frameKey(frame)}`);
  ctx.io.out(
    `read --experimental-all adds, for that run only, one 0x19 frame (C0 01 19 <len> <name> 00) per file in the ` +
      `device's own listing whose name passes the checks: at most ${MAX_NAME} bytes of A-Z a-z 0-9 space ` +
      `. _ + , # ( ) & ' = @ ! ~ [ ] / -, no '..', no leading '/', no empty segment.`,
  );
  return 0;
}
