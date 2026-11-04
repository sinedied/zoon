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

/**
 * Computer keyboard (KeyboardEvent.code) → key index. Lower octave: white keys on Z X C V B N M, black keys on
 * S D F · H J; upper octave: white keys on Q W E R T Y U, black keys on 2 3 4 · 6 7. Like the OP-Z, both rows start
 * on F.
 */
export const KEYBOARD: Readonly<Record<string, number>> = {
  KeyZ: 0,
  KeyS: 1,
  KeyX: 2,
  KeyD: 3,
  KeyC: 4,
  KeyF: 5,
  KeyV: 6,
  KeyB: 7,
  KeyH: 8,
  KeyN: 9,
  KeyJ: 10,
  KeyM: 11,
  KeyQ: 12,
  Digit2: 13,
  KeyW: 14,
  Digit3: 15,
  KeyE: 16,
  Digit4: 17,
  KeyR: 18,
  KeyT: 19,
  Digit6: 20,
  KeyY: 21,
  Digit7: 22,
  KeyU: 23,
};

/** Octave down / up keys. */
export const OCTAVE_KEYS: Readonly<Record<string, -1 | 1>> = { Minus: -1, Equal: 1 };

/** The computer key that plays a key index, for the legend under each key. */
export function keyboardLegend(index: number): string {
  const code = Object.entries(KEYBOARD).find(([, i]) => i === index)?.[0] ?? "";
  return code.replace(/^Key|^Digit/, "").toLowerCase();
}
