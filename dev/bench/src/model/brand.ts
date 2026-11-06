/**
 * Where the nav bar's wordmark and "bench" sit (the validated option C): the logo's letters (the top 100 units of its
 * 133-unit viewBox; the p's stem hangs below) and "bench" (from its ascenders to its baseline) are both centred on the
 * line through the middle of the engine picker's text (its baseline minus half its x-height). The picker doesn't
 * move. Pure: the page measures the fonts and applies the offsets.
 */

/** A font's line-box metrics at a size (canvas `fontBoundingBoxAscent/Descent`). */
export interface FontBox {
  ascent: number;
  descent: number;
}

export interface BrandInput {
  /** Height of the picker and of the brand's box (they share their top). */
  boxH: number;
  /** Rendered height of the wordmark image (its 133 units). */
  logoH: number;
  /** The picker's font: line box, and its x-height (the "x" glyph's ascent). */
  select: FontBox & { xHeight: number };
  /** "bench": line box at line-height 1, its size, and its ink ascent (the "b" and "h" tops). */
  word: FontBox & { size: number; inkAscent: number };
}

/** The wordmark's letters span 100 of its 133 units. */
export const LETTERS = 100 / 133;

/** Offsets from the top of the shared box: the line, the wordmark, the single-dial icon (letter height), "bench". */
export function brandPlacement(m: BrandInput): { centre: number; logoTop: number; iconTop: number; wordTop: number } {
  const lineBox = m.select.ascent + m.select.descent;
  const baseline = (m.boxH - lineBox) / 2 + m.select.ascent;
  const centre = baseline - m.select.xHeight / 2;
  const letters = m.logoH * LETTERS;
  const wordBaselineInBox = (m.word.size - (m.word.ascent + m.word.descent)) / 2 + m.word.ascent;
  return {
    centre,
    logoTop: centre - letters / 2,
    iconTop: centre - letters / 2,
    wordTop: centre + m.word.inkAscent / 2 - wordBaselineInBox,
  };
}

/** Archivo's metrics as Chrome measures them (14 px regular, 18 px bold): the CSS defaults before the fonts load. */
export const ARCHIVO: BrandInput = {
  boxH: 36,
  logoH: 24,
  select: { ascent: 12, descent: 3, xHeight: 7.364 },
  word: { ascent: 16, descent: 4, size: 18, inkAscent: 13.026 },
};
