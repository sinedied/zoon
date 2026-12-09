/**
 * Any sound file to what the OP-Z plays: mono 16-bit at 44,100 Hz. AIFF and AIFC are read by @zoon/core (Chromium's
 * decodeAudioData reads no AIFF), everything else by the browser. Other rates are resampled and channels mixed down
 * as L/2 + R/2 (as the OP-Z mixes a stereo file it imports) by an OfflineAudioContext. An OP-1/OP-Z pack keeps its
 * decoded file, metadata included, so it can be opened as a kit or a synth sample.
 */

import { type AiffFile, decodeAiff, isAiff, OPZ_SAMPLE_RATE, toInt16 } from "@zoon/core";

/** The longest sound kept: a kit plays 12 s of it at most, a synth sample 6 s, wherever they start. */
export const MAX_SOURCE_SECONDS = 60;

export interface DecodedSample {
  /** The file's name without its extension. */
  name: string;
  pcm: Int16Array<ArrayBuffer>;
  /** The file decoded as is when it is an OP-1/OP-Z pack (mono, 44.1 kHz, `op-1` metadata), else null. */
  pack: AiffFile | null;
  /** The sound was longer than MAX_SOURCE_SECONDS and was cut. */
  cut: boolean;
}

export function stemOf(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot > 0 ? fileName.slice(0, dot) : fileName;
}

/** Channels averaged into one, as the OP-Z does with a stereo file. */
export function mixDown(channels: Float32Array[]): Float32Array<ArrayBuffer> {
  const n = channels[0]?.length ?? 0;
  const out = new Float32Array(n);
  for (const c of channels) for (let i = 0; i < n; i++) out[i]! += c[i]! / channels.length;
  return out;
}

async function resample(channels: Float32Array<ArrayBuffer>[], rate: number): Promise<Float32Array<ArrayBuffer>> {
  const frames = Math.max(1, Math.round((channels[0]!.length * OPZ_SAMPLE_RATE) / rate));
  const ctx = new OfflineAudioContext(1, frames, OPZ_SAMPLE_RATE);
  const buffer = ctx.createBuffer(channels.length, channels[0]!.length, rate);
  channels.forEach((c, i) => {
    buffer.copyToChannel(c, i);
  });
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.connect(ctx.destination);
  src.start();
  return (await ctx.startRendering()).getChannelData(0).slice();
}

async function browserDecode(bytes: Uint8Array): Promise<Float32Array<ArrayBuffer>> {
  // decodeAudioData resamples to its context's rate, and detaches the buffer it is given
  const ctx = new OfflineAudioContext(1, 1, OPZ_SAMPLE_RATE);
  const buffer = await ctx.decodeAudioData(bytes.slice().buffer);
  return mixDown(Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i)));
}

function cutTo(pcm: Int16Array<ArrayBuffer>): { pcm: Int16Array<ArrayBuffer>; cut: boolean } {
  const max = MAX_SOURCE_SECONDS * OPZ_SAMPLE_RATE;
  return pcm.length > max ? { pcm: pcm.slice(0, max), cut: true } : { pcm, cut: false };
}

/** Decode a dropped or picked file. Throws with a plain reason when the browser can't read it. */
export async function decodeSampleFile(file: File): Promise<DecodedSample> {
  const name = stemOf(file.name);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (isAiff(bytes)) {
    const aiff = decodeAiff(bytes);
    const native = aiff.sampleRate === OPZ_SAMPLE_RATE && aiff.channels.length === 1;
    if (native) {
      const pcm = toInt16(aiff.channels[0]!);
      // a pack keeps every frame its regions may point into
      return aiff.op1 !== null ? { name, pcm, pack: aiff, cut: false } : { name, pack: null, ...cutTo(pcm) };
    }
    const mono =
      aiff.sampleRate === OPZ_SAMPLE_RATE ? mixDown(aiff.channels) : await resample(aiff.channels, aiff.sampleRate);
    return { name, pack: null, ...cutTo(toInt16(mono)) };
  }
  let mono: Float32Array<ArrayBuffer>;
  try {
    mono = await browserDecode(bytes);
  } catch {
    throw new Error(`${file.name} isn't a sound this browser can read`);
  }
  return { name, pack: null, ...cutTo(toInt16(mono)) };
}
