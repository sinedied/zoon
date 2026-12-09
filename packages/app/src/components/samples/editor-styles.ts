import { css, html } from "lit";

/** The layout both sample editors share: the head over the waveform, the dial pages under it. */
export const editorStyles = css`
  :host {
    display: grid;
    gap: var(--s4);
  }
  .hint {
    margin-top: calc(-1 * var(--s2));
  }
  .empty {
    display: grid;
    justify-items: start;
    gap: var(--s3);
    padding: var(--s5);
    border: 1px dashed var(--rule);
    border-radius: 10px;
  }
  .empty p {
    max-width: 62ch;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s2);
  }
  .editor {
    display: grid;
    gap: var(--s3);
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    justify-content: space-between;
    gap: var(--s3);
    padding-bottom: var(--s3);
    border-bottom: 1px solid var(--rule-strong);
  }
  .head .title {
    display: grid;
    gap: var(--s1);
    min-width: 0;
  }
  .head h2 {
    font-size: var(--text-xl);
  }
  .source {
    display: flex;
    align-items: baseline;
    gap: var(--s2);
    min-width: 0;
    color: var(--ink-2);
    font-size: var(--text-sm);
  }
  .source span:first-child {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .snap {
    justify-self: start;
    min-height: 32px;
    font-size: var(--text-xs);
  }
  .pages {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--s5);
  }
  @media (min-width: 900px) {
    .pages {
      grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
      gap: var(--s6);
    }
  }
  .page {
    display: grid;
    align-content: start;
    gap: var(--s1);
  }
  .page h3 {
    padding-bottom: var(--s2);
    margin-bottom: var(--s1);
    border-bottom: 1px solid var(--rule);
  }
  .page .note {
    margin-top: var(--s2);
  }
  .choice {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--s2) var(--s3);
    min-height: var(--tap);
  }
  .choice b {
    font-stretch: 87.5%;
    font-weight: 600;
    font-size: var(--text-sm);
  }
  .seg {
    display: inline-flex;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-key);
    overflow: hidden;
  }
  .seg button {
    min-height: 36px;
    padding: 0 var(--s3);
    border: 0;
    background: transparent;
    color: var(--ink);
    font-stretch: 87.5%;
    font-weight: 600;
    font-size: var(--text-sm);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: background var(--t-fast) var(--ease-out);
  }
  .seg button + button {
    border-left: 1px solid var(--rule-strong);
  }
  .seg button[aria-checked="true"] {
    background: var(--key);
    color: var(--key-ink);
  }
  .seg button:hover:not([aria-checked="true"]) {
    background: var(--surface-2);
  }
  .seg button:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
`;

/** A choice of a few words, the picked one in ink: the OP-Z's two- or three-state settings. */
export function segmented(label: string, options: [string, string][], value: string, pick: (v: string) => void) {
  return html`<div class="seg" role="radiogroup" aria-label=${label}>
    ${options.map(
      ([v, text]) =>
        html`<button role="radio" aria-checked=${v === value ? "true" : "false"} @click=${() => pick(v)}>${text}</button>`,
    )}
  </div>`;
}

/** Handlers for a button that sounds while held (pointer, or Enter / Space). */
export function holdToPlay(play: () => void, release: () => void) {
  return {
    down: (e: PointerEvent) => {
      if (e.button > 0) return;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      play();
    },
    up: () => release(),
    key: (e: KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      if (e.type === "keydown" && !e.repeat) play();
      if (e.type === "keyup") release();
    },
  };
}
