/**
 * WAV reading and writing for `opz ab`, plus band-limited resampling so device recordings (often 48 kHz) and opzsim
 * renders (44.1 kHz, 32-bit, dev/sim/src/wav.c) can be compared sample for sample.
 */

/** Audio as floats in −1..1, one array per channel (1 for mono, 2 for stereo), all the same length. */
export interface Audio {
  rate: number;
  channels: Float64Array[];
}

const FORMAT_PCM = 1;
const FORMAT_FLOAT = 3;
const FORMAT_EXTENSIBLE = 0xfffe;
const UNKNOWN_SIZE = 0xffffffff;

interface Format {
  format: number;
  channels: number;
  rate: number;
  blockAlign: number;
  bits: number;
}

/**
 * Parses a RIFF/WAVE (or RF64) file: 8/16/24/32-bit integer PCM, 32/64-bit IEEE float, and WAVE_FORMAT_EXTENSIBLE
 * with a PCM or float sub-format. Unknown chunks are skipped. A `data` chunk whose size is 0xFFFFFFFF or runs past
 * the end of the file (ffmpeg writing to a pipe) is read to the end of the file.
 */
export function readWav(bytes: Uint8Array): Audio {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
  if (bytes.length < 12 || (tag(0) !== "RIFF" && tag(0) !== "RF64") || tag(8) !== "WAVE") {
    throw new Error("Not a WAV file (no RIFF/WAVE header)");
  }
  let fmt: Format | undefined;
  let ds64DataSize: number | undefined;
  let at = 12;
  while (at + 8 <= bytes.length) {
    const id = tag(at);
    const body = at + 8;
    let size = view.getUint32(at + 4, true);
    if (id === "data") {
      if (!fmt) throw new Error("WAV data chunk comes before its fmt chunk");
      if (size === UNKNOWN_SIZE && ds64DataSize !== undefined) size = ds64DataSize;
      if (size === UNKNOWN_SIZE || body + size > bytes.length) size = bytes.length - body;
      return decode(view, body, size, fmt);
    }
    if (id === "fmt ") fmt = parseFormat(view, body, size);
    else if (id === "ds64" && size >= 16) {
      ds64DataSize = view.getUint32(body + 8, true) + view.getUint32(body + 12, true) * 2 ** 32;
    }
    if (size === UNKNOWN_SIZE) break;
    at = body + size + (size & 1);
  }
  throw new Error(fmt ? "WAV file has no data chunk" : "WAV file has no fmt chunk");
}

function parseFormat(view: DataView, at: number, size: number): Format {
  if (size < 16 || at + size > view.byteLength) throw new Error("WAV fmt chunk is truncated");
  let format = view.getUint16(at, true);
  const channels = view.getUint16(at + 2, true);
  const rate = view.getUint32(at + 4, true);
  const blockAlign = view.getUint16(at + 12, true);
  const bits = view.getUint16(at + 14, true);
  if (format === FORMAT_EXTENSIBLE) {
    if (size < 40) throw new Error("WAV fmt chunk is too short for WAVE_FORMAT_EXTENSIBLE");
    format = view.getUint16(at + 24, true);
  }
  if (!channels) throw new Error("WAV file has no channels");
  if (!rate) throw new Error("WAV file has a sample rate of 0");
  const width = blockAlign / channels;
  const supported =
    Number.isInteger(width) &&
    ((format === FORMAT_PCM && width >= 1 && width <= 4 && bits <= width * 8) ||
      (format === FORMAT_FLOAT && (width === 4 || width === 8) && bits === width * 8));
  if (!supported) {
    const kind = format === FORMAT_PCM ? "PCM" : format === FORMAT_FLOAT ? "float" : `format 0x${format.toString(16)}`;
    throw new Error(`Unsupported WAV encoding: ${kind}, ${bits} bits, ${channels} channels, block align ${blockAlign}`);
  }
  return { format, channels, rate, blockAlign, bits };
}

function decode(view: DataView, at: number, size: number, f: Format): Audio {
  const frames = Math.floor(size / f.blockAlign);
  const width = f.blockAlign / f.channels;
  const channels = Array.from({ length: f.channels }, () => new Float64Array(frames));
  for (let c = 0; c < f.channels; c++) {
    const out = channels[c]!;
    let p = at + c * width;
    if (f.format === FORMAT_FLOAT && width === 4) {
      for (let i = 0; i < frames; i++, p += f.blockAlign) out[i] = view.getFloat32(p, true);
    } else if (f.format === FORMAT_FLOAT) {
      for (let i = 0; i < frames; i++, p += f.blockAlign) out[i] = view.getFloat64(p, true);
    } else if (width === 1) {
      for (let i = 0; i < frames; i++, p += f.blockAlign) out[i] = (view.getUint8(p) - 128) / 128;
    } else if (width === 2) {
      for (let i = 0; i < frames; i++, p += f.blockAlign) out[i] = view.getInt16(p, true) / 32768;
    } else if (width === 3) {
      for (let i = 0; i < frames; i++, p += f.blockAlign) {
        const v = view.getUint8(p) | (view.getUint8(p + 1) << 8) | (view.getInt8(p + 2) << 16);
        out[i] = v / 8388608;
      }
    } else {
      for (let i = 0; i < frames; i++, p += f.blockAlign) out[i] = view.getInt32(p, true) / 2147483648;
    }
  }
  return { rate: f.rate, channels };
}

