/**
 * The zoon engine manifest (`engines/<name>/plug.json`) and the bundle the app installs.
 * Shared contract between the dev CLI (writes it), the catalog build (embeds it) and the installer (reads it).
 */

export type EngineKind = "synth" | "drum" | "fx";

/**
 * Plug ids owned by zoon. An engine keeps the id `opz new` gave it after it has been installed: the OP-Z
 * re-imports a plug in place only under its id (a new id is a second plug, and a plug can't be removed).
 * `opz new` hands them out from `next`; 62901 is the test engines' shared probe.
 */
export const PLUG_IDS = { first: 62000, last: 62999, next: 62900 } as const;

/**
 * The community engines' plug ids (sinedied/zoon-community), inside zoon's range: zoon's own engines never take one.
 * `opz new --community` hands them out from `first` up.
 */
export const COMMUNITY_PLUG_IDS = { first: 62500, last: 62899 } as const;

/** Whether a plug id is one of the community's (COMMUNITY_PLUG_IDS). */
export function isCommunityPlugId(id: number): boolean {
  return id >= COMMUNITY_PLUG_IDS.first && id <= COMMUNITY_PLUG_IDS.last;
}

/**
 * The sample plugs' ids, inside zoon's range: a zoon engine played with a sample the user picked, one plug per sample
 * (`Opz.installEngineSamples`). Never an engine's own id. 62999 is the test probe's.
 */
export const SAMPLE_PLUG_IDS = { first: 62950, last: 62999, probe: 62999 } as const;

/** Whether a plug id is a sample plug's (SAMPLE_PLUG_IDS). */
export function isSamplePlugId(id: number): boolean {
  return id >= SAMPLE_PLUG_IDS.first && id <= SAMPLE_PLUG_IDS.last;
}

/** A GitHub handle, what plug.json's `author` holds. */
export const AUTHOR_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

/** Track masks: bit n = track n. The device does not read it; zoon uses it to offer an engine on a track. */
export const TRACKMASK = {
  drums: 0x00f,
  synths: 0x0f0,
  fx: 0x300,
  tape: 0x400,
  master: 0x800,
} as const;

export interface PlugRecord {
  /** zoon's 62000–62999 (PLUG_IDS). Keep it after the engine has been installed. */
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
 * A hidden "tweak" parameter: an engine constant tuned live in the lab (packages/lab). On the device and in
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
  /** Display only: the value is shown divided by 10^decimals (`2200` with 1 reads `220.0`). 0–3. */
  decimals?: number;
  /** One line shown as the slider's hint. */
  description?: string;
}

/** At most this many tweaks per engine (the size of the lab's live table). */
export const MAX_TWEAKS = 32;

/**
 * The compiler flags plug.json's `cflags` may add to an engine's device build: GCC's Blackfin silicon-anomaly
 * workarounds (`-mcpu=bf592-none` turns them all off). `-mspecld-anomaly` keeps loads out of a conditional branch's
 * shadow (no speculative load through a register the branch's other side never meant as a pointer),
 * `-mcsync-anomaly` the same for CSYNC/SSYNC. Neither changes an engine's arithmetic.
 */
export const ENGINE_CFLAGS: readonly string[] = ["-mspecld-anomaly", "-mcsync-anomaly"];
export const TWEAK_NAME_RE = /^[a-z][a-z0-9_]{0,23}$/;

/** One column of an engine table: an integer per row, with the knob's range and how it reads (as a tweak). */
export type ColumnDef = Omit<TweakDef, "default">;

/**
 * A table of hidden integer parameters (plug.json "tables"): rows × typed columns, such as one sound per key. On the
 * device and in opzsim `opz_table(NAME, row, COLUMN)` reads constants (dev/sdk/include/opz_tweak.h); the lab
 * edits them live and saves them back here.
 */
export interface TableDef {
  /** C identifier part, as a tweak's (`kit` → `OPZ_TABLE_KIT`, column `hz` → `OPZ_COL_KIT_HZ`). */
  name: string;
  /** One line shown in the lab. */
  description?: string;
  /** "key": the lab shows the row of the last drum key played, (note − 53) mod 24 (rows past 24 from its menu).
   * Otherwise a row menu. */
  follow?: "key";
  /** One label per row. */
  rows: string[];
  columns: ColumnDef[];
  /** values[row][column], each within its column's min…max. */
  values: number[][];
}

