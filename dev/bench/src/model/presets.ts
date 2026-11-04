/** Engine presets (presets.json: 18 bytes each) in the workbench: which one a track starts with, copy and paste. */

import type { Preset } from "@op-zoo/opz";
import { clampByte, defaultBytes, defaultFxBytes, type EngineKind, NUM_PARAMS, TRACK } from "./params.ts";

/** The preset slot of a track: synth tracks 0 bass … 3 chord, everything else 0. */
export function presetSlot(track: number): number {
  return track >= TRACK.bass && track <= TRACK.chord ? track - TRACK.bass : 0;
}

/** The presets offered on a track, index order. */
export function presetsFor(presets: readonly Preset[], kind: EngineKind, track: number): Preset[] {
  const slot = kind === "synth" ? presetSlot(track) : 0;
  return presets.filter((p) => p.slot === slot).sort((a, b) => a.index - b.index);
}

/** What a track gets when it switches to the plug: slot/index 0 of its preset slot, else the defaults. */
export function startBytes(presets: readonly Preset[], kind: EngineKind, track: number): number[] {
  const p = presetsFor(presets, kind, track).find((x) => x.index === 0);
  if (p && p.values.length === NUM_PARAMS) return p.values.map(clampByte);
  return kind === "fx" ? defaultFxBytes() : defaultBytes();
}

/** One preset in presets.json's format (one line of values, as the repository writes them). */
export function presetJson(p: Preset): string {
  const lines = [
    "{",
    `  "slot": ${p.slot},`,
    `  "index": ${p.index},`,
    `  "name": ${JSON.stringify(p.name)},`,
    ...(p.default_octave === undefined ? [] : [`  "default_octave": ${p.default_octave},`]),
    `  "values": [${p.values.map(clampByte).join(", ")}]`,
    "}",
  ];
  return lines.join("\n");
}

/**
 * Bytes from pasted text: a preset object, a presets.json array (its first entry), a bare array of 18 numbers, or 18
 * numbers separated by spaces or commas. Null when it isn't one of those.
 */
export function parseBytes(text: string): number[] | null {
  const t = text.trim();
  if (!t) return null;
  let value: unknown;
  try {
    value = JSON.parse(t);
  } catch {
    value = t.split(/[\s,]+/).map(Number);
  }
  if (Array.isArray(value) && value.length && typeof value[0] === "object") value = value[0];
  if (value && typeof value === "object" && !Array.isArray(value)) value = (value as { values?: unknown }).values;
  if (!Array.isArray(value) || value.length !== NUM_PARAMS) return null;
  if (value.some((v) => typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 255)) return null;
  return value as number[];
}
