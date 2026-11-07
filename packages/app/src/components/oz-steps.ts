import { css, html, LitElement } from "lit";
import { base } from "../styles/shared.ts";

export interface StepLight {
  key: string;
  label: string;
  state: "off" | "active" | "done" | "error" | "skip";
}

/**
 * Progress as the OP-Z shows it: a row of step lights, one per file or stage, lit as each lands.
 * A real progress readout (screen readers get the phase and count), not decoration.
 */
export class OzSteps extends LitElement {
  static properties = {
    steps: { attribute: false },
    phase: { type: String },
  };
  declare steps: StepLight[];
  declare phase: string;

  static styles = [
    base,
    css`
      :host {
        display: block;
      }
      ol {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        grid-template-columns: repeat(var(--count), minmax(0, 1fr));
        gap: 3px;
      }
      li {
        display: grid;
        gap: 5px;
        justify-items: center;
        min-width: 0;
      }
      .light {
        width: 100%;
        height: 10px;
        border-radius: 2px;
        background: var(--key-off);
        transition:
          background var(--t-med) var(--ease-out),
          box-shadow var(--t-med) var(--ease-out);
      }
      [data-state="active"] .light {
        background: var(--yellow-fill);
        animation: blink 0.9s steps(2, jump-none) infinite;
      }
      [data-state="done"] .light {
        background: var(--green-fill);
      }
      [data-state="error"] .light {
        background: var(--red-fill);
      }
      [data-state="skip"] .light {
        background: transparent;
        box-shadow: inset 0 0 0 1px var(--rule);
      }
      .tick {
        font-stretch: 75%;
        font-size: 10px;
        font-weight: 600;
        color: var(--ink-3);
        white-space: nowrap;
        overflow: hidden;
        max-width: 100%;
      }
      [data-state="active"] .tick,
      [data-state="error"] .tick {
        color: var(--ink);
      }
      .phase {
        margin-top: var(--s3);
        font-size: var(--text-sm);
        color: var(--ink-2);
        min-height: 1.45em;
      }
      @keyframes blink {
        50% {
          opacity: 0.45;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        [data-state="active"] .light {
          animation: none;
        }
      }
    `,
  ];

  constructor() {
    super();
    this.steps = [];
    this.phase = "";
  }

  render() {
    const done = this.steps.filter((s) => s.state === "done").length;
    return html`
      <ol style="--count:${Math.max(1, this.steps.length)}" aria-hidden="true">
        ${this.steps.map(
          (s) => html`<li data-state=${s.state}><span class="light"></span><span class="tick">${s.label}</span></li>`,
        )}
      </ol>
      <p class="phase" role="status" aria-live="polite">
        ${this.phase}<span class="visually-hidden"> ${done} of ${this.steps.length} done</span>
      </p>
    `;
  }
}

customElements.define("oz-steps", OzSteps);
