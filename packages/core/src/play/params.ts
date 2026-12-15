/**
 * The 18 parameter bytes of an OP-Z track (dev/docs/content.md § presets), how zoon shows them (the lab, the app's
 * player), and the OP-Z's MIDI CCs for its 16 encoders. Pure data and functions: no DOM.
 */

export const NUM_PARAMS = 18;

/** Indices, in preset/`params` order. */
export const P = {
  p1: 0,
  p2: 1,
  attack: 2,
  decay: 3,
  sustain: 4,
  release: 5,
  fx1: 6,
  fx2: 7,
  filter: 8,
  resonance: 9,
  pan: 10,
  level: 11,
  portamento: 12,
  lfoDepth: 13,
  lfoSpeed: 14,
  lfoTarget: 15,
  lfoShape: 16,
  noteStyle: 17,
} as const;

/** Names opzsim scenarios use (`param NAME VALUE`), in index order. */
export const PARAM_KEYS = [
  "p1",
  "p2",
  "attack",
  "decay",
  "sustain",
  "release",
  "fx1",
  "fx2",
  "filter",
  "resonance",
  "pan",
  "level",
  "portamento",
  "lfo_depth",
  "lfo_speed",
  "lfo_target",
  "lfo_shape",
  "note_style",
] as const;

export const TRACK_NAMES = [
  "kick",
  "snare",
  "perc",
  "sample",
  "bass",
  "lead",
  "arp",
  "chord",
  "fx1",
  "fx2",
  "tape",
  "master",
] as const;
export const TRACK = { bass: 4, lead: 5, arp: 6, chord: 7, fx1: 8, fx2: 9, tape: 10, master: 11 } as const;

/** Voices per instrument track in zoon's host model (dev/sim/src/host.c). */
export const TRACK_VOICES = [2, 2, 2, 2, 2, 3, 2, 4] as const;

export type EngineKind = "synth" | "drum" | "fx";

/**
 * The tracks an engine of a kind plays on in the lab; an effect's from its trackmask: FX1 (0x100), FX2 (0x200),
 * tape (0x400), master (0x800, in place on the main mix), FX1 and FX2 when it names none of them.
 */
export function tracksFor(kind: EngineKind, trackmask = 0): number[] {
  if (kind === "drum") return [0, 1, 2, 3];
  if (kind !== "fx") return [4, 5, 6, 7];
  const fx = [TRACK.fx1, TRACK.fx2, TRACK.tape, TRACK.master].filter((t) => trackmask & (1 << t));
  return fx.length ? fx : [TRACK.fx1, TRACK.fx2];
}

export function defaultTrack(kind: EngineKind, trackmask = 0): number {
  return tracksFor(kind, trackmask)[kind === "synth" ? 1 : 0]!;
}

/*
 * The LFO's bytes as OS 1.2.45 reads them (dev/docs/host.md § LFO). TE's "no LFO": depth 128, speed 100, target 255,
 * shape 0 (the lab's defaults).
 */

/** Byte 15, eight zones of 32: P1, P2, filter, resonance, attack, pitch (vibrato), pan, level. */
export const LFO_TARGETS = ["p1", "p2", "filter", "resonance", "attack", "pitch", "pan", "level"] as const;

export function lfoTarget(byte: number): (typeof LFO_TARGETS)[number] {
  return LFO_TARGETS[clampByte(byte) >> 5]!;
}

export type LfoMode = "free" | "note" | "one-shot";

export interface LfoShape {
  name: string;
  /** free-running, restarted at every note, or a one-shot from every note */
  mode: LfoMode;
  from: number;
  to: number;
}

/**
 * Byte 16, TE's names (dev/docs/host.md § LFO), index `((word >> 16)·6) >> 14`: free-running 0–127; the same waves
 * restarted at every note 128–233 (sine there is "bell"; ↻ in the readout); saw (single), one ramp down from every
 * note, 234–255.
 */
