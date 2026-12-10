/**
 * A drum key rendered as it plays: its part of the sound, reversed when it is, at the rate its pitch asks and with
 * its gain, as the audition plays it (an OfflineAudioContext), into 16-bit audio at 44,100 Hz. Louder than the
 * sound allows, it clips.
 */

import { type DrumKey, OPZ_SAMPLE_RATE, toInt16 } from "@zoon/core";
import { drumRate, sampleGain } from "./sample-audition.ts";

export type KeyRenderer = (
  pcm: Int16Array,
  key: Pick<DrumKey, "start" | "end" | "pitch" | "volume" | "reverse">,
) => Promise<Int16Array<ArrayBuffer>>;

export const renderDrumKey: KeyRenderer = async (pcm, key) => {
  const n = Math.max(1, key.end - key.start);
  const rate = drumRate(key.pitch);
  const ctx = new OfflineAudioContext(1, Math.max(1, Math.ceil(n / rate)), OPZ_SAMPLE_RATE);
  const buffer = ctx.createBuffer(1, n, OPZ_SAMPLE_RATE);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < n; i++) data[i] = (pcm[key.reverse ? key.end - 1 - i : key.start + i] ?? 0) / 32768;
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.playbackRate.value = rate;
  const gain = ctx.createGain();
  gain.gain.value = sampleGain(key.volume);
  src.connect(gain).connect(ctx.destination);
  src.start();
  return toInt16((await ctx.startRendering()).getChannelData(0));
};
