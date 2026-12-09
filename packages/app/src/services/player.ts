/**
 * The engines page's player: what the OP-Z docked under the page plays and shows for an engine of each kind. A synth
 * plays on the lead track, a drum engine on the kick; an effect on its own track (FX1 or FX2, the tape, the master)
 * with a lead synth or zoon's groove playing into it. Shift steps through the track's pages, track held turns the
 * dials to the hold-track page, lights the presets on the white keys and the tracks on the step keys, as on the OP-Z.
 * Pure: no DOM, no audio.
 */

import { type CatalogEntry, type EngineGroup, engineGroup, type Preset } from "@zoon/core";
import { WHITE_KEYS } from "@zoon/core/play/keys.ts";
import { STEP_KEYS } from "@zoon/core/play/layout.ts";
import {
  clampByte,
  DRUM_PLAY_MODE,
  modelBytes,
  noteStyle,
  P,
  paramView,
  TAPE_PLAY_MODE,
  TRACK,
} from "@zoon/core/play/params.ts";
import { presetsFor, startBytes } from "@zoon/core/play/presets.ts";

/** The OP-Z's pages of four dials, as shift steps through them; track: the dials turned while track is held. */
export type Page = "sound" | "envelope" | "lfo" | "mix" | "track";

/** What feeds an effect under test: the lead synth or zoon's groove (none for an instrument). */
export type Source = "lead" | "loop";

/** Each page's LED on the OP-Z (the page's colour on every dial's LED). */
export const PAGE_LEDS: Record<Exclude<Page, "track">, string> = {
  sound: "var(--led-white)",
  envelope: "var(--led-green)",
  lfo: "var(--led-purple)",
  mix: "var(--led-orange)",
};

const DIAL_COLOURS = ["var(--green-fill)", "var(--blue-fill)", "var(--yellow-fill)", "var(--red-fill)"] as const;

/** The bytes of each page's dials, green to red; null: no dial (the hold-track page's note length and quantize). */
const PAGE_BYTES: Record<Exclude<Page, "track">, readonly number[]> = {
  sound: [P.p1, P.p2, P.filter, P.resonance],
  envelope: [P.attack, P.decay, P.sustain, P.release],
  lfo: [P.lfoDepth, P.lfoSpeed, P.lfoTarget, P.lfoShape],
  mix: [P.fx1, P.fx2, P.pan, P.level],
};

const PAGE_LABELS: Record<Exclude<Page, "sound">, readonly string[]> = {
  envelope: ["attack", "decay", "sustain", "release"],
  lfo: ["depth", "speed", "target", "shape"],
  mix: ["fx 1", "fx 2", "pan", "level"],
  track: ["length", "style", "quantize", "portamento"],
};

/** The track the engine under test plays on. */
export function engineTrack(entry: Pick<CatalogEntry, "manifest">): number {
  const m = entry.manifest;
  switch (engineGroup(m)) {
    case "synth":
      return TRACK.lead;
    case "drum":
      return 0;
    case "tape fx":
      return TRACK.tape;
    case "master fx":
      return TRACK.master;
    default:
      return m.plug.trackmask & (1 << TRACK.fx1) || !(m.plug.trackmask & (1 << TRACK.fx2)) ? TRACK.fx1 : TRACK.fx2;
  }
}

export interface PlayerSetup {
  group: EngineGroup;
  /** The engine's track. */
  track: number;
  /** The tracks the dials and keys can play (track + a step key picks one): the engine's, and an effect's lead. */
  tracks: number[];
  /** Every track's starting bytes: the engine's, an effect's lead, FX1, FX2 and the master. */
  bytes: Record<number, number[]>;
  /** What feeds an effect at first; null for an instrument. */
  source: Source | null;
}

/**
 * What a try starts with: the engine on its track with its first preset; for an effect, the source synth's first
 * lead preset on the lead with its send to the effect turned up (`source`: its catalog entry, if any); FX1, FX2 and
 * the master at the host model's project bytes.
 */
export function playerSetup(entry: CatalogEntry, source?: CatalogEntry): PlayerSetup {
  const group = engineGroup(entry.manifest);
  const track = engineTrack(entry);
  const bytes: Record<number, number[]> = {
    [TRACK.fx1]: modelBytes(TRACK.fx1),
    [TRACK.fx2]: modelBytes(TRACK.fx2),
    [TRACK.master]: modelBytes(TRACK.master),
  };
  bytes[track] = startBytes(entry.presets, entry.manifest.kind, track);
  const fx = entry.manifest.kind === "fx";
  if (fx) bytes[TRACK.lead] = leadBytes(startBytes(source?.presets ?? [], "synth", TRACK.lead), track);
  return {
    group,
    track,
    tracks: fx ? [track, TRACK.lead] : [track],
    bytes,
    source: fx ? (group === "fx" ? "lead" : "loop") : null,
  };
}

