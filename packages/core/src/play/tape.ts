/**
 * The tape track's keys and its 16-step grid as zoon plays them (the lab and the app's player): which key a step
 * takes at first, and the grid a tape effect starts with (its plug.json "pattern"). Pure: no DOM.
 */

/** The tape keys send MIDI 53–76: key k is note 53 + k. */
export const TAPE_FIRST_NOTE = 53;

/** The key a grid step takes at first: white key 1 (F). */
export const DEFAULT_TAPE_KEY = 0;

/** The grid's steps. */
export const TAPE_STEPS = 16;

/**
 * The grid a tape effect starts with: its plug.json "pattern" (a tape key or null per step, the rest empty), else
 * empty; a key per step, −1 for an empty one.
 */
export function patternSteps(pattern?: ReadonlyArray<number | null>): number[] {
  return Array.from({ length: TAPE_STEPS }, (_, i) => {
    const k = pattern?.[i];
    return typeof k === "number" && Number.isInteger(k) && k >= 0 && k < 24 ? k : -1;
  });
}

/** The grid as plug.json keeps it: a key or null per step, the empty steps after the last key left out. */
export function stepsPattern(steps: readonly number[]): Array<number | null> {
  const p = steps.slice(0, TAPE_STEPS).map((k) => (k >= 0 ? k : null));
  while (p.length && p.at(-1) === null) p.pop();
  return p;
}

/** Two grids play the same steps. */
export function sameSteps(a: readonly number[], b: readonly number[]): boolean {
  const x = patternSteps(stepsPattern(a));
  const y = patternSteps(stepsPattern(b));
  return x.every((k, i) => k === y[i]);
}

/** The grid's notes for the host (ws_tape_step): a key per step as its MIDI note, −1 for an empty step. */
export function tapeNotes(steps: readonly number[]): number[] {
  return steps.map((k) => (k >= 0 ? TAPE_FIRST_NOTE + k : -1));
}
