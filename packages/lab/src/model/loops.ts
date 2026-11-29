/**
 * The loop's sounds besides zoon's groove: the WAV and AIFF files of packages/lab/loops/ (gitignored: each developer's
 * own), listed by the dev server. The first one by name is the default until another is picked. Pure, no DOM.
 */

/** The folder, from the repository's root. */
export const LOOPS_DIR = "packages/lab/loops";

/** The groove's value where a loop is picked. */
export const GROOVE = "groove";

const SOUND = /\.(wav|wave|aif|aiff|aifc)$/i;

/** A loop file's name as the folder lists it: a plain name (no folder, not hidden) with a WAV or AIFF extension. */
export function isLoopName(name: string): boolean {
  return SOUND.test(name) && !/[/\\]/.test(name) && !name.startsWith(".");
}

/** The folder's files in the picker's order: by name, numbers in order ("2 beat" before "10 beat"). */
export function sortLoops(names: readonly string[]): string[] {
  return names.filter(isLoopName).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
}

/** What the loop plays: the pick while the folder has it (a file, or the groove: null), else its first file, else
 * the groove. */
export function effectiveLoop(pick: string | null, loops: readonly string[]): string | null {
  if (pick === GROOVE) return null;
  if (pick && loops.includes(pick)) return pick;
  return loops[0] ?? null;
}

/** The dev server's push when the folder changes: its files, and the one whose content changed (to load again). */
export interface LoopsEvent {
  names: string[];
  changed?: string;
}
