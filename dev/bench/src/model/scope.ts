/**
 * The scope's automatic gain: it follows the signal's peak (up at once, down over about a second) and draws it to
 * fill the scope, never smaller than it is (a full-scale signal is drawn as it is, clipping included) and at most
 * +40 dB louder (a tail stays a tail, not a wall of noise). Pure, no DOM.
 */

/** Where the followed peak is drawn: 90 % of the half height. */
export const SCOPE_FILL = 0.9;
/** At most +40 dB. */
export const SCOPE_MAX_GAIN = 100;
/** The followed peak's release: it falls by e every second. */
const RELEASE_MS = 1000;

/** The followed peak after `dtMs`, with the drawn window's peak. */
export function followPeak(level: number, peak: number, dtMs: number): number {
  return Math.max(peak, level * Math.exp(-Math.max(0, dtMs) / RELEASE_MS));
}

/** The scope's gain for a followed peak: 1 (silence, or already full) to SCOPE_MAX_GAIN. */
export function scopeGain(level: number): number {
  return level > 0 ? Math.min(SCOPE_MAX_GAIN, Math.max(1, SCOPE_FILL / level)) : 1;
}

/** The gain beside the scope's name, in whole dB: "0 dB", "+12 dB". */
export function formatScopeGain(gain: number): string {
  const db = Math.round(20 * Math.log10(gain));
  return db > 0 ? `+${db} dB` : "0 dB";
}
