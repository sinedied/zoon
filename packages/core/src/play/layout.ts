/**
 * The OP-Z as zoon draws it (TE's top view, stylized; the lab and the app's player): 17 key columns of three rows, a
 * top band with the speaker and the four encoders over the last eight columns, two columns each. Units are the
 * drawing's viewBox; the knob rows under the device use the same proportions to line up with the encoders. Pure: no
 * DOM.
 */

/** One key column. */
export const COL = 60;
export const COLUMNS = 17;
export const DEVICE_W = COL * COLUMNS;
/** The top band (speaker, encoders, their readouts) and the key area under it. */
export const BAND_H = 146;
export const KEYS_H = 160;
export const DEVICE_H = BAND_H + KEYS_H;

/** The first column (0-based) under the encoders: encoder i spans columns 9 + 2i and 10 + 2i. */
export const ENCODER_COL = 9;
export const ENCODER_COLOURS = ["green", "blue", "yellow", "red"] as const;

/** The share of the device's width one encoder (and one knob column under it) takes: 2 of 17 columns. */
export const ENCODER_SHARE = (2 * COL) / DEVICE_W;

export function encoderX(i: number): number {
  return (ENCODER_COL + 2 * i + 1) * COL;
}

/** Centres of the three key rows. */
export const ROW_Y = [BAND_H + 0.66 * COL, BAND_H + 1.4 * COL, BAND_H + 2.14 * COL] as const;

/** Centre x of column c (0-based). */
export function colX(c: number): number {
  return (c + 0.5) * COL;
}

/** The white keys start at column 4 (0-based 3), after − + ↑ and their column. */
export const WHITE_COL = 3;
