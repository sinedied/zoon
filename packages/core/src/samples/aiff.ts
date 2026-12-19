/**
 * AIFF and AIFC sound files: the PCM decoder (8–32 bits, AIFC `NONE`/`twos`/`sowt`) with the `op-1` metadata of an
 * OP-1 or OP-Z sample pack, and the layout the OP-Z itself writes for its packs (dev/docs/content.md § Samples).
 * Pure: no DOM, no audio API.
 */

import { concat, utf8 } from "../bytes.ts";

/** The only sample rate the OP-Z plays: a pack at any other rate is refused. */
export const OPZ_SAMPLE_RATE = 44_100;

export interface DecodedAudio {
  sampleRate: number;
  /** One array per channel, -1..1. */
  channels: Float32Array<ArrayBuffer>[];
}

export interface AiffFile extends DecodedAudio {
  /** Bits per sample as stored (the OP-Z plays 16 only). */
  bits: number;
  /** The JSON of the first `APPL` chunk when it is signed `op-1` (an OP-1 or OP-Z pack), else null. */
  op1: string | null;
}

const fourcc = (b: Uint8Array, at: number) => String.fromCharCode(b[at]!, b[at + 1]!, b[at + 2]!, b[at + 3]!);

export function isAiff(bytes: Uint8Array): boolean {
  return bytes.length >= 12 && fourcc(bytes, 0) === "FORM" && /^AIF[FC]$/.test(fourcc(bytes, 8));
}

/** An 80-bit IEEE extended number (AIFF's sample rate). */
function extended(v: DataView, at: number): number {
  const exp = v.getUint16(at) & 0x7fff;
  const hi = v.getUint32(at + 2);
  const lo = v.getUint32(at + 6);
  if (exp === 0 && hi === 0 && lo === 0) return 0;
  const value = (hi * 2 ** 32 + lo) * 2 ** (exp - 16383 - 63);
  return v.getUint16(at) & 0x8000 ? -value : value;
}

/** The text of an `op-1` APPL chunk body, up to its first NUL (the OP-Z reads it as a C string). */
function op1Text(bytes: Uint8Array, body: number, size: number): string | null {
  if (size < 4 || fourcc(bytes, body) !== "op-1") return null;
  const data = bytes.subarray(body + 4, body + size);
  const nul = data.indexOf(0);
  return new TextDecoder().decode(nul < 0 ? data : data.subarray(0, nul));
}

/** PCM AIFF or AIFC (NONE, twos, sowt): 8, 16, 24 or 32 bits. Throws on anything else. */
export function decodeAiff(bytes: Uint8Array): AiffFile {
  if (!isAiff(bytes)) throw new Error("not an AIFF file");
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const aifc = fourcc(bytes, 8) === "AIFC";
  let channels = 0;
  let frames = 0;
  let bits = 0;
  let rate = 0;
  let little = false;
  let data = -1;
  let op1: string | null = null;
  let appl = false;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = fourcc(bytes, at);
    const size = v.getUint32(at + 4);
    const body = at + 8;
    if (id === "COMM") {
      channels = v.getUint16(body);
      frames = v.getUint32(body + 2);
      bits = v.getUint16(body + 6);
      rate = extended(v, body + 8);
      if (aifc) {
        const kind = fourcc(bytes, body + 18);
        if (kind === "sowt") little = true;
        else if (kind !== "NONE" && kind !== "twos") throw new Error(`compressed AIFC (${kind}) is not supported`);
      }
    } else if (id === "SSND") {
      data = body + 8 + v.getUint32(body);
    } else if (id === "APPL" && !appl) {
      // the OP-Z reads the first APPL chunk only
      appl = true;
      op1 = op1Text(bytes, body, Math.min(size, bytes.length - body));
    }
    at = body + size + (size & 1);
  }
  if (!channels || !rate || data < 0) throw new Error("an AIFF file without COMM or SSND");
  if (![8, 16, 24, 32].includes(bits)) throw new Error(`${bits}-bit AIFF is not supported`);
  const width = bits / 8;
  const n = Math.max(0, Math.min(frames, Math.floor((bytes.length - data) / (width * channels))));
  const out = Array.from({ length: channels }, () => new Float32Array(n));
  for (let f = 0; f < n; f++) {
    for (let c = 0; c < channels; c++) {
      const at = data + (f * channels + c) * width;
      let x: number;
      if (width === 1) x = v.getInt8(at) / 128;
      else if (width === 2) x = v.getInt16(at, little) / 32768;
      else if (width === 3) {
        const b0 = bytes[at]!;
        const b2 = bytes[at + 2]!;
        const hi = little ? b2 : b0;
        const lo = little ? b0 : b2;
        x = (((hi << 24) | (bytes[at + 1]! << 16) | (lo << 8)) >> 8) / 8388608;
      } else x = v.getInt32(at, little) / 2147483648;
      out[c]![f] = x;
    }
  }
  return { sampleRate: rate, bits, channels: out, op1 };
}

/** Float samples (-1..1) to 16-bit, rounded and clamped. */
export function toInt16(samples: Float32Array): Int16Array<ArrayBuffer> {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const x = Math.round(samples[i]! * 32768);
    out[i] = Math.max(-32768, Math.min(32767, x));
  }
  return out;
}

/** 16-bit samples back to floats (-1..1). */
export function fromInt16(samples: Int16Array): Float32Array<ArrayBuffer> {
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i]! / 32768;
  return out;
}

function chunk(id: string, body: Uint8Array): Uint8Array {
  const head = new Uint8Array(8);
  head.set(utf8(id), 0);
  new DataView(head.buffer).setUint32(4, body.length, false);
  return body.length % 2 ? concat(head, body, Uint8Array.of(0)) : concat(head, body);
}

/**
 * A sample pack as the OP-Z writes its own: plain big-endian AIFF, `COMM` (mono, 16-bit, 44,100 Hz), the first
 * `APPL` chunk `op-1` + `json` (odd length padded with one 0 byte), then `SSND` (offset 0, block size 0). Without
 * `json`, no `APPL`: a plain sound, which the OP-Z imports as any other.
 */
export function encodeOpzAiff(pcm: Int16Array, json?: string): Uint8Array {
  const comm = new Uint8Array(18);
  const c = new DataView(comm.buffer);
  c.setUint16(0, 1, false);
  c.setUint32(2, pcm.length, false);
  c.setUint16(6, 16, false);
  comm.set([0x40, 0x0e, 0xac, 0x44, 0, 0, 0, 0, 0, 0], 8); // 44100 as an 80-bit extended
  const ssnd = new Uint8Array(8 + pcm.length * 2);
  const s = new DataView(ssnd.buffer);
  for (let i = 0; i < pcm.length; i++) s.setInt16(8 + i * 2, pcm[i]!, false);
  const appl = json === undefined ? new Uint8Array(0) : chunk("APPL", concat(utf8("op-1"), utf8(json)));
  const body = concat(utf8("AIFF"), chunk("COMM", comm), appl, chunk("SSND", ssnd));
  const form = new Uint8Array(8);
  form.set(utf8("FORM"), 0);
  new DataView(form.buffer).setUint32(4, body.length, false);
  return concat(form, body);
}