export const LFO_SHAPES: readonly LfoShape[] = [
  { name: "sine", mode: "free", from: 0, to: 21 },
  { name: "triangle", mode: "free", from: 22, to: 42 },
  { name: "square", mode: "free", from: 43, to: 63 },
  { name: "saw", mode: "free", from: 64, to: 85 },
  { name: "random", mode: "free", from: 86, to: 106 },
  { name: "gyro", mode: "free", from: 107, to: 127 },
  { name: "bell", mode: "note", from: 128, to: 148 },
  { name: "triangle", mode: "note", from: 149, to: 170 },
  { name: "square", mode: "note", from: 171, to: 191 },
  { name: "saw", mode: "note", from: 192, to: 212 },
  { name: "random", mode: "note", from: 213, to: 233 },
  { name: "saw (single)", mode: "one-shot", from: 234, to: 255 },
];

export function lfoShape(byte: number): LfoShape {
  const b = clampByte(byte);
  return LFO_SHAPES.find((s) => b >= s.from && b <= s.to)!;
}

export function formatLfoShape(byte: number): string {
  const s = lfoShape(byte);
  return s.mode === "note" ? `${s.name} ↻` : s.name;
}

/**
 * Byte 13, bipolar: bytes 124–130 are off; above, `pos = 2·max(w − 0x41800000, 0)` (0.977 at 255); below,
 * `neg = 0x7C000000 − 2·min(w, 0x3E000000)` (0.969 at 0). The signed amount, −1..1.
 */
export function lfoDepth(byte: number): number {
  const w = paramWord(byte);
  if (w > 0x41800000) return (2 * (w - 0x41800000)) / 2 ** 31;
  if (w < 0x3e000000) return -(0x7c000000 - 2 * w) / 2 ** 31;
  return 0;
}

export function formatLfoDepth(byte: number): string {
  const d = lfoDepth(byte);
  if (!d) return "off";
  const v = Math.round(d * 100);
  return `${d > 0 ? "+" : "−"}${Math.abs(v)}%`;
}

const SYNC = ["1/64", "1/32", "1/16", "1/8", "1/4", "1/2", "1 bar", "2 bars"];

/**
 * Byte 14: 0–127 synced to the tempo, one cycle per 1/64 note … 2 bars in steps of 16 bytes; 128–255 free,
 * `2x⁴ + 100000` per block with x = (word − 0x3FFFFFFF) >> 23: byte − 128, except 128 at byte 255 (62 s per cycle at
 * 128, 5.4 Hz at 192, 80.9 Hz at 254, 86.1 Hz at 255).
 */
export function lfoSpeedHz(byte: number): number | null {
  const b = clampByte(byte);
  if (b < 128) return null;
  const x = (paramWord(b) - 0x3fffffff) >>> 23;
  return ((2 * x ** 4 + 100000) / 2 ** 32) * (44100 / 64);
}

export function formatLfoSpeed(byte: number): string {
  const b = clampByte(byte);
  const hz = lfoSpeedHz(b);
  if (hz === null) return SYNC[b >> 4]!;
  return hz < 1 ? `${(1 / hz).toFixed(hz < 0.1 ? 0 : 1)} s` : `${hz.toFixed(hz < 10 ? 1 : 0)} Hz`;
}

/** Which of `count` equal zones of 0–255 a byte falls in. */
export function zone(byte: number, count: number): number {
  return Math.min(count - 1, Math.floor((clampByte(byte) * count) / 256));
}

/** The byte in the middle of a zone (what choosing a named zone sets). */
export function zoneByte(index: number, count: number): number {
  return clampByte(Math.floor(((index + 0.5) * 256) / count));
}

export type NoteStyle = "poly" | "mono" | "legato";

/** Byte 17 on synth tracks: 0–85 poly, 86–170 mono, 171–255 legato. */
export function noteStyle(byte: number): NoteStyle {
  return byte >= 171 ? "legato" : byte >= 86 ? "mono" : "poly";
}

