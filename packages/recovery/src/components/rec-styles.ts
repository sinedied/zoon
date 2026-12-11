import { css, html } from "lit";

/** The print on the OP-Z's screen key, as oz-opz draws it. */
export const SCREEN_ICON = html`<svg viewBox="-7.05 13.9 14.4 9.05" aria-hidden="true"><path d="M-6.05 14.9h12.4v7.05h-12.4Z" /></svg>`;

/** The OP-Z's 16 steps: a run's one progress lights them left to right, once. */
export const LIGHTS = 16;

/**
 * What the recovery tools share: the key chip, a section's head (its title, the browser's question, the one action),
 * the step rows (a light, the name, what it holds, its value) and the 16 step lights.
 */
export const recStyles = css`
      kbd {
        display: inline-block;
        padding: 0 7px;
        margin: 0 1px;
        border: 1px solid var(--rule);
        border-bottom-width: 2px;
        border-radius: 5px;
        background: var(--surface);
        font: inherit;
        font-stretch: 75%;
        font-weight: 700;
        font-size: 0.8125rem;
        letter-spacing: 0.04em;
        line-height: 1.5;
        vertical-align: 1px;
      }
      kbd svg {
        width: 14px;
        height: 9px;
        margin-right: 5px;
        vertical-align: -0.04em;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.7;
      }

      /* "your op-z": the browser's question, the action, then the parts read */
      section {
        margin-top: var(--s7);
      }
      .head {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: center;
        gap: var(--s1) var(--s3);
        padding-bottom: var(--s3);
        border-bottom: 1px solid var(--rule-strong);
      }
      .head h2 {
        font-size: var(--text-xl);
      }
      .ask {
        grid-column: 1;
        color: var(--ink-3);
        font-size: var(--text-sm);
      }
      .head .btn {
        grid-column: 2;
        grid-row: 1 / span 2;
      }
      .head .error {
        grid-column: 1 / -1;
        color: var(--red);
        font-size: var(--text-sm);
      }

      ol {
        list-style: none;
        margin: 0;
        padding: 0;
      }
      .row {
        display: grid;
        grid-template-columns: 8px 8.5rem minmax(0, 1fr) auto;
        align-items: center;
        gap: 0 var(--s3);
        min-height: var(--tap);
        padding: var(--s2) 0;
        border-bottom: 1px solid var(--rule);
      }
      .mark {
        width: 8px;
        height: 8px;
        border-radius: 2px;
        background: var(--key-off);
        transition: background var(--t-med) var(--ease-out);
      }
      .row[data-s="run"] .mark {
        background: var(--green-fill);
        animation: blink 0.9s steps(2, jump-none) infinite;
      }
      .row[data-s="done"] .mark {
        background: var(--green-fill);
      }
      .row[data-s="stop"] .mark {
        background: var(--red-fill);
      }
      .row[data-s="none"] .mark {
        background: transparent;
        box-shadow: inset 0 0 0 1px var(--rule);
      }
      .name {
        font-stretch: 87.5%;
        font-weight: 600;
      }
      .row[data-s="none"] .name {
        color: var(--ink-3);
      }
      .desc {
        min-width: 0;
        color: var(--ink-3);
        font-size: var(--text-sm);
      }
      .val {
        font-size: var(--text-sm);
        text-align: right;
        white-space: nowrap;
        animation: in var(--t-med) var(--ease-out);
      }
      .ok {
        color: var(--green);
        font-weight: 600;
      }
      .bad,
      .row[data-s="stop"] .val {
        color: var(--red);
        font-weight: 600;
      }
      .row[data-s="none"] .val {
        color: var(--ink-3);
      }
      .sub {
        grid-column: 2 / -1;
        padding-top: 2px;
        font-size: var(--text-sm);
        color: var(--ink-3);
      }
      .sub .data {
        color: var(--ink-2);
        overflow-wrap: anywhere;
      }
      .now {
        display: flex;
        justify-content: space-between;
        gap: var(--s3);
        color: var(--ink-2);
      }
      .now .data {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .now span:last-child {
        flex: none;
      }
      .sub.error,
      .sub.error .data {
        color: var(--red);
      }

      .lights {
        display: grid;
        grid-template-columns: repeat(${LIGHTS}, minmax(0, 1fr));
        gap: 3px;
      }
      .lights li {
        height: 8px;
        border-radius: 2px;
        background: var(--key-off);
        transition: background var(--t-med) var(--ease-out);
      }
      .lights li.on {
        background: var(--green-fill);
      }
      .lights li.lead {
        background: var(--green-fill);
        animation: blink 0.9s steps(2, jump-none) infinite;
      }
      .lights li.halt {
        background: var(--red-fill);
      }
      @keyframes blink {
        50% {
          opacity: 0.35;
        }
      }
      @keyframes in {
        from {
          opacity: 0;
        }
      }
      @media (max-width: 599px) {
        .row {
          grid-template-columns: 8px minmax(0, 1fr) auto;
          padding: var(--s3) 0;
        }
        .desc {
          grid-column: 2 / -1;
          grid-row: 2;
        }
        .head {
          grid-template-columns: minmax(0, 1fr);
        }
        .head .btn {
          grid-column: 1 / -1;
          grid-row: 3;
          justify-self: end;
          margin-top: var(--s2);
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .lights li.lead,
        .row[data-s="run"] .mark {
          animation: none;
        }
      }
`;
