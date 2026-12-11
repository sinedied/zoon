import { knobRange } from "@zoon/core/play/dial.ts";
import { css, html, LitElement, svg } from "lit";
import type { DialColour } from "../../services/engine-docs.ts";
import { base } from "../../styles/shared.ts";
import { KnobGesture } from "../knob-gesture.ts";
import "./oz-scrub-value.ts";

const polar = (r: number, deg: number): [number, number] => [
  32 + r * Math.sin((deg * Math.PI) / 180),
  32 - r * Math.cos((deg * Math.PI) / 180),
];

/**
 * One of the OP-Z's four knobs in the editor: the logo's dial (ink ring, coloured bar and hub, "+" socket) turned to
 * its value, −135° to +135° over its range. It turns as every knob does (drag, wheel, arrows, double click to
 * reset); its value under it can be dragged or typed too. `value` carries the new value.
 */
export class OzKnob extends LitElement {
  static properties = {
    colour: { type: String },
    label: { type: String },
    value: { type: Number },
    min: { type: Number },
    max: { type: Number },
    step: { type: Number },
    reset: { type: Number },
    fine: { type: Number },
    format: { attribute: false },
    parse: { attribute: false },
    dim: { type: Boolean },
    mark: { type: String },
  };
  declare colour: DialColour;
  declare label: string;
  declare value: number;
  declare min: number;
  declare max: number;
  /** The knob's step. */
  declare step: number;
  declare reset: number;
  /** The step of the value under it (drag, arrows). */
  declare fine: number;
  declare format: (v: number) => string;
  declare parse: ((text: string) => number | null) | undefined;
  declare dim: boolean;
  /** A lo-fi mark on its value (`lofiMark`), or "". */
  declare mark: string;

  #gesture = new KnobGesture(
    () => ({
      value: Math.max(this.min, Math.min(this.max, Number.isFinite(this.value) ? this.value : this.min)),
      range: knobRange(this.min, this.max, this.step),
      reset: this.reset,
    }),
    (v) => this.#emit(v),
  );

  static styles = [
    base,
    css`
      :host {
        display: grid;
        justify-items: center;
        gap: 2px;
        min-width: 0;
      }
      svg {
        width: 64px;
        height: 64px;
        cursor: ns-resize;
        touch-action: none;
        border-radius: 50%;
      }
      /* WebKit rings any focused SVG element in blue, a mouse press too: only the keyboard's ring shows */
      svg:focus {
        outline: none;
      }
      svg:focus-visible {
        outline: 2px solid var(--focus);
        outline-offset: 2px;
      }
      .ring {
        fill: none;
        stroke: var(--ink);
        stroke-width: 2.5;
      }
      .socket {
        fill: #111214;
      }
      .green {
        stroke: var(--green-fill);
        fill: var(--green-fill);
      }
      .blue {
        stroke: var(--blue-fill);
        fill: var(--blue-fill);
      }
      .yellow {
        stroke: var(--yellow-fill);
        fill: var(--yellow-fill);
      }
      .red {
        stroke: var(--red-fill);
        fill: var(--red-fill);
      }
      oz-scrub-value {
        margin-top: var(--s1);
      }
    `,
  ];

  constructor() {
    super();
    this.colour = "green";
    this.label = "";
    this.value = 0;
    this.min = 0;
    this.max = 1;
    this.step = 1;
    this.reset = 0;
    this.fine = 1;
    this.format = (v) => String(v);
    this.parse = undefined;
    this.dim = false;
    this.mark = "";
  }

  #emit(v: number): void {
    const value = Math.max(this.min, Math.min(this.max, v));
    if (value !== this.value) {
      this.dispatchEvent(new CustomEvent("value", { detail: value, bubbles: true, composed: true }));
    }
  }

  render() {
    const v = Math.max(this.min, Math.min(this.max, Number.isFinite(this.value) ? this.value : this.min));
    const angle = -135 + (270 * (v - this.min)) / Math.max(1e-9, this.max - this.min);
    const [ax, ay] = polar(26, angle + 90);
    const [bx, by] = polar(26, angle - 90);
    const g = this.#gesture;
    return html`<svg
        viewBox="0 0 64 64"
        role="slider"
        tabindex="0"
        aria-label=${this.label}
        aria-valuemin=${this.min}
        aria-valuemax=${this.max}
        aria-valuenow=${v}
        aria-valuetext=${this.format(this.value)}
        @pointerdown=${g.down}
        @pointermove=${g.move}
        @pointerup=${g.up}
        @pointercancel=${g.up}
        @wheel=${g.wheel}
        @keydown=${g.keydown}
        @keyup=${g.keyup}
        @dblclick=${g.dblclick}
        @blur=${g.blur}
      >
        ${svg`<circle class="ring" cx="32" cy="32" r="28" />
          <line class=${this.colour} x1=${ax} y1=${ay} x2=${bx} y2=${by} stroke-width="3.5" stroke-linecap="round" />
          <circle class=${this.colour} cx="32" cy="32" r="11" />
          <path class="socket" transform=${`rotate(${angle} 32 32)`}
            d="M30.2 25.6h3.6v4.6h4.6v3.6h-4.6v4.6h-3.6v-4.6h-4.6v-3.6h4.6z" />`}
      </svg>
      <oz-scrub-value
        .value=${this.value}
        .min=${this.min}
        .max=${this.max}
        .step=${this.fine}
        .format=${this.format}
        .parse=${
          this.parse ??
          ((t: string) => {
            const n = Number.parseFloat(t.replace(",", ".").replace("−", "-"));
            return Number.isFinite(n) ? n : null;
          })
        }
        ?dim=${this.dim}
        mark=${this.mark}
        label=${this.label}
      ></oz-scrub-value>
      <span class="label">${this.label}</span>`;
  }
}

customElements.define("oz-knob", OzKnob);

declare global {
  interface HTMLElementTagNameMap {
    "oz-knob": OzKnob;
  }
}
