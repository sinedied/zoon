/**
 * Engine presets (presets.json: 18 bytes each) as zoon plays them: which one a track starts with, writing the current
 * sound over one or as a new one, and the file's own formatting. Pure: no DOM, no files.
 */

import type { Preset } from "../engine/manifest.ts";
import { clampByte, defaultBytes, type EngineKind, migrateArpBytes, modelBytes, NUM_PARAMS, TRACK } from "./params.ts";

/** The preset slot of a track: synth tracks 0 bass … 3 chord, everything else 0. */
export function presetSlot(track: number): number {
  return track >= TRACK.bass && track <= TRACK.chord ? track - TRACK.bass : 0;
}

/** The presets offered on a track, index order. */
export function presetsFor(presets: readonly Preset[], kind: EngineKind, track: number): Preset[] {
  const slot = kind === "synth" ? presetSlot(track) : 0;
  return presets.filter((p) => p.slot === slot).sort((a, b) => a.index - b.index);
}

/**
 * What a track gets when it switches to the plug: slot/index 0 of its preset slot, else the defaults. On the arp track
 * a preset whose bytes 13–16 are the LFO page's defaults gets the arpeggiator's (presetBytes).
 */
export function startBytes(presets: readonly Preset[], kind: EngineKind, track: number): number[] {
  const p = presetsFor(presets, kind, track).find((x) => x.index === 0);
  if (p && p.values.length === NUM_PARAMS) return presetBytes(p.values, kind, track);
  return kind === "fx" ? modelBytes(track) : defaultBytes(kind === "synth" ? track : undefined);
}

/** A preset's bytes on a track: clamped, and on the synth arp track off the LFO page's defaults (migrateArpBytes). */
export function presetBytes(values: readonly number[], kind: EngineKind, track: number): number[] {
  const b = values.map(clampByte);
  return kind === "synth" && track === TRACK.arp ? migrateArpBytes(b) : b;
}

/** The device keeps 11 characters of a name and 14 presets per slot. */
export const PRESET_NAME_MAX = 11;
export const PRESETS_PER_SLOT = 14;

/** The preset slot an engine of a kind uses on a track: synth tracks 0–3, drums and effects 0. */
export function presetSlotFor(kind: EngineKind, track: number): number {
  return kind === "synth" ? presetSlot(track) : 0;
}

/** A name as the device keeps it: single spaces, at most 11 characters; empty when nothing is left. */
export function presetName(name: string): string {
  return name.replace(/\s+/g, " ").trim().slice(0, PRESET_NAME_MAX).trim();
}

/** The first free index (0–13) in a slot, or null when the slot holds 14. */
export function nextPresetIndex(presets: readonly Preset[], slot: number): number | null {
  const used = new Set(presets.filter((p) => p.slot === slot).map((p) => p.index));
  for (let i = 0; i < PRESETS_PER_SLOT; i++) if (!used.has(i)) return i;
  return null;
}

/**
 * The list with `p` written: over the preset at its slot and index (keeping the entry's place and any other fields),
 * or inserted before the first preset that sorts after it (slot, then index).
 */
export function writePreset(presets: readonly Preset[], p: Preset): Preset[] {
  const values = p.values.map(clampByte);
  const at = presets.findIndex((x) => x.slot === p.slot && x.index === p.index);
  if (at >= 0) return presets.map((x, i) => (i === at ? { ...x, ...p, values } : x));
  const after = presets.findIndex((x) => x.slot > p.slot || (x.slot === p.slot && x.index > p.index));
  const list = [...presets];
  list.splice(after < 0 ? list.length : after, 0, { ...p, values });
  return list;
}

const KEY_ORDER = ["slot", "index", "name", "default_octave", "values"];

/** One preset as the repository writes it: its keys in the usual order, the values on one line. */
export function presetJson(p: Preset, indent = ""): string {
  const entry = p as unknown as Record<string, unknown>;
  const keys = [...KEY_ORDER.filter((k) => k in entry), ...Object.keys(entry).filter((k) => !KEY_ORDER.includes(k))];
  const lines = keys
    .filter((k) => entry[k] !== undefined)
    .map((k) => {
      const v = entry[k];
      const text = k === "values" && Array.isArray(v) ? `[${v.join(", ")}]` : JSON.stringify(v);
      return `${indent}  ${JSON.stringify(k)}: ${text}`;
    });
  return `${indent}{\n${lines.join(",\n")}\n${indent}}`;
}

/** A whole presets.json, formatted like the repository's files (what writing it back and "export all" produce). */
export function presetsFileJson(presets: readonly Preset[]): string {
  return `[\n${presets.map((p) => presetJson(p, "  ")).join(",\n")}\n]\n`;
}
