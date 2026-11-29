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

/**
 * The whole device (two octaves, the encoders over the last eight of 17 columns) or its compact half for a narrow
 * screen: 10 columns, one octave of keys (the 12 from `keyBase`), the encoders over the last eight, the 16 step keys
 * squeezed over columns 1–9.
 */
export interface Layout {
  compact: boolean;
  columns: number;
  width: number;
  /** The first column under the encoders. */
  encoderCol: number;
  /** The playing keys drawn: 24, or 12 when compact. */
  keys: number;
}

export const FULL_LAYOUT: Layout = {
  compact: false,
  columns: COLUMNS,
  width: DEVICE_W,
  encoderCol: ENCODER_COL,
  keys: 24,
};
export const COMPACT_LAYOUT: Layout = { compact: true, columns: 10, width: 10 * COL, encoderCol: 2, keys: 12 };

export function layoutFor(compact: boolean): Layout {
  return compact ? COMPACT_LAYOUT : FULL_LAYOUT;
}

/** Centre x of encoder i (0–3) on a layout. */
export function layoutEncoderX(l: Layout, i: number): number {
  return (l.encoderCol + 2 * i + 1) * COL;
}

export const STEP_KEYS = 16;

/** Centre x of step key i (0–15) on the top row: columns 1–16, or squeezed over columns 1–9 when compact. */
export function stepX(l: Layout, i: number): number {
  if (!l.compact) return colX(i + 1);
  const w = ((l.columns - 1) * COL) / STEP_KEYS;
  return COL + (i + 0.5) * w;
}

/** A step key's radius: a key's, or as much as the squeezed top row leaves. */
export function stepRadius(l: Layout, keyR: number): number {
  return l.compact ? Math.min(keyR, (((l.columns - 1) * COL) / STEP_KEYS) * 0.4) : keyR;
}
