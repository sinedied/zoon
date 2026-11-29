/**
 * teenage engineering's OP-Z update package (.zfw). Initial format notes from op-free's `tools/opz_zfw.py` and
 * `OPZ_FIRMWARE_MAP.md` §2:
 * AES-256-CBC; the IV is the 16 bytes at 0x70; the ZIP's length is the little-endian u32 at 0x80; one CBC stream
 * runs from 0x300 to the end: a 256-byte NUL-padded file-name field, then from 0x400 the ZIP, padded to a whole
 * block (PKCS#7). The key is the user's own; zoon ships none and never prints, logs or writes it.
 */

import { createDecipheriv } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { FirmwareError, fsCode } from "./errors.ts";
import type { KnownPackage } from "./known.ts";

export const IV_AT = 0x70;
export const LENGTH_AT = 0x80;
export const STREAM_AT = 0x300;
export const NAME_LEN = 0x100;
export const ZIP_AT = 0x400;
const BLOCK = 16;
const KEY_FILE_MAX = 4096;

export interface PackageHeader {
  iv: Uint8Array;
  zipLength: number;
  /** Bytes after the ZIP up to the end of the file: the CBC padding. */
  padding: number;
}

export function identifyPackage(size: number, sha256: string, table: readonly KnownPackage[]): KnownPackage | null {
  return table.find((k) => k.size === size && k.sha256 === sha256) ?? null;
}

export function parseHeader(pkg: Uint8Array): PackageHeader {
  if (pkg.length < ZIP_AT + BLOCK || (pkg.length - ZIP_AT) % BLOCK !== 0) {
    throw new FirmwareError(
      `${pkg.length} bytes is not a package: it needs a 0x400-byte header and whole AES blocks after it`,
    );
  }
  const view = new DataView(pkg.buffer, pkg.byteOffset, pkg.byteLength);
  const zipLength = view.getUint32(LENGTH_AT, true);
  const encrypted = pkg.length - ZIP_AT;
  if (zipLength < encrypted - BLOCK || zipLength > encrypted) {
    throw new FirmwareError(
      `the ZIP length at 0x80 (${zipLength}) does not fit the ${encrypted} encrypted bytes after 0x400`,
    );
  }
  return { iv: pkg.slice(IV_AT, IV_AT + BLOCK), zipLength, padding: encrypted - zipLength };
}

/** AES-256-CBC decryption of whole blocks, no padding removed (node:crypto, auto padding off). */
export function cbcDecrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
  if (key.length !== 32) throw new FirmwareError("an AES-256 key is 32 bytes");
  if (iv.length !== BLOCK) throw new FirmwareError("CBC needs a 16-byte IV");
  if (data.length % BLOCK !== 0) throw new FirmwareError("CBC needs whole 16-byte blocks");
  const decipher = createDecipheriv("aes-256-cbc", key, iv);
  decipher.setAutoPadding(false);
  const out = Buffer.concat([decipher.update(data), decipher.final()]);
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

/**
 * The 32-byte key from the user's key file: 32 raw bytes, or a text file whose first line is 64 hex digits
 * (anything after that line is ignored). Errors name neither the file's path (it might be the key itself, typed by
 * mistake) nor its content.
 */
export async function readKey(path: string): Promise<Uint8Array> {
  let data: Buffer;
  try {
    if ((await stat(path)).size > KEY_FILE_MAX) {
      throw new FirmwareError(`--key-file: too big for a key file (over ${KEY_FILE_MAX} bytes)`);
    }
    data = await readFile(path);
  } catch (e) {
    if (e instanceof FirmwareError) throw e;
    throw new FirmwareError(`--key-file: cannot read the file (${fsCode(e)})`);
  }
  try {
    if (data.length === 32) return Uint8Array.from(data);
    const newline = data.indexOf(0x0a);
    const first = data
      .subarray(0, newline < 0 ? data.length : newline)
      .toString("latin1")
      .trim();
    if (/^[0-9A-Fa-f]{64}$/.test(first)) return Uint8Array.from(Buffer.from(first, "hex"));
    throw new FirmwareError("--key-file: expected 32 bytes, or a first line of 64 hex digits");
  } finally {
    data.fill(0);
  }
}

export interface Decrypted {
  /** The package's name field, for display only (never used as a path): unsafe characters shown as '?'. */
  nameField: string;
  zip: Uint8Array;
  /** Whether the bytes after the ZIP are valid PKCS#7 padding. */
  paddingOk: boolean;
}

export function decryptPackage(pkg: Uint8Array, header: PackageHeader, key: Uint8Array): Decrypted {
  const plain = cbcDecrypt(key, header.iv, pkg.subarray(STREAM_AT));
  const nameBytes = plain.subarray(0, NAME_LEN);
  const end = nameBytes.indexOf(0);
  const nameField = Buffer.from(nameBytes.subarray(0, end < 0 ? NAME_LEN : end))
    .toString("latin1")
    .replace(/[^\w.-]/g, "?");
  const zip = plain.slice(NAME_LEN, NAME_LEN + header.zipLength);
  if (zip.length < 4 || zip[0] !== 0x50 || zip[1] !== 0x4b || zip[2] !== 0x03 || zip[3] !== 0x04) {
    throw new FirmwareError("the decrypted data is not a ZIP: wrong key, or not an OP-Z package");
  }
  const pad = plain.subarray(NAME_LEN + header.zipLength);
  const paddingOk = pad.length >= 1 && pad.length <= BLOCK && pad.every((b) => b === pad.length);
  return { nameField, zip, paddingOk };
}