export const NOTE_STYLE_BYTES: Record<NoteStyle, number> = { poly: 0, mono: 128, legato: 255 };

export type DrumPlayMode = "retrig" | "mono" | "gate" | "loop";

const DRUM_PLAY_MODES: readonly DrumPlayMode[] = ["retrig", "mono", "gate", "loop"];

/**
 * Byte 17 on drum tracks, TE's play modes in its dial order, in four equal zones as the dial's LED shows them (the OS
 * lights it with `(4 × byte) >> 8` on tracks 0–3, `0x801252c8`; the dial turns through the bytes): retrig, mono (the
 * OS's voicing: 64–127), gate and loop (the engine's: it reads the byte).
 */
export function drumPlayMode(byte: number): DrumPlayMode {
  return DRUM_PLAY_MODES[zone(byte, 4)]!;
}

/** The drum play mode as a detented knob: each mode sets its zone's first byte (retrig 0, as the presets). */
export const DRUM_PLAY_MODE: EnumParam = {
  options: DRUM_PLAY_MODES,
  index: (b) => zone(b, 4),
  byte: (i) => Math.max(0, Math.min(3, Math.round(i))) * 64,
};

/**
 * Byte 17 on the tape track: its dial's three modes in thirds, as its LED shows them (the OS lights it with
 * `(3 × byte) >> 8` on every track but the drums, `0x801252c8`; the synths' note-style thresholds: 0–85 retrig, 86–170
 * mono, 171–255 gate; heard on a device), not the drums' quarters: the tape has no loop.
 */
export const TAPE_PLAY_MODE: EnumParam = {
  options: DRUM_PLAY_MODES.slice(0, 3),
  index: (b) => (b >= 171 ? 2 : b >= 86 ? 1 : 0),
  byte: (i) => [0, 128, 255][Math.max(0, Math.min(2, Math.round(i)))]!,
};

/**
 * A byte read as named zones, turned on a detented knob: the knob's index is the zone, turning sets the zone's byte.
 */
export interface EnumParam {
  options: readonly string[];
  index(byte: number): number;
  byte(index: number): number;
}

const NOTE_STYLES: readonly NoteStyle[] = ["poly", "mono", "legato"];

/** The enum view of LFO target, LFO shape and note style; null for the bytes that turn continuously. */
export function enumParam(index: number): EnumParam | null {
  const at = <T>(list: readonly T[], i: number) => list[Math.max(0, Math.min(list.length - 1, Math.round(i)))]!;
  switch (index) {
    case P.lfoTarget:
      return {
        options: LFO_TARGETS,
        index: (b) => clampByte(b) >> 5,
        byte: (i) => Math.max(0, Math.min(7, Math.round(i))) * 32 + 16,
      };
    case P.lfoShape:
      return {
        options: LFO_SHAPES.map((x) => formatLfoShape(x.from)),
        index: (b) => LFO_SHAPES.indexOf(lfoShape(b)),
        byte: (i) => at(LFO_SHAPES, i).from,
      };
    case P.noteStyle:
      return {
        options: NOTE_STYLES,
        index: (b) => NOTE_STYLES.indexOf(noteStyle(b)),
        byte: (i) => NOTE_STYLE_BYTES[at(NOTE_STYLES, i)],
      };
    default:
      return null;
  }
}

/*
 * The arp track's page (dev/docs/host.md § Arpeggiator): on track 6 the LFO bytes 13–16 are the arpeggiator's speed,
 * pattern, style and range. TE's arp sounds ship them as 127, 0, 0, 0 (1/16, manual, style 1, range 0).
 */

export const ARP_DEFAULTS: readonly number[] = [127, 0, 0, 0];
/** The bytes every other track's LFO page starts with (TE's "no LFO"): an arp page holding them is the old default. */
const NO_LFO: readonly number[] = [128, 100, 255, 0];

