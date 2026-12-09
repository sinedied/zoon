import { css, html, LitElement, nothing } from "lit";
import type { DialColour } from "../../services/engine-docs.ts";
import { base } from "../../styles/shared.ts";
import "../oz-dial.ts";

/**
 * One of the sampler's dials as a row: its dial glyph in the colour it has on the OP-Z, its name, its value as a
 * number field (in `unit`), and − / + steppers moving it by `step`. `change` carries the new value, already clamped.
 */
export class OzDialField extends LitElement {
  static properties = {
    colour: { type: String },
    label: { type: String },
    value: { type: Number },
    min: { type: Number },
    max: { type: Number },
    step: { type: Number },
    fine: { type: Number },
    digits: { type: Number },
    unit: { type: String },
    hint: { type: String },
    signed: { type: Boolean },
    disabled: { type: Boolean },
  };
  declare colour: DialColour | "";
  declare label: string;
  declare value: number;
  declare min: number;
  declare max: number;
  /** What − and + move it by. */
  declare step: number;
  /** The field's own step (arrow keys in it). */
  declare fine: number;
  /** Decimals shown. */
  declare digits: number;
  declare unit: string;
  /** A second reading beside the value (a note name). */
  declare hint: string;
  /** Show a + on positive values. */
  declare signed: boolean;
  declare disabled: boolean;

  static styles = [
    base,
    css`
      :host {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        align-items: center;
        gap: var(--s2) var(--s3);
        min-height: var(--tap);
      }
      .name {
        display: grid;
        gap: 2px;
        min-width: 0;
      }
      .name b {
        font-stretch: 87.5%;
        font-weight: 600;
        font-size: var(--text-sm);
        line-height: 1.1;
      }
      .name .label {
        line-height: 1;
      }
      /* a note name keeps its capital */
      .name .hint {
        text-transform: none;
      }
      .value {
        display: flex;
        align-items: center;
        gap: 2px;
      }
      input {
        width: 8.5ch;
        min-height: 36px;
        padding: 0 var(--s2);
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink);
        font: inherit;
        font-size: var(--text-sm);
        font-variant-numeric: tabular-nums;
        text-align: right;
        -moz-appearance: textfield;
      }
      input::-webkit-inner-spin-button,
      input::-webkit-outer-spin-button {
        -webkit-appearance: none;
        margin: 0;
      }
      input:focus-visible {
        outline: 2px solid var(--focus);
        outline-offset: 1px;
      }
      input:disabled {
        opacity: 0.4;
      }
      .unit {
        min-width: 2.5ch;
        color: var(--ink-3);
        font-size: var(--text-xs);
      }
      .btn.step {
        width: 36px;
        min-height: 36px;
        padding: 0;
        font-size: var(--text-md);
      }
    `,
  ];

  constructor() {
    super();
    this.colour = "";
    this.label = "";
    this.value = 0;
    this.min = -Infinity;
    this.max = Infinity;
    this.step = 1;
    this.fine = 1;
    this.digits = 0;
    this.unit = "";
    this.hint = "";
    this.signed = false;
    this.disabled = false;
  }

  #emit(value: number) {
    if (!Number.isFinite(value)) return;
    const v = Math.max(this.min, Math.min(this.max, value));
    this.dispatchEvent(new CustomEvent("change", { detail: v, bubbles: true, composed: true }));
  }

  #text(): string {
    if (!Number.isFinite(this.value)) return this.value < 0 ? "-inf" : "inf";
    // no "-0.00": a value that rounds to zero reads 0
    const v = Math.abs(this.value) < 0.5 * 10 ** -this.digits ? 0 : this.value;
    const t = v.toFixed(this.digits);
    return this.signed && v > 0 ? `+${t}` : t;
  }

  render() {
    const id = "v";
    return html`<oz-dial colour=${this.colour} size="28"></oz-dial>
      <label class="name" for=${id}>
        <b>${this.label}</b>
        ${this.hint ? html`<span class="label hint">${this.hint}</span>` : nothing}
      </label>
      <span class="value">
        <button
          class="btn quiet step"
          aria-label="${this.label} down"
          ?disabled=${this.disabled || this.value <= this.min}
          @click=${() => this.#emit(this.value - this.step)}
        >−</button>
        <input
          id=${id}
          type="text"
          inputmode="decimal"
          .value=${this.#text()}
          ?disabled=${this.disabled}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
            e.preventDefault();
            const by = (e.shiftKey ? this.step : this.fine) * (e.key === "ArrowUp" ? 1 : -1);
            this.#emit((Number.isFinite(this.value) ? this.value : this.min) + by);
          }}
          @change=${(e: Event) => {
            const input = e.target as HTMLInputElement;
            const v = Number.parseFloat(input.value.replace(",", "."));
            if (Number.isFinite(v)) this.#emit(v);
            else if (/^-\s*inf/i.test(input.value)) this.#emit(this.min);
            input.value = this.#text();
          }}
        />
        <span class="unit">${this.unit}</span>
        <button
          class="btn quiet step"
          aria-label="${this.label} up"
          ?disabled=${this.disabled || this.value >= this.max}
          @click=${() => this.#emit((Number.isFinite(this.value) ? this.value : this.min) + this.step)}
        >+</button>
      </span>`;
  }
}

customElements.define("oz-dial-field", OzDialField);

declare global {
  interface HTMLElementTagNameMap {
    "oz-dial-field": OzDialField;
  }
}
