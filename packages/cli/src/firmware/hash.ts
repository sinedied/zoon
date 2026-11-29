import { createHash } from "node:crypto";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 (IEEE 802.3, the ZIP and zlib one), computed here so no library's own check is relied upon. */
export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function crc32Hex(value: number): string {
  return (value >>> 0).toString(16).padStart(8, "0");
}

export function sha256Hex(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function hex(data: Uint8Array, separator = ""): string {
  return Array.from(data, (b) => b.toString(16).padStart(2, "0")).join(separator);
}

/** What dump.json records for every file. */
export interface FileDigest {
  path: string;
  size: number;
  sha256: string;
  crc32: string;
}

export function digest(path: string, data: Uint8Array): FileDigest {
  return { path, size: data.length, sha256: sha256Hex(data), crc32: crc32Hex(crc32(data)) };
}
