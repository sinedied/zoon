/**
 * zlib streams through fflate. The OP-Z checks the CRC of the inflated data, so any valid deflate stream works on
 * the way out; on the way in the header and Adler-32 are checked and bytes after the stream are ignored.
 */

import { inflateSync, zlibSync } from "fflate";
import { OpzProtocolError } from "./errors.ts";

export function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  const n = data.length;
  let i = 0;
  while (i < n) {
    const end = Math.min(i + 3800, n);
    for (; i < end; i++) {
      a += data[i];
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

export function deflate(data: Uint8Array, level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 = 6): Uint8Array {
  return zlibSync(data, { level });
}

function hasChecksum(data: Uint8Array, adler: number): boolean {
  const b0 = adler >>> 24;
  const b1 = (adler >>> 16) & 0xff;
  const b2 = (adler >>> 8) & 0xff;
  const b3 = adler & 0xff;
  // The checksum follows the deflate stream; anything after it is ignored.
  for (let p = data.length - 4; p >= 2; p--) {
    if (data[p] === b0 && data[p + 1] === b1 && data[p + 2] === b2 && data[p + 3] === b3) return true;
  }
  return false;
}

/** Inflate a zlib stream; throws OpzProtocolError if it is damaged or inflates to more than `maxSize` bytes. */
export function inflate(data: Uint8Array, maxSize = Number.POSITIVE_INFINITY): Uint8Array {
  if (data.length < 6) throw new OpzProtocolError("A compressed block from the OP-Z is too short.");
  const cmf = data[0];
  const flg = data[1];
  if ((cmf & 0x0f) !== 8 || cmf >> 4 > 7 || (cmf * 256 + flg) % 31 !== 0 || flg & 0x20) {
    throw new OpzProtocolError("A compressed block from the OP-Z has a bad header.");
  }
  let out: Uint8Array;
  try {
    // With a known bound, inflate into a buffer of that size (much faster for 200-byte parts; more is an error).
    out = Number.isFinite(maxSize)
      ? inflateSync(data.subarray(2), { out: new Uint8Array(maxSize) })
      : inflateSync(data.subarray(2));
  } catch (e) {
    throw new OpzProtocolError("A compressed block from the OP-Z is damaged.", { cause: e });
  }
  if (out.length > maxSize)
    throw new OpzProtocolError(`A compressed block from the OP-Z is larger than ${maxSize} bytes.`);
  if (!hasChecksum(data, adler32(out)))
    throw new OpzProtocolError("A compressed block from the OP-Z failed its checksum.");
  return out;
}