/** Byte 13: off below 4, then one step per 32 bytes (`byte >> 5`). */
export const ARP_SPEEDS = ["off", "1/4", "1/8", "1/8T", "1/16", "1/16T", "1/32", "1/32T", "1/64"] as const;
export const ARP_PATTERNS = ["manual", "up", "down", "up/down", "down/up", "random"] as const;
/** Byte 15's six styles: a short name, then what it does. */
export const ARP_STYLES = ["1 plain", "2 top +12", "3 bass, arp", "4 bass +12", "5 +0/+7/+12", "6 bass, hold"] as const;
export const ARP_STYLE_HINTS = [
  "plain",
  "top note +12 on steps 2, 5 and 8",
  "bass, then the arp of the notes above it",
  "as 3, the bass +12 on steps 3 and 6",
  "arp +0, +7, +12",
  "bass with P2 +36, the soft arp note held two steps, a rest",
] as const;

/** Bytes 14 and 15: six zones cut at `byte·3 >> 7`; choosing one sets its first byte. */
function sixths(options: readonly string[]): EnumParam {
  return {
    options,
    index: (b) => (clampByte(b) * 3) >> 7,
    byte: (i) => Math.ceil((Math.max(0, Math.min(5, Math.round(i))) * 128) / 3),
  };
}

/** The arp page's knobs as enums (speed, pattern, style); null for range (continuous) and every other byte. */
export function arpParam(index: number): EnumParam | null {
  switch (index) {
    case P.lfoDepth:
      return {
        options: ARP_SPEEDS,
        index: (b) => (clampByte(b) < 4 ? 0 : (clampByte(b) >> 5) + 1),
        // a speed sets its zone's top byte: 1/16 is 127, as TE's arp sounds have it
        byte: (i) => {
          const n = Math.max(0, Math.min(8, Math.round(i)));
          return n === 0 ? 0 : n * 32 - 1;
        },
      };
    case P.lfoSpeed:
      return sixths(ARP_PATTERNS);
    case P.lfoTarget:
      return sixths(ARP_STYLES);
    default:
      return null;
  }
}

/** Byte 16, range: `1 + floor(3·byte/256)` octaves for one held note (more notes, more copies; random ignores it). */
export function formatArpRange(byte: number): string {
  const n = 1 + Math.floor((3 * clampByte(byte)) / 256);
  return `${n} oct`;
}

/** An arp page still holding the LFO page's defaults gets the arp's; anything else is kept. */
export function migrateArpBytes(bytes: readonly number[]): number[] {
  const out = [...bytes];
  if (NO_LFO.every((b, i) => out[P.lfoDepth + i] === b)) out.splice(P.lfoDepth, 4, ...ARP_DEFAULTS);
  return out;
}

export function clampByte(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(255, Math.round(v))) : 0;
}

/** The parameter word the OS delivers for a byte (`opz_param_from_byte`). */
export function paramWord(byte: number): number {
  const b = clampByte(byte);
  return (b * 0x808080 + (b >> 1)) >>> 0;
}

const pct = (b: number) => `${Math.round((clampByte(b) / 255) * 100)}%`;
const signed = (b: number) => {
  const v = clampByte(b) - 128;
  return v > 0 ? `+${v}` : String(v);
};

export interface ParamView {
  /** Short legend, OP-Z's words. */
  label: string;
  /** Centre at 128 (drawn from the middle). */
  bipolar: boolean;
  format(byte: number): string;
}

/**
 * How each byte reads. `p1Bipolar`/`p2Bipolar` come from plug flags 0x08/0x10; FX tracks name byte 10 dry/wet, FX
 * tracks and the tape byte 12 dry level; byte 17 is the play mode on drums (four) and the tape (`tape`: three), else
 * the note style.
 */
