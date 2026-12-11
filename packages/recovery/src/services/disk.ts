/**
 * The OP-Z disk in update mode ("OP-Z": how_to_upgrade.txt and systeminfo/ with the logs, crash logs, version and
 * serial number), read through the browser's folder picker. The disk's root or its systeminfo folder may be picked.
 */

import type { DiskFile } from "@zoon/core/firmware/dump-zip.ts";
import { FirmwareError } from "@zoon/core/firmware/errors.ts";

/** A wrong pick (a home folder) must not be read whole: the OP-Z disk holds a few hundred KB. */
const MAX_BYTES = 16 * 1024 * 1024;

export interface PickedDisk {
  files: DiskFile[];
  bytes: number;
}

async function child(dir: FileSystemDirectoryHandle, name: string, kind: "file" | "directory") {
  try {
    return kind === "file" ? await dir.getFileHandle(name) : await dir.getDirectoryHandle(name);
  } catch {
    return null;
  }
}

/** Every file below `dir` (paths with '/' under `prefix`), macOS metadata left out. */
async function walk(dir: FileSystemDirectoryHandle, prefix: string, out: DiskFile[], total: { bytes: number }) {
  const entries: [string, FileSystemHandle][] = [];
  for await (const entry of dir.entries()) entries.push(entry);
  entries.sort(([a], [b]) => a.localeCompare(b));
  for (const [name, handle] of entries) {
    if (name.startsWith(".")) continue;
    if (handle.kind === "directory") {
      await walk(handle as FileSystemDirectoryHandle, `${prefix}${name}/`, out, total);
      continue;
    }
    const file = await (handle as FileSystemFileHandle).getFile();
    total.bytes += file.size;
    if (total.bytes > MAX_BYTES) throw new FirmwareError("That's not the OP-Z disk: pick the disk named OP-Z.");
    out.push({ path: `${prefix}${name}`, data: new Uint8Array(await file.arrayBuffer()) });
  }
}

/** Reads the picked folder: the OP-Z disk (with systeminfo/version.txt) or its systeminfo folder. */
export async function readDisk(dir: FileSystemDirectoryHandle): Promise<PickedDisk> {
  const systeminfo = await child(dir, "systeminfo", "directory");
  const isRoot = systeminfo !== null && (await child(systeminfo as FileSystemDirectoryHandle, "version.txt", "file"));
  const isInfo = !isRoot && dir.name === "systeminfo" && (await child(dir, "version.txt", "file"));
  if (!isRoot && !isInfo) throw new FirmwareError("That's not the OP-Z disk: pick the disk named OP-Z.");
  const files: DiskFile[] = [];
  const total = { bytes: 0 };
  await walk(dir, isRoot ? "" : "systeminfo/", files, total);
  return { files, bytes: total.bytes };
}

/** Asks for the disk (the browser's folder picker); null when it was closed. */
export async function pickDisk(): Promise<PickedDisk | null> {
  if (!window.showDirectoryPicker) throw new FirmwareError("this browser can't pick a folder");
  let dir: FileSystemDirectoryHandle;
  try {
    dir = await window.showDirectoryPicker({ id: "opz-disk", mode: "read" });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") return null;
    throw e;
  }
  return readDisk(dir);
}
