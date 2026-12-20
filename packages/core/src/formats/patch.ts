/**
 * `settings/patch.json`: writing it makes the OP-Z run PlugManager::importPatch. For each `auto_import` entry it
 * registers the engine, imports the plug unless one with the same id and an equal or newer version exists, and assigns
 * it to the listed tracks; zoon always sends `tracks: []` and places plugs with one slot-map write. A top-level
 * `plugs[]` entry is imported without a version check (used to send presets again).
 */

import {
  ENGINE_NAME_RE,
  type EngineBundle,
  genomeProblem,
  isSamplePlugId,
  MAX_SAFE_SLOT,
  PLUG_IDS,
  type Preset,
  SAMPLE_PLUG_IDS,
} from "../engine/index.ts";
import { NOTHING_CHANGED, OpzRefusedError } from "../errors.ts";
import { deviceJson } from "../json.ts";
import type { DevicePlug, PlugsFile } from "./settings.ts";
import { isZoonPlugId, isZoonSamplePlug, slotClash, TE_ENGINES } from "./settings.ts";

export const PATCH = "settings/patch.json";
/** Memory slots zoon may use: 1–255 (0 catches definitions without a slot). */
export const MEMORY_SLOT_MIN = 1;
export const MEMORY_SLOT_MAX = MAX_SAFE_SLOT;
export const PRESET_NAME_MAX = 11;

/** A preset with the keys PlugManager's readPresetSettings reads. */
export interface DevicePreset {
  slot: number;
  index: number;
  name: string;
  defaultOctave: number;
  values: number[];
}

export function enginePath(name: string): string {
  return `engines/${name}.engine`;
}

function isInt(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v);
}

