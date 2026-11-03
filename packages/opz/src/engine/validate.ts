/**
 * Validation of the engine manifest (`plug.json`) and presets (`presets.json`) against the shared contract in
 * manifest.ts. Used by the dev CLI (`opz catalog`, `opz check`) and by the app before an install.
 */

import { type EngineKind, type EngineManifest, PLUG_IDS, type Preset, TRACKMASK } from "./manifest.ts";
import { engineNameProblem } from "./names.ts";
import { slotProblem } from "./slots.ts";

export interface Validation {
  errors: string[];
  warnings: string[];
}

export interface ManifestOptions {
  /** Require a released plug id (62000–62899) instead of accepting test ids too. */
  release?: boolean;
}

const KINDS: readonly EngineKind[] = ["synth", "drum", "fx"];
const MANIFEST_KEYS = ["name", "kind", "summary", "memoryslot", "engine_version", "plug", "presets", "tape", "caution"];
const PLUG_KEYS = ["id", "version", "name", "trackmask", "flags", "parameter_names"];
const PRESET_KEYS = ["slot", "index", "name", "default_octave", "values"];

/** Track bits a plug of each kind may carry. */
export const KIND_TRACKS: Readonly<Record<EngineKind, number>> = {
  synth: TRACKMASK.synths,
  drum: TRACKMASK.drums,
  fx: TRACKMASK.fx | TRACKMASK.tape | TRACKMASK.master,
};

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isInt = (x: unknown, lo: number, hi: number): x is number =>
  Number.isInteger(x) && (x as number) >= lo && (x as number) <= hi;

/** Checks a parsed `plug.json`. */
export function validateManifest(m: unknown, opts: ManifestOptions = {}): Validation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isObject(m)) return { errors: ["plug.json must be a JSON object"], warnings };
  for (const k of Object.keys(m)) if (!MANIFEST_KEYS.includes(k)) warnings.push(`unknown field "${k}"`);

  if (typeof m.name !== "string") errors.push("name: missing");
  else {
    const p = engineNameProblem(m.name);
    if (p) errors.push(`name: ${p}`);
  }
  const kind = m.kind as EngineKind;
  if (!KINDS.includes(kind)) errors.push(`kind: must be one of ${KINDS.join(", ")}`);
  if (typeof m.summary !== "string" || !m.summary.trim()) errors.push("summary: one line for the catalog is required");
  else if (m.summary.length > 120) warnings.push("summary: longer than 120 characters");
  if (!Number.isInteger(m.memoryslot)) errors.push("memoryslot: must be an integer");
  else {
    const p = slotProblem(m.memoryslot as number);
    if (p) errors.push(`memoryslot: ${p}`);
  }
  if (!isInt(m.engine_version, 1, 127)) errors.push("engine_version: an integer 1–127 (one byte on the device)");
  if (typeof m.presets !== "string" || !m.presets)
    errors.push('presets: the presets file name, usually "presets.json"');
  if (m.tape !== undefined && typeof m.tape !== "boolean") errors.push("tape: true or absent");
  if (m.tape === true && kind !== "fx") errors.push("tape: only effects can be offered on the tape track");
  if (m.caution !== undefined && typeof m.caution !== "string") errors.push("caution: a string or absent");

  const plug = m.plug;
  if (!isObject(plug)) {
    errors.push("plug: missing");
    return { errors, warnings };
  }
  for (const k of Object.keys(plug)) if (!PLUG_KEYS.includes(k)) warnings.push(`unknown field "plug.${k}"`);
  const { released, test } = PLUG_IDS;
  if (!Number.isInteger(plug.id)) errors.push("plug.id: must be an integer");
  else if (opts.release && !isInt(plug.id, released.first, released.last)) {
    errors.push(
      isInt(plug.id, test.first, test.last)
        ? `plug.id: ${plug.id} is a test id; a released engine needs one in ${released.first}–${released.last}`
        : `plug.id: ${plug.id} is outside op-zoo's released range ${released.first}–${released.last}`,
    );
  } else if (!isInt(plug.id, released.first, test.last)) {
    errors.push(`plug.id: ${plug.id} is outside op-zoo's range ${released.first}–${test.last}`);
  }
  if (!isInt(plug.version, 1, 127)) errors.push("plug.version: an integer 1–127 (one byte on the device)");
  if (typeof plug.name !== "string" || !plug.name) errors.push("plug.name: missing");
  if (!isInt(plug.trackmask, 1, 0xfff)) errors.push("plug.trackmask: an integer 1–0xfff (bit n = track n)");
  else if (KINDS.includes(kind)) {
    const mask = plug.trackmask as number;
    if (mask & ~KIND_TRACKS[kind]) {
      errors.push(`plug.trackmask: 0x${mask.toString(16)} has tracks a ${kind} engine can't play on`);
    }
    if (mask & TRACKMASK.tape && m.tape !== true) errors.push('plug.trackmask: the tape bit needs "tape": true');
    if (mask & TRACKMASK.master) {
      warnings.push("plug.trackmask: master passes out = NULL to renderFX; the engine must process in place");
    }
  }
  if (!isInt(plug.flags, 0, 255)) errors.push("plug.flags: an integer 0–255 (one byte on the device)");
  else {
    if (plug.flags & 0x02) errors.push("plug.flags: never set 0x02 (marks a user sample plug the OS may delete)");
    if (plug.flags & 0x21 && kind !== "fx") warnings.push("plug.flags: 0x01 and 0x20 only mean something for effects");
    if (plug.flags & 0xc0) warnings.push("plug.flags: bits 0x40 and 0x80 are unused");
  }
  const names = plug.parameter_names;
  if (!Array.isArray(names) || names.length !== 2 || names.some((n) => typeof n !== "string" || !n)) {
    errors.push("plug.parameter_names: two non-empty strings (P1, P2)");
  } else if (names.some((n: string) => n.length > 12)) {
    warnings.push("plug.parameter_names: longer than 12 characters");
  }
  return { errors, warnings };
}