/** Encodes integer PCM WAV bytes (samples are clamped to full scale and rounded; NaN becomes 0). */
export function writeWav(audio: Audio, bits: 16 | 24 | 32): Uint8Array {
  const n = audio.channels.length;
  if (!n) throw new Error("Cannot write a WAV file without channels");
  if (!Number.isInteger(audio.rate) || audio.rate <= 0) throw new Error(`Invalid sample rate ${audio.rate}`);
  const frames = audio.channels[0]!.length;
  if (audio.channels.some((c) => c.length !== frames)) throw new Error("WAV channels must have the same length");
  const width = bits / 8;
  const data = frames * n * width;
  const bytes = new Uint8Array(44 + data);
  const view = new DataView(bytes.buffer);
  const text = (at: number, s: string) => {
    for (let i = 0; i < 4; i++) bytes[at + i] = s.charCodeAt(i);
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + data, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, FORMAT_PCM, true);
  view.setUint16(22, n, true);
  view.setUint32(24, audio.rate, true);
  view.setUint32(28, audio.rate * n * width, true);
  view.setUint16(32, n * width, true);
  view.setUint16(34, bits, true);
  text(36, "data");
  view.setUint32(40, data, true);
  const scale = 2 ** (bits - 1);
  for (let c = 0; c < n; c++) {
    const x = audio.channels[c]!;
    let p = 44 + c * width;
    for (let i = 0; i < frames; i++, p += n * width) {
      const s = x[i];
      const v = Number.isNaN(s) ? 0 : Math.max(-scale, Math.min(scale - 1, Math.round(s * scale)));
      if (width === 2) view.setInt16(p, v, true);
      else if (width === 4) view.setInt32(p, v, true);
      else {
        bytes[p] = v & 0xff;
        bytes[p + 1] = (v >> 8) & 0xff;
        bytes[p + 2] = (v >> 16) & 0xff;
      }
    }
  }
  return bytes;
}

/** Zero crossings of the sinc kernel on each side of the output sample. */
const ZERO_CROSSINGS = 40;
/** Kaiser β: about 90 dB of stopband attenuation. */
const KAISER_BETA = 9;
/** Largest exact polyphase table; other ratios interpolate between this many phases. */
const MAX_PHASES = 4096;

/**
 * Band-limited resampling with a Kaiser-windowed sinc (40 zero crossings per side, β = 9, cutoff at
 * min(from, to) / 2 · 0.95). Output sample n sits at input time n · from / to, so there is no delay; the output has
 * ceil(length · to / from) samples. Integer rates with a small ratio (48000 → 44100 is 147/160) use an exact
 * polyphase table. Returns a copy of `x` when the rates are equal.
 */
export function resample(x: Float64Array, from: number, to: number): Float64Array {
  if (!(from > 0) || !(to > 0)) throw new Error(`Invalid resampling rates ${from} → ${to}`);
  if (from === to) return x.slice();
  const outLength = Math.ceil((x.length * to) / from);
  const out = new Float64Array(outLength);
  if (!x.length) return out;
  const bandwidth = Math.min(1, to / from) * 0.95;
  const half = Math.ceil(ZERO_CROSSINGS / bandwidth);
  const taps = 2 * half;
  const g = Number.isInteger(from) && Number.isInteger(to) ? gcd(from, to) : 0;
  const exact = g > 0 && to / g <= MAX_PHASES;
  const phases = exact ? to / g : MAX_PHASES;
  const table = kernelTable(phases, half, bandwidth);
  const n = x.length;
  const step = from / to;
  let i = 0;
  let phase = 0;
  const up = exact ? from / g : 0;
  for (let k = 0; k < outLength; k++) {
    let row: number;
    let w = 0;
    if (exact) {
      row = phase;
    } else {
      const t = k * step;
      i = Math.floor(t);
      const pos = (t - i) * phases;
      row = Math.floor(pos);
      w = pos - row;
    }
    const base = i - half + 1;
    const lo = Math.max(0, -base);
    const hi = Math.min(taps, n - base);
    let acc = 0;
    const r0 = row * taps;
    if (w === 0) {
      for (let j = lo; j < hi; j++) acc += x[base + j] * table[r0 + j];
    } else {
      const r1 = r0 + taps;
      for (let j = lo; j < hi; j++) {
        const h = table[r0 + j];
        acc += x[base + j] * (h + w * (table[r1 + j] - h));
      }
    }
    out[k] = acc;
    if (exact) {
      phase += up;
      while (phase >= phases) {
        phase -= phases;
        i++;
      }
    }
  }
  return out;
}

/** (phases + 1) rows of 2·half taps: row p holds h(p / phases − j) for j = −half + 1 … half, each row summing to 1. */
function kernelTable(phases: number, half: number, bandwidth: number): Float64Array {
  const taps = 2 * half;
  const table = new Float64Array((phases + 1) * taps);
  const i0beta = besselI0(KAISER_BETA);
  for (let p = 0; p <= phases; p++) {
    const frac = p / phases;
    let sum = 0;
    for (let j = 0; j < taps; j++) {
      const tau = frac - (j - half + 1);
      const u = tau / half;
      if (Math.abs(u) >= 1) continue;
      const arg = Math.PI * bandwidth * tau;
      const sinc = arg === 0 ? 1 : Math.sin(arg) / arg;
      const h = bandwidth * sinc * (besselI0(KAISER_BETA * Math.sqrt(1 - u * u)) / i0beta);
      table[p * taps + j] = h;
      sum += h;
    }
    for (let j = 0; j < taps; j++) table[p * taps + j] /= sum;
  }
  return table;
}

function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  const q = (x * x) / 4;
  for (let k = 1; k < 64 && term > sum * 1e-17; k++) {
    term *= q / (k * k);
    sum += term;
  }
  return sum;
}

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}