export function paramView(
  index: number,
  opts: { fx?: boolean; drum?: boolean; tape?: boolean; p1Bipolar?: boolean; p2Bipolar?: boolean } = {},
) {
  const views: ParamView[] = [
    { label: "p1", bipolar: !!opts.p1Bipolar, format: (b) => (opts.p1Bipolar ? signed(b) : String(clampByte(b))) },
    { label: "p2", bipolar: !!opts.p2Bipolar, format: (b) => (opts.p2Bipolar ? signed(b) : String(clampByte(b))) },
    { label: "attack", bipolar: false, format: (b) => String(clampByte(b)) },
    { label: "decay", bipolar: false, format: (b) => String(clampByte(b)) },
    { label: "sustain", bipolar: false, format: pct },
    { label: "release", bipolar: false, format: (b) => String(clampByte(b)) },
    { label: "fx 1", bipolar: false, format: pct },
    { label: "fx 2", bipolar: false, format: pct },
    { label: "filter", bipolar: true, format: formatFilter },
    { label: "resonance", bipolar: false, format: pct },
    opts.fx
      ? { label: "dry/wet", bipolar: true, format: (b) => `${Math.round((clampByte(b) / 255) * 100)}% wet` }
      : { label: "pan", bipolar: true, format: formatPan },
    { label: "level", bipolar: false, format: pct },
    opts.fx || opts.tape
      ? { label: "dry level", bipolar: false, format: pct }
      : { label: "portamento", bipolar: false, format: (b) => (clampByte(b) === 0 ? "off" : String(clampByte(b))) },
    { label: "lfo depth", bipolar: true, format: formatLfoDepth },
    { label: "lfo speed", bipolar: false, format: formatLfoSpeed },
    { label: "lfo target", bipolar: false, format: lfoTarget },
    { label: "lfo shape", bipolar: false, format: formatLfoShape },
    opts.tape
      ? { label: "play mode", bipolar: false, format: (b) => TAPE_PLAY_MODE.options[TAPE_PLAY_MODE.index(b)]! }
      : opts.drum
        ? { label: "play mode", bipolar: false, format: (b) => drumPlayMode(b) }
        : { label: "note style", bipolar: false, format: (b) => noteStyle(b) },
  ];
  const v = views[index];
  if (!v) throw new RangeError(`parameter ${index}`);
  return v;
}

/** The OP-Z's track filter: low-pass below the centre, high-pass above it, off at 128. */
/** The ISO third octaves of the track filter's columns, 25 Hz to 20 kHz. */
const ISO_THIRDS = [
  25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000,
  5000, 6300, 8000, 10000, 12500, 16000, 20000,
];

/**
 * The track filter's corner (host.md § The instrument track after the engine): the column `word >> 25` of the
 * rFilterCoeffs grid, 0–29 low-pass and 35–64 high-pass at the ISO third octaves from 25 Hz, 30–34 flat (bytes
 * 120–135). The OS interpolates between columns; the readout names the nearest one.
 */
export function formatFilter(byte: number): string {
  const col = Math.round(paramWord(byte) / 2 ** 25);
  if (col >= 30 && col <= 34) return "flat";
  const hz = ISO_THIRDS[Math.max(0, Math.min(29, col < 30 ? col : col - 35))]!;
  return `${col < 30 ? "lp" : "hp"} ${hz < 1000 ? `${hz} Hz` : `${hz / 1000} kHz`}`;
}

export function formatPan(byte: number): string {
  const b = clampByte(byte);
  if (b === 128) return "centre";
  return b < 128 ? `L ${128 - b}` : `R ${b - 128}`;
}

/**
 * Bytes a track starts with in the lab when the engine has no preset for it: the simulator's defaults
 * (sustain 255, filter and pan centred, level 200) with the LFO off (depth 128) and TE's "no LFO" speed/target; the
 * arp track's page is its arpeggiator's instead (ARP_DEFAULTS).
 */