/** Engine tables' limits: tables, columns and rows per table, cells per table and in all (the live table's size). */
export const TABLE_LIMITS = { tables: 4, columns: 32, rows: 128, cells: 1024, total: 2048 } as const;
/** Table names that would clash with the SDK's generated macros. */
export const RESERVED_TABLE_NAMES: readonly string[] = ["tweak", "table", "col"];

export interface EngineManifest {
  /** Engine name: lowercase letters, digits and `_`. The device file is `engines/<name>.engine`. */
  name: string;
  kind: EngineKind;
  /** One line for the catalog. */
  summary: string;
  /** Fixed address window the engine is linked for (dev/sdk/memory-slots.md). Never shared with another engine. */
  memoryslot: number;
  /** SDK snapshot for release verification only. Not an OP-Z version. */
  sdk_version?: number;
  /** Bump with every binary change, together with `plug.version`. */
  engine_version: number;
  plug: PlugRecord;
  /** Presets file next to the manifest, usually `presets.json`. */
  presets: string;
  /** FX only: offered on the tape track (proven on hardware). */
  tape?: boolean;
  /**
   * Tape effects only: the tape's 16 steps zoon starts with (the lab's grid, the app's player): each a tape key, 0–23
   * (F to E twice, as the key map), or null for an empty step; fewer than 16 leave the rest empty. Never on the device.
   */
  pattern?: Array<number | null>;
  /**
   * FX only: offered on master slots 2–10 (proven on hardware). The OS calls `renderFX` there with `out` NULL: the
   * engine processes `in` in place (dev/docs/host.md § Master). Needs trackmask bit 0x800.
   */
  master?: boolean;
  /** Never offered for a real OP-Z (crashed or froze one); allowed on the demo device. */
  caution?: string;
  /** Hidden parameters tuned in the lab; constants on the device. */
  tweaks?: TweakDef[];
  /** Hidden parameter tables (rows × columns) edited in the lab; constants on the device. */
  tables?: TableDef[];
  /** The engine's entry on the app's engines page. Required for release. */
  doc?: EngineDoc;
  /** Extra flags for the device build, from ENGINE_CFLAGS (never the host's or the lab's builds). */
  cflags?: string[];
  /**
   * A genome engine (dev/sdk/include/opz_genome.h): its `.engine` carries a genome block the install fills with the
   * OP-Z's own genome (a hash of its serial number), so each unit plays its own sound.
   */
  genome?: boolean;
  /** Who made it: a GitHub handle (AUTHOR_RE). Required for a community engine's release, shown as "by @author". */
  author?: string;
}

/**
 * The knobs a doc may describe besides P1 and P2, by opzsim's names (dev/sim/README.md). Each sits on one of the
 * OP-Z's pages of four dials: sound (P1, P2, filter, resonance), envelope (attack, decay, sustain, release), LFO
 * (depth, speed, target, shape) and mix (FX1, FX2, pan, level); note style and portamento on the blue and red dials
 * turned while track is held.
 */
export const DOC_KNOBS = [
  "filter",
  "resonance",
  "attack",
  "decay",
  "sustain",
  "release",
  "lfo_depth",
  "lfo_speed",
  "lfo_target",
  "lfo_shape",
  "fx1",
  "fx2",
  "pan",
  "level",
  "portamento",
  "note_style",
] as const;
export type DocKnob = (typeof DOC_KNOBS)[number];

/** A stretch of a knob's 0–255 travel, from the previous zone's `to` + 1 (0 for the first) up to `to`. */
export interface DocZone {
  to: number;
  name: string;
}

/** What one knob does on this engine. */
export interface DocParam {
  /** The knob's name on this engine (P1/P2: `plug.parameter_names`; other knobs: the OP-Z's name when absent). */
  name?: string;
  /** One line. */
  text: string;
  /** For a knob whose travel is split (supasaw's P1: detune, then drive): its zones, in order, the last up to 255. */
  zones?: DocZone[];
}

/** What the 24 keys do on this engine, F to E twice. */
export interface DocKeys {
  /** What they set, named as a knob would be ("delay time"). */
  name: string;
  /** One line. */
  text: string;
  /**
   * Their names: the name of a table whose rows name them, or the 24 names themselves (keys that no table drives:
   * rebound's FX timing); default: the table with `"follow": "key"`.
   */
  names?: string | string[];
}

