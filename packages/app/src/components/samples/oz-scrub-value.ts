import { css, html, LitElement } from "lit";
import { base } from "../../styles/shared.ts";
import { lofiMarkStyles } from "./lofi-mark.ts";

/**
 * A number to change in place: drag it up or down (shift for fine), or click it and type, Enter to keep, Esc to leave.
 * Arrow keys step it when focused. Shown by `format`, read back by `parse` (null: not a value); grey at its default
 * (`dim`). `value` carries the new value, clamped.
 */
export class OzScrubValue extends LitElement {
  static properties = {
    value: { type: Number },
    min: { type: Number },
    max: { type: Number },
    step: { type: Number },
    pixels: { type: Number },
    format: { attribute: false },
    parse: { attribute: false },
    dim: { type: Boolean },
    mark: { type: String },
    label: { type: String },
    editing: { state: true },
  };
  declare value: number;
  declare min: number;
  declare max: number;
  /** What one drag step, or an arrow key, moves it by. */
  declare step: number;
  /** Pixels of drag a step. */
  declare pixels: number;
  declare format: (v: number) => string;
  declare parse: (text: string) => number | null;
  declare dim: boolean;
  /** A lo-fi mark on the value (`lofiMark`), or "". */
  declare mark: string;
  declare label: string;
  declare editing: boolean;

  #drag: { id: number; y: number; start: number; moved: boolean } | null = null;

  static styles = [
    base,
    css`
      :host {
        display: inline-flex;
        justify-content: flex-end;
        min-width: 0;
      }
      .v {
        display: inline-block;
        padding: 2px 0;
        border-bottom: 1px dotted transparent;
        font-weight: 600;
        font-size: var(--text-sm);
        white-space: nowrap;
        cursor: ns-resize;
        touch-action: none;
        user-select: none;
        -webkit-user-select: none;
      }
      .v:hover {
        border-bottom-color: var(--ink-3);
      }
      .v.dim {
        color: var(--ink-3);
        font-weight: 400;
      }
      /* a lo-fi mark keeps its text readable on the yellow, at the default too */
      .v.dim:is(.x2, .x4) {
        color: var(--ink);
      }
      .v.dim.x8 {
        color: var(--on-yellow);
      }
      .v:focus-visible {
        outline: 2px solid var(--focus);
        outline-offset: 2px;
        border-radius: 2px;
      }
      input {
        width: 7ch;
        padding: 1px 2px;
        border: 0;
        border-bottom: 1px solid var(--rule-strong);
        background: transparent;
        color: var(--ink);
        font: inherit;
        font-weight: 600;
        font-size: var(--text-sm);
        text-align: right;
      }
      input:focus {
        outline: none;
      }
    `,
    lofiMarkStyles,
  ];

  constructor() {
    super();
    this.value = 0;
    this.min = -Infinity;
    this.max = Infinity;
    this.step = 1;
    this.pixels = 6;
    this.format = (v) => String(v);
    this.parse = (t) => {
      const v = Number.parseFloat(t.replace(",", ".").replace("−", "-"));
      return Number.isFinite(v) ? v : null;
    };
    this.dim = false;
    this.mark = "";
    this.label = "";
    this.editing = false;
  }

  #emit(v: number): void {
    const value = Math.max(this.min, Math.min(this.max, v));
    if (value === this.value) return;
    this.dispatchEvent(new CustomEvent("value", { detail: value, bubbles: true, composed: true }));
  }

  #down = (e: PointerEvent) => {
    if (e.button > 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    this.#drag = { id: e.pointerId, y: e.clientY, start: this.value, moved: false };
  };

  #move = (e: PointerEvent) => {
    const d = this.#drag;
    if (!d || d.id !== e.pointerId) return;
    const dy = d.y - e.clientY;
    if (!d.moved && Math.abs(dy) < 3) return;
    d.moved = true;
    const steps = Math.trunc(dy / (this.pixels * (e.shiftKey ? 4 : 1)));
    const start = Number.isFinite(d.start) ? d.start : this.min;
    this.#emit(start + steps * this.step);
  };

  #up = async (e: PointerEvent) => {
    const d = this.#drag;
    if (!d || d.id !== e.pointerId) return;
    this.#drag = null;
    if (!d.moved) await this.#edit();
  };

  async #edit(): Promise<void> {
    this.editing = true;
    await this.updateComplete;
    const input = this.renderRoot.querySelector("input");
    input?.focus();
    input?.select();
  }

  #key = (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void this.#edit();
      return;
    }
    const by = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
    if (by === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    this.#emit((Number.isFinite(this.value) ? this.value : this.min) + by * this.step);
  };

  #commit(input: HTMLInputElement): void {
    if (!this.editing) return;
    this.editing = false;
    const v = this.parse(input.value);
    if (v !== null) this.#emit(v);
  }

  render() {
    if (this.editing) {
      return html`<input
        aria-label=${this.label}
        .value=${this.format(this.value).replace(/\s*[a-zA-Z]+$/, "")}
        @keydown=${(e: KeyboardEvent) => {
          e.stopPropagation();
          if (e.key === "Enter") this.#commit(e.target as HTMLInputElement);
          if (e.key === "Escape") {
            // leaves the typing, not the sheet around it
            e.preventDefault();
            this.editing = false;
          }
        }}
        @blur=${(e: FocusEvent) => this.#commit(e.target as HTMLInputElement)}
      />`;
    }
    return html`<span
      class="v ${this.dim ? "dim" : ""} ${this.mark}"
      role="spinbutton"
      tabindex="0"
      aria-label=${this.label}
      aria-valuenow=${Number.isFinite(this.value) ? this.value : this.min}
      aria-valuetext=${this.format(this.value)}
      @pointerdown=${this.#down}
      @pointermove=${this.#move}
      @pointerup=${this.#up}
      @pointercancel=${() => (this.#drag = null)}
      @keydown=${this.#key}
      >${this.format(this.value)}</span
    >`;
  }
}

customElements.define("oz-scrub-value", OzScrubValue);

declare global {
  interface HTMLElementTagNameMap {
    "oz-scrub-value": OzScrubValue;
  }
}