/** Checks a parsed `presets.json` for an engine of `kind`. */
export function validatePresets(presets: unknown, kind?: EngineKind): Validation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!Array.isArray(presets)) return { errors: ["presets must be a JSON array"], warnings };
  if (presets.length === 0)
    errors.push("at least one preset is needed (slot 0, index 0 is the sound a track starts with)");
  if (presets.length > 56) errors.push(`${presets.length} presets: the device keeps at most 56 (4 slots × 14)`);
  const seen = new Set<string>();
  presets.forEach((p: unknown, i) => {
    const at = `presets[${i}]`;
    if (!isObject(p)) {
      errors.push(`${at}: must be an object`);
      return;
    }
    for (const k of Object.keys(p)) {
      if (!PRESET_KEYS.includes(k))
        warnings.push(`${at}: unknown field "${k}"${k === "defaultOctave" ? ' (use "default_octave")' : ""}`);
    }
    if (!isInt(p.slot, 0, 3)) errors.push(`${at}.slot: 0–3 (bass, lead, arp, chord)`);
    else if (kind && kind !== "synth" && p.slot !== 0) errors.push(`${at}.slot: ${kind} engines use slot 0 only`);
    if (!isInt(p.index, 0, 13)) errors.push(`${at}.index: 0–13`);
    else if (kind === "fx" && (p.index !== 0 || p.slot !== 0))
      warnings.push(`${at}: FX tracks only apply slot 0, index 0`);
    if (typeof p.name !== "string" || !p.name) errors.push(`${at}.name: missing`);
    else if (p.name.length > 11) warnings.push(`${at}.name: "${p.name}" is cut to 11 characters on the device`);
    if (p.default_octave !== undefined && !isInt(p.default_octave, -4, 4)) errors.push(`${at}.default_octave: −4…4`);
    if (!Array.isArray(p.values) || p.values.length !== 18 || p.values.some((v: unknown) => !isInt(v, 0, 255))) {
      errors.push(`${at}.values: 18 parameter bytes 0–255`);
    }
    const key = `${p.slot}/${p.index}`;
    if (seen.has(key)) errors.push(`${at}: slot ${p.slot} index ${p.index} appears twice`);
    seen.add(key);
  });
  if (presets.length && !seen.has("0/0")) warnings.push("no preset at slot 0, index 0 (what a track starts with)");
  return { errors, warnings };
}

/** Narrowing helpers for code that has validated first. */
export function asManifest(m: unknown): EngineManifest {
  return m as EngineManifest;
}

export function asPresets(p: unknown): Preset[] {
  return p as Preset[];
}
