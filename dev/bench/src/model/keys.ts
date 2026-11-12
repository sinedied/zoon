/**
 * The OP-Z's 24 keys (F to E over two octaves), its octave keys, and the computer keyboard laid out like them.
 * Pure: no DOM.
 */

/** MIDI note of the first key (F) at octave 0: the drum keys send 53–76 (dev/sdk/include/opz_engine.h). */
export const FIRST_KEY = 53;
export const KEY_COUNT = 24;
export const OCTAVE_MIN = -4;
export const OCTAVE_MAX = 4;

/** Offsets in semitones from F of the black keys within an octave (F#, G#, A#, C#, D#). */
const BLACK = new Set([1, 3, 5, 8, 10]);

export interface KeyDef {
  /** 0–23 from the left. */
  index: number;
  black: boolean;
  /** Note name without octave, e.g. "F#". */
  name: string;
}

const NAMES = ["F", "F#", "G", "G#", "A", "A#", "B", "C", "C#", "D", "D#", "E"];

export const KEYS: readonly KeyDef[] = Array.from({ length: KEY_COUNT }, (_, index) => ({
  index,
  black: BLACK.has(index % 12),
  name: NAMES[index % 12]!,
}));

/**
 * The note a key plays. Synth and FX tracks move 12 semitones per octave press, drum tracks 24 (one drum kit page).
 */
export function keyNote(index: number, octave: number, drum = false): number {
  const note = FIRST_KEY + index + octave * (drum ? 24 : 12);
  return Math.max(0, Math.min(127, note));
}

/** The key index (0–23) that plays a note at an octave, or -1 when it is off the keyboard. */
export function noteKey(note: number, octave: number, drum = false): number {
  const i = note - FIRST_KEY - octave * (drum ? 24 : 12);
  return i >= 0 && i < KEY_COUNT ? i : -1;
}

export function clampOctave(o: number): number {
  return Math.max(OCTAVE_MIN, Math.min(OCTAVE_MAX, Math.round(o)));
}

/** Scientific pitch name: 60 → C4. */
export function noteName(note: number): string {
  const n = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"][((note % 12) + 12) % 12]!;
  return `${n}${Math.floor(note / 12) - 1}`;
}

/** The 14 white keys (bottom row of the OP-Z, columns 4–17) and the 10 numbered black keys between them, left to right. */
export const WHITE_KEYS: readonly number[] = KEYS.filter((k) => !k.black).map((k) => k.index);
export const BLACK_KEYS: readonly number[] = KEYS.filter((k) => k.black).map((k) => k.index);

/** The white key a black key follows (0–13): the black key sits on the seam after it. */
export function blackAfter(index: number): number {
  return KEYS.filter((k) => !k.black && k.index < index).length - 1;
}

/**
 * Computer keyboard (KeyboardEvent.code, so the physical keys on any layout) → key index. White keys on the home row
 * A S D F G H J K L ; ' from the OP-Z's first key: A = F … ' = B. Black keys above them in their natural gaps: W E R
 * (F# G# A#), Y U (C# D#), O P [ (F# G# A#); T and I fall on the gaps between B–C and E–F and play nothing.
 */
export const KEYBOARD: Readonly<Record<string, number>> = {
  KeyA: 0,
  KeyW: 1,
  KeyS: 2,
  KeyE: 3,
  KeyD: 4,
  KeyR: 5,
  KeyF: 6,
  KeyG: 7,
  KeyY: 8,
  KeyH: 9,
  KeyU: 10,
  KeyJ: 11,
  KeyK: 12,
  KeyO: 13,
  KeyL: 14,
  KeyP: 15,
  Semicolon: 16,
  BracketLeft: 17,
  Quote: 18,
};

/** The velocity of a key played with shift held (computer keyboard or pointer): the OP-Z's loudest step, an accent on
 * engines that accent above its default 100 (the velocity knob's default). */
export const ACCENT_VELOCITY = 127;

/** The velocity a key plays at: ACCENT_VELOCITY with shift held, else the velocity knob's (undefined). */
export function keyVelocity(shift: boolean): number | undefined {
  return shift ? ACCENT_VELOCITY : undefined;
}

/** Octave down / up keys (Z, X), as the OP-Z's − and + keys. */
export const OCTAVE_KEYS: Readonly<Record<string, -1 | 1>> = { KeyZ: -1, KeyX: 1 };

const CODE_CHARS: Readonly<Record<string, string>> = { Semicolon: ";", Quote: "'", BracketLeft: "[" };

/** The computer key that plays a key index ("" for the keys out of its reach), for legends and hints. */
export function keyboardLegend(index: number): string {
  const code = Object.entries(KEYBOARD).find(([, i]) => i === index)?.[0] ?? "";
  return CODE_CHARS[code] ?? code.replace(/^Key/, "").toLowerCase();
}
