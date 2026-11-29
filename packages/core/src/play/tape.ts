/**
 * The tape track's keys and its 16-step grid as zoon plays them (the lab and the app's player): which key a step
 * takes at first and the grid's starting pattern. Pure: no DOM.
 */

/** The tape keys send MIDI 53–76: key k is note 53 + k. */
export const TAPE_FIRST_NOTE = 53;

/** The key a grid step takes at first: white key 1 (F, gater's hold). */
export const DEFAULT_TAPE_KEY = 0;
/** White key 8 (the upper F, gater's retrig) and white key 7 (E, gater's silence). */
const TAPE_KEY_RETRIG = 12;
const TAPE_KEY_SILENCE = 11;

/** The grid's steps. */
export const TAPE_STEPS = 16;

/** The grid's starting point, the classic trance gate: retrig, retrig, hold, silence, four times. */
export function defaultTapeSteps(): number[] {
  const bar = [TAPE_KEY_RETRIG, TAPE_KEY_RETRIG, DEFAULT_TAPE_KEY, TAPE_KEY_SILENCE];
  return Array.from({ length: TAPE_STEPS }, (_, i) => bar[i % 4]!);
}

/** The grid's notes for the host (ws_tape_step): a key per step as its MIDI note, −1 for an empty step. */
export function tapeNotes(steps: readonly number[]): number[] {
  return steps.map((k) => (k >= 0 ? TAPE_FIRST_NOTE + k : -1));
}