/**
 * A page at the end of the engine's entry, its title folding it until pressed: what the one-line rows can't hold
 * (each key's P1 and P2 on an engine whose keys play different effects). A paragraph, a table, or both.
 */
export interface DocNote {
  /** The page's title, on its fold. */
  title: string;
  /** One paragraph, before the table. */
  text?: string;
  /** The table's headers; one naming a knob ("p1", "p2", "level"…) shows its dial. */
  columns?: string[];
  /** The table's rows, a cell per column ("" for none). */
  rows?: string[][];
  /** The rows are the 24 keys, F to E twice: each shows its key's name from the key map before its cells. */
  keys?: boolean;
}

/**
 * plug.json "doc": the engine's entry on the app's engines page, modelled on TE's OP-Z reference: a type line, P1 and
 * P2, the knobs that differ from the OS default, a key map from the key table, and notes.
 */
export interface EngineDoc {
  /** TE's type line: two to four lowercase words ("seven-saw supersaw"). */
  type: string;
  /** `false`: the engine doesn't use the knob (push's P2 is the OS's master drive): an empty dial on the page. */
  p1: DocParam | false;
  p2: DocParam | false;
  /** Only the knobs that do something else than on TE's engines (supasaw's pan is the stereo width). */
  knobs?: Partial<Record<DocKnob, DocParam>>;
  /** The key map; `false`: none. Without it, an engine whose key table follows the key fails validation. */
  keys?: DocKeys | false;
  /** Pages under the knobs and keys, each folded until its title is pressed. */
  notes?: DocNote[];
}

/**
 * The engine's group on the engines page and in the status table: an effect for the tape track alone is "tape fx",
 * one for the master track alone "master fx".
 */
export type EngineGroup = "synth" | "drum" | "fx" | "tape fx" | "master fx";

export function engineGroup(m: Pick<EngineManifest, "kind" | "tape" | "master" | "plug">): EngineGroup {
  if (m.kind !== "fx") return m.kind;
  if (m.master === true && (m.plug.trackmask & (TRACKMASK.fx | TRACKMASK.tape)) === 0) return "master fx";
  return m.tape === true && (m.plug.trackmask & TRACKMASK.fx) === 0 ? "tape fx" : "fx";
}

/**
 * The names of a doc's 24 keys: its own list, else the rows of the table it names, else of the table that follows the
 * key; null when there is none or it doesn't name 24 keys.
 */
export function docKeyNames(m: Pick<EngineManifest, "doc" | "tables">): string[] | null {
  const keys = m.doc?.keys;
  if (keys === false) return null;
  const names = keys?.names;
  const tables = m.tables ?? [];
  const rows = Array.isArray(names)
    ? names
    : (typeof names === "string" ? tables.find((t) => t.name === names) : tables.find((t) => t.follow === "key"))?.rows;
  return rows?.length === 24 ? rows : null;
}

/** An engine's state (engines/README.md § Status): early work, tried on an OP-Z, or in the app's catalog. */
export const ENGINE_STATUSES = ["in development", "experimental", "released"] as const;
export type EngineStatus = (typeof ENGINE_STATUSES)[number];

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
  /** The engine's `icon.svg` (square, one colour: drawn as a mask in the ink colour). */
  icon?: string;
  /** Its row in the status table of engines/README.md. */
  status?: EngineStatus;
  /** That row's place in the table: the engines page lists each group in this order. */
  order?: number;
  /** A community engine (sinedied/zoon-community): the app lists it apart, and only when community engines are shown. */
  community?: true;
  /** Dev server only: the engine's version ("v13"), or the test engine a build comes from ("test engine host_probe"). */
  label?: string;
  /**
   * Base64 of the engine linked with zoon's model of the OP-Z host as WebAssembly (`dist/<name>.wasm`, opz wasm
   * --dist): what the engines page plays when you try the engine.
   */
  wasm?: string;
  /** The synth an effect's module plays into it (its lead source, websim's ws_source), by name: "supasaw". */
  wasmSource?: string;
}

export const ENGINE_NAME_RE = /^[a-z][a-z0-9_]{1,23}$/;
