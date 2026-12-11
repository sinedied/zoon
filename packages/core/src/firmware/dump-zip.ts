/**
 * The full dump as one .zip: the bootloader's version texts and serial number, the console's statistics before and
 * after, the listing, every file read, the second read of the OS files, the run's log and dump.json (what was
 * checked, and every file's size, CRC-32 and SHA-256). Everything sits in one folder named like the zip. Stored, not
 * compressed: most of it is audio.
 */

import { type Zippable, zipSync } from "fflate";
import { crc32 } from "../crc32.ts";
import { sha256Hex } from "../hash.ts";
import type { FullDump } from "./full-dump.ts";
import { INFO, type InfoName, MAX_NAME } from "./protocol.ts";

export interface DumpMeta {
  createdAt: Date;
  /** The tool and its build, as dump.json names it. */
  tool: string;
  build?: string;
  browser?: string;
}

export interface DumpFileEntry {
  path: string;
  size: number;
  crc32: string;
  sha256: string;
  devicePath?: string;
}

export interface DumpManifest {
  tool: string;
  build?: string;
  browser?: string;
  createdAt: string;
  version: string;
  known: boolean;
  complete: boolean;
  /** How many times the dump went on after stopping. */
  resumed: number;
  error?: { stage: string; message: string };
  /** The bootloader's answers (version.txt, version-2.txt, serial.txt), null when it didn't answer. */
  info: Partial<Record<InfoName, string | null>>;
  checks: {
    os: string[];
    rereadIdentical: boolean | null;
    pageWrites: { before: number | null; after: number | null; unchanged: boolean | null };
  };
  listing: { path: string; cut: boolean; files: number; folders: number; unparsed: number } | null;
  maxName: number;
  skipped: Array<{ name: string; reason: string }>;
  files: DumpFileEntry[];
  reread: DumpFileEntry[];
}

const UTF8 = new TextEncoder();
const two = (n: number) => String(n).padStart(2, "0");

/** opz-dump-2026-12-11-1423, in local time. */
export function dumpName(date: Date): string {
  const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  return `opz-dump-${day}-${two(date.getHours())}${two(date.getMinutes())}`;
}

async function entry(path: string, data: Uint8Array, devicePath?: string): Promise<DumpFileEntry> {
  const e: DumpFileEntry = {
    path,
    size: data.length,
    crc32: crc32(data).toString(16).padStart(8, "0"),
    sha256: await sha256Hex(data),
  };
  if (devicePath) e.devicePath = devicePath;
  return e;
}

/** A reply as text: latin1, trailing zero bytes and spaces dropped. */
export function infoText(data: Uint8Array): string {
  return String.fromCharCode(...data)
    .replace(/\0+$/, "")
    .trimEnd();
}

export async function dumpManifest(dump: FullDump, meta: DumpMeta): Promise<DumpManifest> {
  const before = dump.pageWritesBefore;
  const after = dump.pageWritesAfter;
  const complete = dump.error === null;
  const m: DumpManifest = {
    tool: meta.tool,
    ...(meta.build ? { build: meta.build } : {}),
    ...(meta.browser ? { browser: meta.browser } : {}),
    createdAt: meta.createdAt.toISOString(),
    version: dump.os?.version ?? "unknown",
    known: Boolean(dump.os?.version),
    complete,
    resumed: dump.resumed,
    ...(dump.error ? { error: dump.error } : {}),
    info: Object.fromEntries(
      INFO.filter((i) => i.name in dump.info).map((i) => {
        const data = dump.info[i.name];
        return [i.name, data ? infoText(data) : null];
      }),
    ),
    checks: {
      os: dump.os?.lines ?? [],
      rereadIdentical: dump.rereadIdentical,
      pageWrites: { before, after, unchanged: before !== null && after !== null ? before === after : null },
    },
    listing: dump.listing
      ? {
          path: "listing.txt",
          cut: dump.listing.cut,
          files: dump.listing.files.length,
          folders: dump.listing.folders.length,
          unparsed: dump.listing.unparsed.length,
        }
      : null,
    maxName: MAX_NAME,
    skipped: dump.skipped,
    files: [],
    reread: [],
  };
  for (const [name, data] of dump.files) m.files.push(await entry(`files/${name}`, data, `/yaffs2/${name}`));
  for (const [name, data] of dump.reread) m.reread.push(await entry(`reread/${name}`, data, `/yaffs2/${name}`));
  return m;
}

/** The zip's bytes and its manifest. */
export async function fullDumpZip(
  dump: FullDump,
  meta: DumpMeta,
): Promise<{ name: string; zip: Uint8Array; manifest: DumpManifest }> {
  const name = dumpName(meta.createdAt);
  const manifest = await dumpManifest(dump, meta);
  const files: Record<string, Uint8Array> = {
    "dump.json": UTF8.encode(`${JSON.stringify(manifest, null, 2)}\n`),
    "log.txt": UTF8.encode(`${dump.log.join("\n")}\n`),
  };
  for (const i of INFO) {
    const data = dump.info[i.name];
    if (data) files[`${i.name}.txt`] = data;
  }
  if (dump.statsBefore !== null) files["stats-before.txt"] = UTF8.encode(dump.statsBefore);
  if (dump.listingBytes) files["listing.txt"] = dump.listingBytes;
  for (const [n, data] of dump.files) files[`files/${n}`] = data;
  for (const [n, data] of dump.reread) files[`reread/${n}`] = data;
  if (dump.statsAfter !== null) files["stats-after.txt"] = UTF8.encode(dump.statsAfter);
  const tree: Zippable = {};
  for (const [path, data] of Object.entries(files)) tree[`${name}/${path}`] = [data, { level: 0 }];
  return { name, zip: zipSync(tree, { mtime: meta.createdAt }), manifest };
}
