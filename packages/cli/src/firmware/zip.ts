/**
 * Reading the decrypted update ZIP: our own central-directory reader (for every entry's stored CRC-32 and size),
 * fflate's unzipSync for the data, our own CRC-32 over every entry, and entry names that cannot leave files/.
 */

import { unzipSync } from "fflate";
import { FirmwareError } from "./errors.ts";
import { crc32 } from "./hash.ts";

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;

export interface ZipDirectoryEntry {
  name: string;
  method: number;
  crc32: number;
  compressedSize: number;
  size: number;
  isDirectory: boolean;
}

export interface ZipFile {
  name: string;
  data: Uint8Array;
  crc32: number;
}

function decodeName(bytes: Uint8Array, utf8: boolean): string {
  // The same rule as fflate, so its keys match ours: UTF-8 when flag bit 11 is set, else one char per byte.
  return utf8 ? new TextDecoder().decode(bytes) : String.fromCharCode(...bytes);
}

/** Refuses an entry name that could leave the output folder or is not plain printable ASCII. */
export function checkEntryName(name: string): void {
  const shown = JSON.stringify(name.length > 80 ? `${name.slice(0, 80)}…` : name);
  if (name.length === 0) throw new FirmwareError("a ZIP entry has an empty name");
  if (!/^[ -~]+$/.test(name)) throw new FirmwareError(`ZIP entry ${shown}: not printable ASCII`);
  if (name.includes("\\") || name.includes(":")) throw new FirmwareError(`ZIP entry ${shown}: '\\' or ':' in name`);
  if (name.startsWith("/")) throw new FirmwareError(`ZIP entry ${shown}: absolute path`);
  const segments = (name.endsWith("/") ? name.slice(0, -1) : name).split("/");
  for (const s of segments) {
    if (s === "" || s === "." || s === "..") throw new FirmwareError(`ZIP entry ${shown}: '', '.' or '..' in its path`);
  }
}

/** The central directory, checked for the structure this tool supports (one disk, no ZIP64, no encryption). */
export function readZipDirectory(zip: Uint8Array): ZipDirectoryEntry[] {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === SIG_END) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new FirmwareError("ZIP structure: no end-of-central-directory record");
  const disk = view.getUint16(end + 4, true);
  const cdDisk = view.getUint16(end + 6, true);
  const onDisk = view.getUint16(end + 8, true);
  const total = view.getUint16(end + 10, true);
  const cdSize = view.getUint32(end + 12, true);
  const cdOffset = view.getUint32(end + 16, true);
  if (disk !== 0 || cdDisk !== 0 || onDisk !== total) throw new FirmwareError("ZIP structure: multi-disk archive");
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new FirmwareError("ZIP structure: ZIP64 is not supported");
  }
  if (cdOffset + cdSize > end) throw new FirmwareError("ZIP structure: the central directory runs past its end");

  const entries: ZipDirectoryEntry[] = [];
  let at = cdOffset;
  for (let n = 0; n < total; n++) {
    if (at + 46 > end || view.getUint32(at, true) !== SIG_CENTRAL) {
      throw new FirmwareError(`ZIP structure: central directory entry ${n} is damaged`);
    }
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const compressedSize = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const localOffset = view.getUint32(at + 42, true);
    if (at + 46 + nameLen > end) throw new FirmwareError(`ZIP structure: central directory entry ${n} is damaged`);
    const name = decodeName(zip.subarray(at + 46, at + 46 + nameLen), (flags & 0x800) !== 0);
    checkEntryName(name);
    if (flags & 0x1) throw new FirmwareError(`ZIP entry ${JSON.stringify(name)}: encrypted entries are not supported`);
    if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) {
      throw new FirmwareError("ZIP structure: ZIP64 is not supported");
    }
    if (localOffset + 30 > cdOffset || view.getUint32(localOffset, true) !== SIG_LOCAL) {
      throw new FirmwareError(`ZIP entry ${JSON.stringify(name)}: no local header where the directory says`);
    }
    entries.push({ name, method, crc32: crc, compressedSize, size, isDirectory: name.endsWith("/") });
    at += 46 + nameLen + extraLen + commentLen;
  }

  const seen = new Set<string>();
  for (const e of entries) {
    const key = (e.isDirectory ? e.name.slice(0, -1) : e.name).toLowerCase();
    if (seen.has(key)) throw new FirmwareError(`ZIP structure: ${JSON.stringify(e.name)} appears twice`);
    seen.add(key);
  }
  const files = entries.filter((e) => !e.isDirectory);
  for (const f of files) {
    const prefix = `${f.name.toLowerCase()}/`;
    if (entries.some((o) => o.name.toLowerCase().startsWith(prefix))) {
      throw new FirmwareError(`ZIP structure: ${JSON.stringify(f.name)} is both a file and a folder`);
    }
  }
  return entries;
}

/**
 * Checks the ZIP's structure, unpacks it with fflate, and checks every file's size and CRC-32 against the central
 * directory with our own CRC-32. Stops at the first failure. Returns the files (not the folder entries).
 */
export function unpackZip(zip: Uint8Array): { files: ZipFile[]; directories: string[] } {
  const entries = readZipDirectory(zip);
  let unpacked: Record<string, Uint8Array>;
  try {
    unpacked = unzipSync(zip);
  } catch (e) {
    throw new FirmwareError(`ZIP structure: it does not unpack (${e instanceof Error ? e.message : String(e)})`);
  }
  const names = new Set(entries.map((e) => e.name));
  for (const key of Object.keys(unpacked)) {
    if (!names.has(key)) throw new FirmwareError(`ZIP structure: unexpected entry ${JSON.stringify(key)}`);
  }
  const files: ZipFile[] = [];
  for (const e of entries) {
    if (e.isDirectory) continue;
    const data = unpacked[e.name];
    if (!data) throw new FirmwareError(`ZIP entry ${JSON.stringify(e.name)} did not unpack`);
    if (data.length !== e.size) {
      throw new FirmwareError(
        `ZIP entry ${JSON.stringify(e.name)}: ${data.length} bytes, the directory says ${e.size}`,
      );
    }
    const crc = crc32(data);
    if (crc !== e.crc32) {
      throw new FirmwareError(
        `ZIP entry ${JSON.stringify(e.name)}: CRC-32 ${crc.toString(16).padStart(8, "0")} does not match the stored ` +
          `${e.crc32.toString(16).padStart(8, "0")}`,
      );
    }
    files.push({ name: e.name, data, crc32: crc });
  }
  const directories = entries.filter((e) => e.isDirectory).map((e) => e.name.slice(0, -1));
  return { files, directories };
}