/** The lead's bytes feeding an effect: its sends off but the one to the effect's track (FX1, FX2), full. */
export function leadBytes(bytes: readonly number[], effectTrack: number): number[] {
  const b = [...bytes];
  b[P.fx1] = effectTrack === TRACK.fx1 ? 255 : 0;
  b[P.fx2] = effectTrack === TRACK.fx2 ? 255 : 0;
  return b;
}

/** What plays on a track: the engine under test, or an effect's lead (the source synth). */
export interface TrackInfo {
  group: EngineGroup;
  kind: CatalogEntry["manifest"]["kind"];
  /** Its plug flags (P1/P2 bipolar: 0x08, 0x10). */
  flags: number;
  /** P1 and P2's names. */
  names: readonly [string, string];
  presets: readonly Preset[];
}

export function trackInfo(setup: PlayerSetup, track: number, entry: CatalogEntry, source?: CatalogEntry): TrackInfo {
  const lead = track !== setup.track;
  const e = lead ? source : entry;
  const names = e?.manifest.plug.parameter_names ?? [];
  return {
    group: lead ? "synth" : setup.group,
    kind: lead ? "synth" : entry.manifest.kind,
    flags: e?.manifest.plug.flags ?? 0,
    names: [names[0] ?? "p1", names[1] ?? "p2"],
    presets: e?.presets ?? [],
  };
}

/** The pages shift steps through on a track (dev/docs/host.md § Tape track: the OP-Z's pages per track). */
export function pagesOf(group: EngineGroup): Exclude<Page, "track">[] {
  switch (group) {
    case "fx":
      return ["sound", "lfo"];
    case "tape fx":
      return ["sound", "mix"];
    case "master fx":
      return ["sound"];
    default:
      return ["sound", "envelope", "lfo", "mix"];
  }
}

export interface PlayerDial {
  /** The byte it turns; null: none on this page. */
  byte: number | null;
  label: string;
  bipolar: boolean;
  format(value: number): string;
  /** Its LED's colour (a CSS colour); null: unlit. */
  led: string | null;
}

/**
 * The four dials of a page on a track: their bytes, names and readouts, and their LEDs, lit in the page's colour; on
 * the hold-track page only note style's, in its mode's colour (byte: the track's note style). The master's P2 is the
 * OS's drive; an FX track or the master has no hold-track dials.
 */
export function pageDials(page: Page, info: TrackInfo, bytes: readonly number[]): PlayerDial[] {
  const tape = info.group === "tape fx";
  const drum = info.group === "drum" || tape;
  const fx = info.kind === "fx";
  const opts = { fx, drum, tape, p1Bipolar: !!(info.flags & 0x08), p2Bipolar: !!(info.flags & 0x10) };
  const view = (byte: number, label: string, led: string | null): PlayerDial => {
    const v = paramView(byte, opts);
    return { byte, label, bipolar: v.bipolar, format: v.format, led };
  };
  const none = (label: string): PlayerDial => ({ byte: null, label, bipolar: false, format: () => "", led: null });
  if (page === "track") {
    const labels = PAGE_LABELS.track;
    const style = info.group === "synth" || drum;
    const glide = info.group === "synth" || info.group === "drum";
    const styleByte = bytes[P.noteStyle] ?? 0;
    return [
      none(labels[0]!),
      style
        ? view(
            P.noteStyle,
            drum ? "play mode" : "style",
            noteStyleLed(styleByte, tape ? "tape" : drum ? "drum" : "synth"),
          )
        : none(labels[1]!),
      none(labels[2]!),
      glide
        ? view(P.portamento, labels[3]!, null)
        : info.group === "tape fx"
          ? view(P.portamento, "dry level", null)
          : none(labels[3]!),
    ];
  }
  const led = PAGE_LEDS[page];
  return PAGE_BYTES[page].map((byte, k) => {
    if (page !== "sound") return view(byte, PAGE_LABELS[page][k]!, led);
    const name = k === 0 ? info.names[0] : k === 1 ? (info.group === "master fx" ? "drive" : info.names[1]) : "";
    return view(byte, k === 2 ? "filter" : k === 3 ? "reso" : name, led);
  });
}

