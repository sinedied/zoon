import { css } from "lit";

/** Shared component styles: labels, buttons, keys, rules. Adopted by every zoon component. */
export const base = css`
  :host {
    box-sizing: border-box;
  }
  *,
  *::before,
  *::after {
    box-sizing: inherit;
  }
  [hidden] {
    display: none !important;
  }
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  /* condensed lowercase label, the OP-Z's printed legend */
  .label {
    font-stretch: 75%;
    font-weight: 600;
    font-size: var(--text-xs);
    letter-spacing: 0.04em;
    text-transform: lowercase;
    color: var(--ink-3);
  }
  .data {
    font-family: var(--font-data);
    font-size: 0.8125rem;
    letter-spacing: 0;
  }
  h1,
  h2,
  h3 {
    margin: 0;
    font-stretch: 87.5%;
    font-weight: 700;
    letter-spacing: -0.015em;
    line-height: 1.15;
    text-wrap: balance;
  }
  p {
    margin: 0;
  }

  button,
  .btn {
    font: inherit;
    color: inherit;
  }
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--s2);
    min-height: var(--tap);
    padding: 0 var(--s4);
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-key);
    background: transparent;
    color: var(--ink);
    font-stretch: 87.5%;
    font-weight: 600;
    font-size: var(--text-sm);
    text-transform: lowercase;
    letter-spacing: 0.01em;
    text-decoration: none;
    cursor: pointer;
    user-select: none;
    -webkit-tap-highlight-color: transparent;
    transition:
      background var(--t-fast) var(--ease-out),
      color var(--t-fast) var(--ease-out),
      transform var(--t-fast) var(--ease-out),
      opacity var(--t-fast) var(--ease-out);
  }
  .btn:hover {
    background: var(--surface-2);
  }
  .btn:active {
    transform: translateY(1px);
  }
  .btn:disabled,
  .btn[aria-disabled="true"] {
    opacity: 0.4;
    cursor: not-allowed;
    transform: none;
  }
  .btn.primary {
    background: var(--key);
    border-color: var(--key);
    color: var(--key-ink);
  }
  .btn.primary:hover:not(:disabled) {
    background: var(--ink-2);
    border-color: var(--ink-2);
  }
  .btn.danger {
    border-color: var(--red);
    color: var(--red);
  }
  .btn.danger.primary {
    background: var(--red-fill);
    border-color: var(--red-fill);
    color: #fff;
  }
  .btn.quiet {
    border-color: transparent;
  }
  .btn.small {
    min-height: 36px;
    padding: 0 var(--s3);
    font-size: var(--text-xs);
  }
  /* a setting: a 36 × 22px pill, its label beside it in the legend weight */
  .switch {
    display: inline-flex;
    align-items: center;
    gap: var(--s2);
    min-height: var(--tap);
    cursor: pointer;
    font-stretch: 75%;
    font-weight: 600;
    font-size: var(--text-sm);
    letter-spacing: 0.02em;
    color: var(--ink-2);
    -webkit-tap-highlight-color: transparent;
  }
  .switch input {
    appearance: none;
    position: relative;
    flex: none;
    width: 36px;
    height: 22px;
    margin: 0;
    border-radius: var(--radius-round);
    background: var(--key-off);
    cursor: pointer;
    transition: background var(--t-fast) var(--ease-out);
  }
  .switch input::after {
    content: "";
    position: absolute;
    top: 3px;
    left: 3px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--surface);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.25);
    transition: translate var(--t-fast) var(--ease-out);
  }
  .switch input:checked {
    background: var(--key);
  }
  .switch input:checked::after {
    translate: 14px 0;
    background: var(--key-ink);
  }
  .switch input:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
  .switch:has(input:checked) {
    color: var(--ink);
  }
  :focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }

  .rule {
    border: 0;
    border-top: 1px solid var(--rule);
    margin: 0;
  }

  /* a dial-colour dot: never the only carrier of meaning */
  .dot {
    display: inline-block;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--ink-3);
    flex: none;
  }
  .dot.green {
    background: var(--green-fill);
  }
  .dot.blue {
    background: var(--blue-fill);
  }
  .dot.yellow {
    background: var(--yellow-fill);
  }
  .dot.red {
    background: var(--red-fill);
  }

  .note {
    font-size: var(--text-sm);
    color: var(--ink-2);
    max-width: 62ch;
  }
  /* a caution: ink text beside the yellow warning sign */
  .note.warn {
    color: var(--ink);
    padding-left: 24px;
    background: var(--warn-sign) no-repeat 0 0.16em / 16px 16px;
  }
  .note.error {
    color: var(--red);
  }
`;
