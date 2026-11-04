/**
 * The op-zoo engine manifest (`engines/<name>/plug.json`) and the bundle the app installs.
 * Shared contract between the dev CLI (writes it), the catalog build (embeds it) and the installer (reads it).
 */

export type EngineKind = "synth" | "drum" | "fx";

/** Plug id ranges owned by op-zoo (op-free uses 60900–61499, TE stays below 200). */
export const PLUG_IDS = {
  released: { first: 62000, last: 62899 },
  test: { first: 62900, last: 62999 },
} as const;

/** Track masks: bit n = track n. The device does not read it; op-zoo uses it to offer an engine on a track. */
export const TRACKMASK = {
  drums: 0x00f,
  synths: 0x0f0,
  fx: 0x300,
  tape: 0x400,
  master: 0x800,
} as const;

export interface PlugRecord {
  /** 62000–62899 released, 62900–62999 test. */
  id: number;
  /** Re-imported by the OP-Z only when it increases. One byte on the device: keep below 128. */
  version: number;
  name: string;
  trackmask: number;
  /** One byte. 0x01 insert-type FX, 0x04 engine filters itself, 0x08/0x10 P1/P2 bipolar, 0x20 FX ducks dry by send². Never 0x02. */
  flags: number;
  parameter_names: [string, string];
}

/**
 * A hidden "tweak" parameter: an engine constant tuned live in the workbench (dev/bench). On the device and in
 * opzsim `opz_tweak(OPZ_TWEAK_<NAME>)` compiles to `default` (dev/sdk/include/opz_tweak.h). Integers only.
 */
export interface TweakDef {
  /** C identifier part: lowercase letters, digits and `_` (`voices` → `OPZ_TWEAK_VOICES`). */
  name: string;
  default: number;
  min: number;
  max: number;
  /** Slider step, default 1. */
  step?: number;
  /** Shown after the value (`cents`, `%`, `Hz`…). */
  unit?: string;
  /** Names of the values min…max (one per value), for choices such as `["free", "reset"]`. */
  labels?: string[];
  /** One line shown as the slider's hint. */
  description?: string;
}

/** At most this many tweaks per engine (the size of the workbench's live table). */
export const MAX_TWEAKS = 32;
export const TWEAK_NAME_RE = /^[a-z][a-z0-9_]{0,23}$/;

export interface EngineManifest {
  /** Engine name: lowercase letters, digits and `_`. The device file is `engines/<name>.engine`. */
  name: string;
  kind: EngineKind;
  /** One line for the catalog. */
  summary: string;
  /** Fixed address window the engine is linked for (dev/sdk/memory-slots.md). Never shared with another engine. */
  memoryslot: number;
  /** Bump with every binary change, together with `plug.version`. */
  engine_version: number;
  plug: PlugRecord;
  /** Presets file next to the manifest, usually `presets.json`. */
  presets: string;
  /** FX only: offered on the tape track (experimental, research/routing.md §4). */
  tape?: boolean;
  /** Never offered for a real OP-Z (crashed or froze one); allowed on the demo device. */
  caution?: string;
  /** Hidden parameters tuned in the workbench; constants on the device. */
  tweaks?: TweakDef[];
}

export interface Preset {
  /** Synth track the preset is for: 0 bass, 1 lead, 2 arp, 3 chord. Drums and FX use slot 0. */
  slot: number;
  /** 0–13; index 0 is applied when a track switches to the plug. */
  index: number;
  /** 11 characters kept by the device. */
  name: string;
  /** −4…4, default −1. */
  default_octave?: number;
  /** The 18 parameter bytes (P1, P2, attack, decay, sustain, release, FX1, FX2, filter, resonance, pan, level, portamento, LFO depth, speed, target, shape, note style). */
  values: number[];
}

/** Everything needed to install one engine. */
export interface EngineBundle {
  manifest: EngineManifest;
  presets: Preset[];
  /** The built `.engine` (LDR stream). */
  engine: Uint8Array;
}

/** One entry of the app's embedded catalog (generated at build time from `engines/`). */
export interface CatalogEntry {
  manifest: EngineManifest;
  presets: Preset[];
  /** Base64 of the built `.engine`. */
  engine: string;
  /** SHA-256 (hex) of the built `.engine`. */
  sha256: string;
  /** Longer description (first paragraph of the engine README). */
  description?: string;
}

export const ENGINE_NAME_RE = /^[a-z][a-z0-9_]{1,23}$/;
