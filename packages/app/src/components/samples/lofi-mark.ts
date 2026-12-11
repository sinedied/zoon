import type { LoFi } from "@zoon/core";
import { css } from "lit";

/**
 * Lo-fi on a length or a pitch (or root): a yellow background, stronger at each step (X2, X4, X8). The sound is
 * stored changed: the Dial Rule's yellow.
 */
export const lofiMarkStyles = css`
  .x2,
  .x4,
  .x8 {
    padding-inline: 3px;
    border-radius: 3px;
    color: var(--ink);
  }
  .x2 {
    background: color-mix(in srgb, var(--yellow-fill) 30%, transparent);
  }
  .x4 {
    background: color-mix(in srgb, var(--yellow-fill) 65%, transparent);
  }
  .x8 {
    background: var(--yellow-fill);
    color: var(--on-yellow);
  }
`;

/** The class marking a lo-fi mode, none when off. */
export const lofiMark = (lofi: LoFi): string => (lofi === "off" ? "" : lofi);
