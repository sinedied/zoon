/**
 * The device's own file listing (console command 0x21 with argument 0x02) and the plan for --experimental-all:
 * which listed files may be read with 0x19, and why the others are skipped.
 *
 * Listing format: a folder is `/yaffs2/<path>/`, a file is
 * `/yaffs2/<path>: <size> `, one per line; the text is capped at 32 KB and then ends in `.....`.
 */

import { checkReadName, MAX_REPLY, READ_NAMES } from "./protocol.ts";

export const LISTING_PREFIX = "/yaffs2/";

export interface ListedFile {
  /** The path below /yaffs2/, as 0x19 takes it. */
  name: string;
  size: number;
}

export interface Listing {
  files: ListedFile[];
  folders: string[];
  /** Lines that are neither a folder nor a file with a size. */
  unparsed: string[];
  /** True when the device cut the listing at 32 KB: the files after the cut are not listed. */
  cut: boolean;
  lineCount: number;
}

export function parseListing(text: string): Listing {
  const lines = text.split("\n").map((line) => line.replace(/\r$/, ""));
  const cut = text.trimEnd().endsWith(".....");
  if (cut) {
    // The last line is cut short (or is only the dots): drop it, it may hold half a name or half a size.
    let last = lines.length - 1;
    while (last >= 0 && lines[last].trim() === "") last--;
    lines.splice(last);
  }
  const listing: Listing = { files: [], folders: [], unparsed: [], cut, lineCount: text.split("\n").length };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line === "") continue;
    if (!line.startsWith(LISTING_PREFIX)) {
      listing.unparsed.push(line);
      continue;
    }
    const rest = line.slice(LISTING_PREFIX.length);
    if (rest === "") continue;
    if (rest.endsWith("/")) {
      listing.folders.push(rest.slice(0, -1));
      continue;
    }
    const m = /^(.+): (\d{1,10})$/.exec(rest);
    if (!m || Number(m[2]) > 0xffffffff) {
      listing.unparsed.push(line);
      continue;
    }
    listing.files.push({ name: m[1], size: Number(m[2]) });
  }
  return listing;
}

export interface ReadPlan {
  /** The files to read, os.crc32 and os.ldr first, then in listing order. */
  reads: ListedFile[];
  skipped: Array<{ name: string; reason: string }>;
}

/** yaffs2's folder of orphaned objects: the bootloader refuses to open them (EACCES) and answers nothing. */
export const LOST_AND_FOUND = "lost+found/";

/** Which listed files pass checkReadName and fit a reply (and so may become 0x19 frames for this run). */
export function planReads(listing: Listing): ReadPlan {
  const reads: ListedFile[] = [];
  const skipped: ReadPlan["skipped"] = [];
  const seen = new Set<string>();
  for (const file of listing.files) {
    if (seen.has(file.name)) {
      skipped.push({ name: file.name, reason: "listed twice" });
      continue;
    }
    seen.add(file.name);
    const why =
      checkReadName(file.name) ??
      (file.size > MAX_REPLY ? `larger than ${MAX_REPLY / 1024 / 1024} MiB` : null) ??
      (file.name.startsWith(LOST_AND_FOUND) ? "in lost+found/, which the bootloader won't open" : null);
    if (why) skipped.push({ name: file.name, reason: why });
    else reads.push(file);
  }
  const rank = (name: string) => {
    const i = (READ_NAMES as readonly string[]).indexOf(name);
    return i < 0 ? READ_NAMES.length : i;
  };
  reads.sort((a, b) => rank(a.name) - rank(b.name));
  return { reads, skipped };
}
