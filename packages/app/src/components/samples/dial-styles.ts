import { css } from "lit";

/**
 * What the editor and the slice view share: the page tabs in the waveform's bar (a dot each, ink when the page holds
 * a setting), the row of four knobs in the OP-Z's colours with a column of switches beside them, a knob's hint under
 * it, and the dashed ring of a knob a page doesn't use.
 */
export const dialStyles = css`
      .pages {
        display: flex;
        gap: 2px;
      }
      .pages button {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-height: 36px;
        padding: 0 var(--s2);
        border: 0;
        border-radius: var(--radius-key);
        background: transparent;
        color: var(--ink-3);
        font: inherit;
        font-stretch: 87.5%;
        font-weight: 600;
        font-size: var(--text-sm);
        cursor: pointer;
        transition:
          background var(--t-fast) var(--ease-out),
          color var(--t-fast) var(--ease-out);
      }
      .pages button:hover {
        background: var(--surface-2);
        color: var(--ink);
      }
      .pages button[aria-selected="true"] {
        color: var(--ink);
      }
      .pages i {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--key-off);
      }
      .pages .set i {
        background: var(--ink);
      }
      .dials {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr)) minmax(12.5rem, auto);
        gap: var(--s4);
        align-items: start;
        padding-top: var(--s5);
        border-top: 1px solid var(--rule);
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