export function defaultBytes(track?: number): number[] {
  const b = new Array<number>(NUM_PARAMS).fill(0);
  b[P.sustain] = 255;
  b[P.filter] = 128;
  b[P.pan] = 128;
  b[P.level] = 200;
  b[P.lfoDepth] = 128;
  b[P.lfoSpeed] = 100;
  b[P.lfoTarget] = 255;
  if (track === TRACK.arp) b.splice(P.lfoDepth, 4, ...ARP_DEFAULTS);
  return b;
}

/** FX1, FX2 and master bytes: the lab's and the app's defaults (MODEL_BYTES); other tracks get defaultBytes(). */
export function modelBytes(track: number): number[] {
  return [...(MODEL_BYTES[track] ?? defaultBytes())];
}

/**
 * What the lab and the app start the OS chain's tracks with: FX1 = TE's delay with feedback 180 (P2 tone 200), FX2 =
 * the fdn reverb at 8.5 s (P1 221), its tone at 12 kHz (P2 176), its track filter flat; both send/return (dry level
 * 255); master without drive, its compressor bytes 14/15 as in every project. TE's own project bytes for the delay
 * and the fdn reverb (160/200; 114/52 with filter 112) are what picking them gives on the OP-Z: FX_MODELS, and the
 * simulator's defaults (dev/sim/src/host.c).
 */
export const MODEL_BYTES: Readonly<Record<number, readonly number[]>> = {
  8: [180, 200, 0, 127, 127, 127, 0, 0, 127, 0, 127, 255, 255, 128, 100, 255, 0, 0],
  9: [221, 176, 0, 0, 0, 0, 0, 0, 127, 0, 127, 255, 255, 128, 100, 255, 0, 0],
  11: [0, 0, 127, 127, 127, 255, 127, 127, 127, 0, 127, 128, 0, 127, 182, 232, 128, 0],
};

/** The default effects' bytes before the current defaults (TE's project bytes): kept pages that still hold them move on. */
export const LEGACY_MODEL_BYTES: Readonly<Record<number, readonly number[]>> = {
  8: [160, 200, 0, 127, 127, 127, 0, 0, 127, 0, 127, 255, 255, 128, 100, 255, 0, 0],
  9: [114, 52, 0, 0, 0, 0, 0, 0, 112, 0, 127, 255, 255, 128, 100, 255, 0, 0],
};

/** The effects FX1 and FX2 offer when no engine under test sits there (host model, dev/docs/host.md § FX tracks). */
export interface FxModel {
  /** TE's plug id: what ws_fx_model takes. */
  plug: number;
  name: string;
  /** In FX2's list too (FX1 offers them all). */
  fx2: boolean;
  /** P1 and P2's names on the OP-Z. */
  labels: readonly [string, string];
  /** What the track's FX timing does for it. */
  timing?: "delay" | "pre-delay";
  formats?: readonly [(byte: number) => string, (byte: number) => string];
  /** The 18 bytes picking it gives the track on the OP-Z (dev/sim/src/chain.c, ws_fx_model_bytes); the lab and the
   * app give a track's default effect MODEL_BYTES instead (fxModelBytes). */
  bytes: readonly number[];
}