/** Why these presets can't be sent (empty: fine). */
export function presetProblems(presets: readonly Preset[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  presets.forEach((p, n) => {
    const label = typeof p.name === "string" && p.name ? `"${p.name}"` : `#${n + 1}`;
    if (!Array.isArray(p.values) || p.values.length !== 18 || !p.values.every((v) => isInt(v) && v >= 0 && v <= 255)) {
      out.push(`preset ${label} needs 18 values from 0 to 255`);
    }
    if (!isInt(p.slot) || p.slot < 0 || p.slot > 3) out.push(`preset ${label}: slot must be 0..3`);
    if (!isInt(p.index) || p.index < 0 || p.index > 13) out.push(`preset ${label}: index must be 0..13`);
    if (typeof p.name !== "string") out.push(`preset #${n + 1} has no name`);
    const octave = p.default_octave ?? -1;
    if (!isInt(octave) || octave < -4 || octave > 4) out.push(`preset ${label}: default octave must be -4..4`);
    const key = `${p.slot}/${p.index}`;
    if (seen.has(key)) out.push(`two presets at slot ${p.slot} index ${p.index}`);
    seen.add(key);
  });
  return out;
}

export function devicePresets(presets: readonly Preset[]): DevicePreset[] {
  const problems = presetProblems(presets);
  if (problems.length)
    throw new OpzRefusedError(`The presets can't be sent: ${problems.join("; ")}. ${NOTHING_CHANGED}`);
  return presets.map((p) => ({
    slot: p.slot,
    index: p.index,
    name: [...p.name].slice(0, PRESET_NAME_MAX).join(""),
    defaultOctave: p.default_octave ?? -1,
    values: [...p.values],
  }));
}

/** Why a bundle must not be installed (empty: fine). Device state is checked by `Opz.install`. */
export function bundleProblems(bundle: EngineBundle): string[] {
  const m = bundle.manifest;
  const out: string[] = [];
  const label = typeof m.name === "string" ? m.name : "this engine";
  if (typeof m.name !== "string" || !ENGINE_NAME_RE.test(m.name)) out.push(`"${label}" is not a valid engine name`);
  else if (TE_ENGINES.has(m.name)) out.push(`"${m.name}" is a teenage engineering engine name`);
  const plug = m.plug;
  if (!plug || !isInt(plug.id) || !isZoonPlugId(plug.id)) {
    out.push(`${label}: plug id ${plug?.id} is outside zoon's range (${PLUG_IDS.first}–${PLUG_IDS.last})`);
  } else if (isSamplePlugId(plug.id)) {
    out.push(`${label}: plug id ${plug.id} is a sample plug's (${SAMPLE_PLUG_IDS.first}–${SAMPLE_PLUG_IDS.last})`);
  }
  if (!plug || !isInt(plug.version) || plug.version < 1 || plug.version >= 128) {
    out.push(`${label}: plug version must be 1..127 (the OP-Z keeps one byte)`);
  }
  if (plug && (!isInt(plug.flags) || plug.flags < 0 || plug.flags > 255 || plug.flags & 0x02)) {
    out.push(`${label}: plug flags must be one byte without the user-sample flag 2`);
  }
  if (plug && (!isInt(plug.trackmask) || plug.trackmask < 0 || plug.trackmask > 0xfff)) {
    out.push(`${label}: trackmask must name tracks 0..11`);
  }
  if (!isInt(m.memoryslot) || m.memoryslot < MEMORY_SLOT_MIN || m.memoryslot > MEMORY_SLOT_MAX) {
    out.push(`${label}: memory slot ${m.memoryslot} is outside ${MEMORY_SLOT_MIN}..${MEMORY_SLOT_MAX}`);
  }
  if (!isInt(m.engine_version) || m.engine_version < 1) out.push(`${label}: engine version must be 1 or more`);
  if (!(bundle.engine instanceof Uint8Array) || bundle.engine.length === 0)
    out.push(`${label}: the engine file is empty`);
  else if (m.genome) {
    const p = genomeProblem(bundle.engine, true);
    if (p) out.push(`${label}: ${p}`);
  }
  out.push(...presetProblems(bundle.presets).map((p) => `${label}: ${p}`));
  return out;
}

/**
 * Why `bundle` must not be installed on a device holding `plugs` (empty: fine): its memory slot used by another
 * engine, its plug id taken by another engine, or its engine file already used by another plug (another project's
 * engine of the same name) than its own and its sample plugs.
 */
export function deviceInstallProblems(bundle: EngineBundle, plugs: PlugsFile): string[] {
  const m = bundle.manifest;
  const path = enginePath(m.name);
  const out: string[] = [];
  const clash = slotClash(plugs, m.memoryslot, path);
  if (clash) out.push(`${m.name} needs memory slot ${m.memoryslot}, which ${clash.path} uses on your OP-Z`);
  const plug = plugs.plugs.find((p) => p.id === m.plug.id);
  if (plug && plug.engine !== path) out.push(`${m.name}'s plug id ${m.plug.id} belongs to ${plug.engine} on your OP-Z`);
  const other = plugs.plugs.find((p) => p.engine === path && p.id !== m.plug.id && !isZoonSamplePlug(p));
  if (other) out.push(`${path} on your OP-Z belongs to another plug (${other.id})`);
  return out;
}

export interface PatchOptions {
  /** Extra top-level key so an identical patch.json is still downloaded (the OP-Z skips a file with the same CRC). */
  nonce?: number;
}

/** settings/patch.json installing `bundles`: engine definitions and plug records, no track assignment. */
export function buildPatch(bundles: readonly EngineBundle[], options: PatchOptions = {}): Uint8Array {
  const problems = bundles.flatMap(bundleProblems);
  if (problems.length) throw new OpzRefusedError(`Can't install: ${problems.join("; ")}. ${NOTHING_CHANGED}`);
  const doc: Record<string, unknown> = {
    auto_import: bundles.map((b) => {
      const m = b.manifest;
      const path = enginePath(m.name);
      return {
        engine: { path, memoryslot: m.memoryslot, version: m.engine_version },
        plug: {
          id: m.plug.id,
          version: m.plug.version,
          name: m.plug.name || m.name,
          engine: path,
          samples: "",
          trackmask: m.plug.trackmask,
          flags: m.plug.flags,
          parameter_names: [...m.plug.parameter_names],
          presets: devicePresets(b.presets),
        },
        tracks: [],
      };
    }),
  };
  if (options.nonce !== undefined) doc.nonce = options.nonce;
  return deviceJson(doc);
}

/**
 * settings/patch.json that only sends presets again (top-level `plugs[]`, no version check, no engine or slot
 * change). It repeats the installed plug's engine, samples, flags and version, which the import overwrites.
 */
export function buildPresetsPush(
  entries: readonly { plug: DevicePlug; presets: readonly Preset[] }[],
  options: PatchOptions = {},
): Uint8Array {
  const doc: Record<string, unknown> = {
    plugs: entries.map(({ plug, presets }) => {
      if (!isZoonPlugId(plug.id)) {
        throw new OpzRefusedError(
          `Plug ${plug.id} is not a zoon plug; its presets are not ours to send. ${NOTHING_CHANGED}`,
        );
      }
      return {
        id: plug.id,
        version: plug.version,
        engine: plug.engine,
        samples: plug.samples,
        flags: plug.flags,
        presets: devicePresets(presets),
      };
    }),
  };
  if (options.nonce !== undefined) doc.nonce = options.nonce;
  return deviceJson(doc);
}
