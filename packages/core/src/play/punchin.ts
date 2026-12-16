/**
 * The punch-in effects the OP-Z plays from the perform track's keys, as TE's app reads them from the MIDI notes the
 * OP-Z sends on channel 13 [code app: `UIPunchinPanel`]. A note's octave above F (note 5) picks what it acts on: an
 * instrument track (0–7), the drum group (8) or the synth group (9). Its key picks the effect, twelve an octave, the
 * groups' 7th, 8th and 10th keys playing echo, fill A and fill B instead. The names are TE's.
 */

export const PUNCH_IN_EFFECTS = [
  "duck",
  "sweep",
  "loop 1",
  "stereo",
  "loop 3",
  "pitch",
  "follow",
  "ramp up",
  "short",
  "ramp down",
  "long",
  "random",
  "echo",
  "fill A",
  "fill B",
] as const;

/** The MIDI channel (0-based) the OP-Z sends the perform track's notes on. */
export const PUNCH_IN_CHANNEL = 12;

const GROUP_KEYS: Readonly<Record<number, number>> = { 6: 12, 7: 13, 9: 14 };

export interface PunchIn {
  /** 0–7 a track, 8 the drum group, 9 the synth group. */
  target: number;
  /** Index into `PUNCH_IN_EFFECTS`. */
  effect: number;
}

/** What a channel-13 note plays. */
export function punchIn(note: number): PunchIn {
  const n = Math.max(0, note - 5);
  const target = Math.floor(n / 12);
  const key = n % 12;
  const effect = target >= 8 ? (GROUP_KEYS[key] ?? key) : key;
  return { target, effect };
}

/** The effect a key would play for a target: the key maps' names. */
export function punchInKey(target: number, key: number): number {
  return target >= 8 ? (GROUP_KEYS[key] ?? key) : key;
}

/** Whether the screen for `track` shows a punch-in on `target` (TE's: the perform track shows all). */
export function punchInShows(track: number, target: number): boolean {
  if (track === 12) return true;
  if (track < 4 && target === 8) return true;
  if (track < 8 && target === 9) return true;
  return target === track;
}