/** In the OP-Z's slot-list order: FX1 offers all six, FX2 all but delay. */
export const FX_MODELS: readonly FxModel[] = [
  {
    plug: 34,
    name: "delay",
    fx2: false,
    labels: ["feedback", "tone"],
    timing: "delay",
    bytes: [160, 200, 0, 127, 127, 127, 0, 0, 127, 0, 127, 255, 255, 128, 100, 255, 0, 0],
  },
  {
    plug: 35,
    name: "reverb",
    fx2: true,
    labels: ["decay", "tone"],
    bytes: [179, 127, 0, 127, 127, 255, 0, 0, 127, 0, 127, 255, 255, 128, 100, 255, 0, 0],
  },
  {
    plug: 99,
    name: "dist",
    fx2: true,
    labels: ["amount", "cutoff"],
    bytes: [0, 127, 0, 0, 0, 0, 0, 0, 127, 0, 127, 255, 0, 128, 100, 255, 0, 0],
  },
  {
    plug: 109,
    name: "crush",
    fx2: true,
    labels: ["amount", "cutoff"],
    bytes: [90, 136, 0, 0, 0, 0, 0, 0, 127, 0, 127, 255, 0, 128, 100, 255, 0, 0],
  },
  {
    plug: 43,
    name: "fdn reverb",
    fx2: true,
    labels: ["decay", "tone"],
    timing: "pre-delay",
    formats: [(b) => formatFdnDecay(b), (b) => formatFdnTone(b)],
    bytes: [114, 52, 0, 0, 0, 0, 0, 0, 112, 0, 127, 255, 255, 128, 100, 255, 0, 0],
  },
  {
    plug: 13,
    name: "chorus",
    fx2: true,
    labels: ["speed", "depth"],
    bytes: [20, 255, 0, 0, 0, 0, 0, 0, 127, 0, 127, 255, 255, 128, 100, 255, 0, 0],
  },
];

/** What FX1 and FX2 hold in a new project, and what "reset" gives them back: delay and fdn reverb. */
export const DEFAULT_FX_MODELS: readonly [number, number] = [34, 43];

/** The effects a track offers (8 FX1, 9 FX2). */
export function fxModelsFor(track: number): FxModel[] {
  return FX_MODELS.filter((m) => track === TRACK.fx1 || m.fx2);
}

export function fxModel(plug: number): FxModel | undefined {
  return FX_MODELS.find((m) => m.plug === plug);
}

/** The bytes FX1/FX2 gets with TE's effect `plug` in the lab and the app: its default's (MODEL_BYTES) for the track's
 * default effect, else the effect's own. */
export function fxModelBytes(track: number, plug: number): number[] {
  if (plug === DEFAULT_FX_MODELS[track === TRACK.fx2 ? 1 : 0]) return modelBytes(track);
  return [...(fxModel(plug)?.bytes ?? modelBytes(track))];
}

/** A track's effect if it offers it, else its default. */
export function validFxModel(track: number, plug: unknown): number {
  const fallback = DEFAULT_FX_MODELS[track === TRACK.fx2 ? 1 : 0]!;
  return fxModelsFor(track).some((m) => m.plug === plug) ? (plug as number) : fallback;
}

/** What FX1/FX2 runs: TE's effect (its plug id) or a zoon effect of engines/ (its id, "engines/rebound"). */
export type FxChoice = number | string;

const ENGINE_ID = /^engines\/[a-z0-9_-]+$/;

/** A saved choice: an engine id as it is (whether the engine still exists is checked when it plays), else
 * validFxModel. */
export function validFxChoice(track: number, v: unknown): FxChoice {
  return typeof v === "string" && ENGINE_ID.test(v) ? v : validFxModel(track, v);
}

/** The OS's large-buffer pool of FX1 and FX2 (opz_engine.h): an effect asks for FX1's and gets at most its track's. */
export const FX_POOL_BYTES: Readonly<Record<number, number>> = { 8: 0x200000, 9: 0x40000 };

/** FX2's bytes before it became the fdn reverb (the reverb's defaults): kept pages that still hold them move on. */
export const LEGACY_FX2_BYTES: readonly number[] = [
  179, 127, 0, 127, 127, 255, 0, 0, 127, 0, 127, 255, 255, 128, 100, 255, 0, 0,
];

/** The fdn reverb's decay (P1): its RT60 with the damping open (P2 255), 0.705 s / −ln g with g = 0.6 + 0.37·P1
 * (host.md: 1.4 s at 0 … 23 s at 255; darker settings decay faster up high). */
