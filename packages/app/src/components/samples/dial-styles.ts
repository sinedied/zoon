import { css } from "lit";

/**
 * What the editor and the slice view share: the page tabs in the waveform's bar (as the navbar's), the row of four
 * knobs in the OP-Z's colours with a column of switches beside them, a knob's hint under it, and the dashed ring of a
 * knob a page doesn't use.
 */
export const dialStyles = css`
      /* the page tabs in the waveform's bar, as the navbar's: the open one ink, underlined on the bar's hairline */
      .pages {
        display: flex;
        gap: var(--s1);
        margin-left: calc(-1 * var(--s2));
      }
      .pages button {
        position: relative;
        display: inline-flex;
        align-items: center;
        min-height: 40px;
        padding: 0 var(--s2);
        border: 0;
        background: transparent;
        color: var(--ink-3);
        font: inherit;
        font-stretch: 87.5%;
        font-weight: 600;
        font-size: var(--text-sm);
        letter-spacing: 0.01em;
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
        transition: color var(--t-fast) var(--ease-out);
      }
      .pages button:hover,
      .pages button[aria-selected="true"] {
        color: var(--ink);
      }
      .pages button[aria-selected="true"]::after {
        content: "";
        position: absolute;
        left: var(--s2);
        right: var(--s2);
        bottom: -1px;
        height: 2px;
        background: var(--ink);
      }
      .dials {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr)) minmax(12.5rem, auto);
        gap: var(--s4);
        align-items: start;
      }
      /* a knob and its hint, the hint's line kept when it has none, so the pages stay one height */
      .dial {
        display: grid;
        grid-template-rows: auto minmax(calc(var(--text-xs) * 1.45), auto);
        justify-items: center;
        gap: 2px;
        min-width: 0;
      }
      .hint {
        line-height: 1.45;
        font-stretch: 75%;
        font-weight: 600;
        font-size: var(--text-xs);
        letter-spacing: 0.02em;
        color: var(--ink-3);
        text-align: center;
      }
      .hint button {
        padding: 0 2px;
        border: 0;
        background: transparent;
        color: var(--ink-3);
        font: inherit;
        cursor: pointer;
      }
      .hint button:hover,
      .hint button[aria-pressed="true"] {
        color: var(--ink);
      }
      .hint button.use {
        color: var(--ink);
        text-decoration: underline;
        text-underline-offset: 2px;
      }
      .unused {
        width: 64px;
        height: 64px;
      }
      .unused circle {
        fill: none;
        stroke: var(--rule-strong);
        stroke-width: 1.5;
        stroke-dasharray: 3 4;
      }
      .side {
        display: grid;
        gap: var(--s3);
        justify-items: start;
      }
      @media (max-width: 719px) {
        .dials {
          grid-template-columns: repeat(2, minmax(0, 1fr));
          row-gap: var(--s5);
        }
        .side {
          grid-column: 1 / -1;
          justify-self: center;
          justify-items: center;
        }
        /* two knobs a row: a ring with no knob would take a row's half for nothing */
        .dial:has(.unused) {
          display: none;
        }
      }
`;
