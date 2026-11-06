import { css, html, LitElement, svg } from "lit";
import { base } from "../../../../app/src/styles/shared.ts";
import {
  arcPath,
  crossPath,
  detentAngles,
  isDetented,
  type KnobRange,
  knobAngle,
  knobRange,
  optionRange,
  polar,
} from "../model/dial.ts";
import { KnobGesture } from "./knob-gesture.ts";

export type KnobTone = "ink" | "green" | "blue" | "yellow" | "red";

/**
 * Every control of the workbench: a knob drawn like the op-zoo logo's dials (a ring with the value's arc, a pointer,
 * a hub with the LEGO socket), its value in small mono under it and its label below. Continuous over `min`…`max`
 * (a byte by default), in detents when the range is small, or stepping through named `options` (the value is then
 * the option's index). `spring` returns it to `reset` when released (pitch bend). Fires `change` with the new value.
 */
export class WbKnob extends LitElement {
  static properties = {
    value: { type: Number },
    min: { type: Number },
    max: { type: Number },
    step: { type: Number },
    options: { attribute: false },
    label: {},
    display: {},
    bipolar: { type: Boolean },
    tone: { reflect: true },
    reset: { type: Number },
    spring: { type: Boolean },
    changed: { type: Boolean },
    disabled: { type: Boolean, reflect: true },
  };
  declare value: number;
  declare min: number;
  declare max: number;
  declare step: number;
  declare options: readonly string[] | null;
  declare label: string;
  declare display: string;
  declare bipolar: boolean;
  declare tone: KnobTone;
  declare reset: number;
  declare spring: boolean;
  declare changed: boolean;
  declare disabled: boolean;

  #gesture = new KnobGesture(
    () => ({ value: this.value, range: this.range, reset: this.reset, spring: this.spring }),
    (v) => {
      this.value = v;
      this.dispatchEvent(new CustomEvent<number>("change", { detail: v, bubbles: true, composed: true }));
    },
  );

  static styles = [
    base,
    css`
      :host {
        --knob: var(--ink);
        display: inline-flex;
        flex-direction: column;
        align-items: center;
        gap: 1px;
        width: 76px;
        min-width: 0;
        touch-action: none;
        user-select: none;
        -webkit-user-select: none;
      }
      :host([disabled]) {
        opacity: 0.4;
        pointer-events: none;
      }
      :host([tone="green"]) {
        --knob: var(--green-fill);
      }
      :host([tone="blue"]) {
        --knob: var(--blue-fill);
      }
      :host([tone="yellow"]) {
        --knob: var(--yellow-fill);
      }
      :host([tone="red"]) {
        --knob: var(--red-fill);
      }
      .dial {
        width: 52px;
        height: 52px;
        border-radius: 50%;
        cursor: ns-resize;
        outline: none;
      }
      .dial:focus-visible {
        outline: 2px solid var(--focus);
        outline-offset: 1px;
      }
      svg {
        width: 52px;
        height: 52px;
        display: block;
      }
      .track {
        fill: none;
        stroke: var(--rule);
        stroke-width: 3;
        stroke-linecap: round;
      }
      .arc,
      .needle {
        fill: none;
        stroke: var(--knob);
        stroke-width: 3;
        stroke-linecap: round;
      }
      .needle {
        stroke-width: 3.5;
      }
      .hub {
        fill: var(--knob);
      }
      .socket {
        fill: var(--knob-hole, var(--bg));
      }
      .tick {
        fill: var(--ink-3);
      }
      .value {
        font-family: var(--font-data);
        font-size: 0.75rem;
        line-height: 1.3;
        color: var(--ink);
        max-width: 100%;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      /* a long name ("saw (single)") still fits a phone's knob */
      .value.long {
        letter-spacing: -0.05em;
      }
      .label {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        max-width: 100%;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        line-height: 1.2;
      }
      .label .dot {
        width: 6px;
        height: 6px;
      }
    `,
  ];

  constructor() {
    super();
    this.value = 0;
    this.min = 0;
    this.max = 255;
    this.step = 1;
    this.options = null;
    this.label = "";
    this.display = "";
    this.bipolar = false;
    this.tone = "ink";
    this.reset = 0;
    this.spring = false;
    this.changed = false;
    this.disabled = false;
  }

  get range(): KnobRange {
    return this.options ? optionRange(this.options.length) : knobRange(this.min, this.max, this.step);
  }

  /** What the value reads: the option's name, the given display, or the number. */
  get text(): string {
    if (this.options) return this.options[Math.round(this.value)] ?? "";
    return this.display || String(this.value);
  }

  render() {
    const r = this.range;
    const angle = knobAngle(r, this.value);
    const from = this.bipolar ? 0 : -135;
    const [x1, y1] = polar(28, 28, 8, angle);
    const [x2, y2] = polar(28, 28, 17, angle);
    const g = this.#gesture;
    const text = this.text;
    return html`
      <div
        class="dial"
        role="slider"
        tabindex="0"
        aria-label=${this.label}
        aria-valuemin=${r.min}
        aria-valuemax=${r.max}
        aria-valuenow=${this.value}
        aria-valuetext=${text}
        @pointerdown=${g.down}
        @pointermove=${g.move}
        @pointerup=${g.up}
        @pointercancel=${g.up}
        @wheel=${g.wheel}
        @keydown=${g.keydown}
        @keyup=${g.keyup}
        @blur=${g.blur}
        @dblclick=${g.dblclick}
      >
        <svg viewBox="0 0 56 56" aria-hidden="true">
          ${
            isDetented(r) && r.max > r.min
              ? detentAngles(r).map((a) => {
                  const [x, y] = polar(28, 28, 26.2, a);
                  return svg`<circle class="tick" cx=${x} cy=${y} r="1.1" />`;
                })
              : ""
          }
          ${svg`<path class="track" d=${arcPath(28, 28, 21.5, -135, 135)} />
          <path class="arc" d=${arcPath(28, 28, 21.5, from, angle)} />
          <line class="needle" x1=${x1} y1=${y1} x2=${x2} y2=${y2} />
          <circle class="hub" cx="28" cy="28" r="8.5" />
          <path class="socket" d=${crossPath(28, 28, 5.1, 2.9, angle)} />`}
        </svg>
      </div>
      <span class="value ${text.length > 10 ? "long" : ""}" title=${text}>${text}</span>
      <span class="label">${this.changed ? html`<span class="dot yellow" title="changed"></span>` : ""}${this.label}</span>
    `;
  }
}

customElements.define("wb-knob", WbKnob);

declare global {
  interface HTMLElementTagNameMap {
    "wb-knob": WbKnob;
  }
}
