/**
 * Sound files for the loop. AIFF and AIFC (uncompressed PCM) are decoded here, since Chromium's decodeAudioData
 * reads no AIFF; WAV and the rest go through the browser. Pure: no DOM, no audio API.
 */

export interface DecodedAudio {
  sampleRate: number;
  /** One array per channel, -1..1. */
  channels: Float32Array<ArrayBuffer>[];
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

/** PCM AIFF or AIFC (NONE, twos, sowt): 8, 16, 24 or 32 bits. Throws on anything else. */
export function decodeAiff(bytes: Uint8Array): DecodedAudio {
  if (!isAiff(bytes)) throw new Error("not an AIFF file");
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const aifc = fourcc(bytes, 8) === "AIFC";
  let channels = 0;
  let frames = 0;
  let bits = 0;
  let rate = 0;
  let little = false;
  let data = -1;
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
    }
    at = body + size + (size & 1);
  }
  if (!channels || !rate || data < 0) throw new Error("an AIFF file without COMM or SSND");
  if (![8, 16, 24, 32].includes(bits)) throw new Error(`${bits}-bit AIFF is not supported`);
  const width = bits / 8;
  const n = Math.min(frames, Math.floor((bytes.length - data) / (width * channels)));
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
  return { sampleRate: rate, channels: out };
}