/**
 * Note style's dial LED: poly green, mono blue, legato yellow; a drum's play mode green, blue, yellow, red (quarters);
 * the tape's green, blue, yellow (thirds, as a synth's).
 */
export function noteStyleLed(byte: number, track: "synth" | "drum" | "tape" = "synth"): string {
  if (track === "drum") return DIAL_COLOURS[DRUM_PLAY_MODE.index(byte)] ?? DIAL_COLOURS[0];
  if (track === "tape") return DIAL_COLOURS[TAPE_PLAY_MODE.index(byte)] ?? DIAL_COLOURS[0];
  return DIAL_COLOURS[["poly", "mono", "legato"].indexOf(noteStyle(byte))] ?? DIAL_COLOURS[0];
}

/** The presets a track offers, index order (the white keys hold the first 14). */
export function trackPresets(info: TrackInfo, track: number): Preset[] {
  return presetsFor(info.presets, info.kind, track).filter((p) => p.index < WHITE_KEYS.length);
}

/** The white keys' LEDs while track is held: one lit per preset (white key n = preset n), the loaded one blinking. */
export function presetLeds(presets: readonly Preset[], loaded: number | null): Record<number, "on" | "blink"> {
  const leds: Record<number, "on" | "blink"> = {};
  for (const p of presets) {
    const key = WHITE_KEYS[p.index];
    if (key !== undefined) leds[key] = p.index === loaded ? "blink" : "on";
  }
  return leds;
}

/** The preset a white key holds (white key n = preset n), or undefined. */
export function presetAt(presets: readonly Preset[], key: number): Preset | undefined {
  const index = WHITE_KEYS.indexOf(key);
  return index < 0 ? undefined : presets.find((p) => p.index === index);
}

/** A preset's bytes on a track: clamped; an effect's lead keeps its sends (the effect stays fed). */
export function presetOnTrack(p: Preset, current: readonly number[], keepSends: boolean): number[] {
  const b = p.values.map(clampByte);
  if (keepSends) {
    b[P.fx1] = current[P.fx1] ?? 0;
    b[P.fx2] = current[P.fx2] ?? 0;
  }
  return b;
}

/** A step holding a note: red, as the OP-Z lights its sequence; the playhead runs over it in white. */
const STEP_ON = "var(--red-fill)";
const PLAYHEAD = "var(--led-white)";
/** Track held: the track on the dials, and the others the player offers, dim. */
const TRACK_ON = "var(--led-white)";
const TRACK_DIM = "rgb(255 255 255 / 0.35)";

/**
 * The 16 step keys' LEDs. Track held: the track playing on the dials lit, the others the player offers dim (step key
 * n = track n). Else, on the tape, its steps holding a key in red, and the playhead in white while the sequencer runs.
 */
export function stepLeds(o: {
  trackHeld: boolean;
  focus: number;
  tracks: readonly number[];
  /** The tape's grid (a key per step, −1 none) when the tape plays on the dials; null otherwise. */
  grid: readonly number[] | null;
  step: number;
}): Array<string | null> {
  return Array.from({ length: STEP_KEYS }, (_, i) => {
    if (o.trackHeld) return i === o.focus ? TRACK_ON : o.tracks.includes(i) ? TRACK_DIM : null;
    if (i === o.step) return PLAYHEAD;
    return o.grid && (o.grid[i] ?? -1) >= 0 ? STEP_ON : null;
  });
}

/** A step of the tape's grid tapped: an empty one takes the last tape key, one holding a key empties. */
export function toggleStep(grid: readonly number[], step: number, key: number): number[] {
  return grid.map((k, i) => (i !== step ? k : k >= 0 ? -1 : key));
}

/**
 * Whether a shift press was a tap (a page turn) rather than held for an accent: shift went down and came up with no
 * key played or dial turned meanwhile.
 */
export class ShiftTap {
  #pending = false;

  down(): void {
    this.#pending = true;
  }

  /** Something else happened while shift was down: no tap. */
  cancel(): void {
    this.#pending = false;
  }

  /** Shift up: true when it was a tap. */
  up(): boolean {
    const tap = this.#pending;
    this.#pending = false;
    return tap;
  }
}

/** The tracks keys play by kind: drum and tape keys are fixed sounds (no octave: one half or the other when compact). */
export function fixedKeys(group: EngineGroup, track: number): boolean {
  return track === 0 || (group === "tape fx" && track === TRACK.tape);
}