export function formatFdnDecay(byte: number): string {
  const g = 0.6 + 0.37 * (paramWord(byte) / 2 ** 31);
  const t = 0.705 / -Math.log(g);
  return `${t < 10 ? t.toFixed(1) : Math.round(t)} s`;
}

/** The fdn reverb's tone (P2): the corner of the low-pass in its loop, d = 0.2 + 0.8·P2 (1.6 kHz at 0, open from
 * about 224). */
export function formatFdnTone(byte: number): string {
  const d = 0.2 + 0.8 * (paramWord(byte) / 2 ** 31);
  const a = 1 - d;
  const cos = a > 0 ? (1 + a * a - 2 * d * d) / (2 * a) : -2;
  if (cos <= -1) return "open";
  const hz = (Math.acos(cos) / (2 * Math.PI)) * 44100;
  return hz < 1000 ? `${Math.round(hz)} Hz` : `${(hz / 1000).toFixed(1)} kHz`;
}

/** The fdn reverb's pre-delay at FX timing `index` (0..23): 32 t² + 128 t samples. */
export function formatPreDelay(index: number): string {
  const t = Math.max(0, Math.min(23, Math.round(index)));
  const ms = ((32 * t * t + 128 * t) / 44100) * 1000;
  return t === 0 ? "0 ms" : `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`;
}

/** The project mixer's groups (host_set_mixer) and their defaults: drum and synth 128, punch 48, master 128. */
export const MIXER_GROUPS = ["drum", "synth", "punch", "master"] as const;
export const DEFAULT_MIXER: readonly number[] = [128, 128, 48, 128];

/** FX timing (the note held on the FX track minus 53): a fraction of a whole note; 5 = 3/16 in every project. */
export const FX_TIMING: ReadonlyArray<readonly [number, number]> = [
  [1, 128],
  [1, 16],
  [1, 96],
  [2, 16],
  [1, 64],
  [3, 16],
  [1, 48],
  [1, 32],
  [4, 16],
  [1, 24],
  [5, 16],
  [1, 12],
  [1, 6],
  [6, 16],
  [1, 3],
  [7, 16],
  [1, 2],
  [8, 16],
  [1, 1],
  [2, 1],
  [9, 16],
  [3, 1],
  [10, 16],
  [4, 1],
];
/** The lab's and the app's FX timing of FX1 and FX2: the delay at 3/16 (5), the fdn reverb's pre-delay at 23 ms (4). */
export const DEFAULT_FX_TIMINGS: readonly [number, number] = [5, 4];

/** A track's default FX timing (8 FX1, 9 FX2). */
export function defaultFxTiming(track: number): number {
  return DEFAULT_FX_TIMINGS[track === TRACK.fx2 ? 1 : 0];
}

export function formatFxTiming(index: number): string {
  const [n, d] = FX_TIMING[Math.max(0, Math.min(23, Math.round(index)))]!;
  return d === 1 ? `${n} bar${n > 1 ? "s" : ""}` : `${n}/${d}`;
}

/**
 * The OP-Z's encoder CCs (its MIDI implementation): CC 1–16 are the four pages of four dials, in order
 * P1 P2 filter resonance · attack decay sustain release · LFO depth speed target shape · FX1 FX2 pan level.
 */
export const CC_PARAMS: Readonly<Record<number, number>> = {
  1: P.p1,
  2: P.p2,
  3: P.filter,
  4: P.resonance,
  5: P.attack,
  6: P.decay,
  7: P.sustain,
  8: P.release,
  9: P.lfoDepth,
  10: P.lfoSpeed,
  11: P.lfoTarget,
  12: P.lfoShape,
  13: P.fx1,
  14: P.fx2,
  15: P.pan,
  16: P.level,
};

/** A 7-bit CC value as a parameter byte: 0 → 0, 64 → 128 (the centre), 127 → 255. */
export function ccToByte(value: number): number {
  const v = Math.max(0, Math.min(127, Math.round(value)));
  return v === 127 ? 255 : v * 2;
}
