import { css, html, LitElement, svg } from "lit";
import { base } from "../../../../app/src/styles/shared.ts";
import { arcPath, dialAngle, dragValue, keyValue, wheelValue } from "../model/dial.ts";

/**
 * A knob for one parameter byte (0–255): drag up/right, wheel, or arrow keys when focused (Shift for fine), double
 * click for its reset value. Fires `change` with the byte in `detail`.
 */
export class WbKnob extends LitElement {
  static properties = {
    value: { type: Number },
    label: {},
    display: {},
    bipolar: { type: Boolean },
    tone: { reflect: true },
    reset: { type: Number },
    disabled: { type: Boolean, reflect: true },
  };
  declare value: number;
  declare label: string;
  declare display: string;
  declare bipolar: boolean;
  declare tone: "ink" | "green" | "blue" | "yellow" | "red";
  declare reset: number;
  declare disabled: boolean;

  #drag: { id: number; x: number; y: number; start: number } | null = null;

  static styles = [
    base,
    css`
      :host {
        display: inline-flex;
        flex-direction: column;
        align-items: center;
        gap: 2px;
        width: 64px;
        touch-action: none;
        user-select: none;
        -webkit-user-select: none;
      }
      :host([disabled]) {
        opacity: 0.4;
        pointer-events: none;
      }
      .dial {
        width: 48px;
        height: 48px;
        border-radius: 50%;
        cursor: ns-resize;
      }
      .dial:focus-visible {
        outline: 2px solid var(--focus);
        outline-offset: 2px;
      }
      svg {
        width: 48px;
        height: 48px;
        display: block;
        overflow: visible;
      }
      .track {
        fill: none;
        stroke: var(--rule);
        stroke-width: 4;
        stroke-linecap: round;
      }
      .arc {
        fill: none;
        stroke: var(--knob, var(--ink));
        stroke-width: 4;
        stroke-linecap: round;
      }
      .cap {
        fill: var(--surface);
        stroke: var(--rule);
      }
      .needle {
        stroke: var(--ink);
        stroke-width: 2.5;
        stroke-linecap: round;
      }
      .value {
        font-family: var(--font-data);
        font-size: 0.75rem;
        line-height: 1.25;
        color: var(--ink);
        text-align: center;
        max-width: 72px;
        overflow-wrap: anywhere;
      }
      .label {
        text-align: center;
        white-space: nowrap;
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
    `,
  ];

  constructor() {
    super();
    this.value = 0;
    this.label = "";
    this.display = "";
    this.bipolar = false;
    this.tone = "ink";
    this.reset = 0;
    this.disabled = false;
  }

  #emit(v: number): void {
    if (v === this.value) return;
    this.value = v;
    this.dispatchEvent(new CustomEvent<number>("change", { detail: v, bubbles: true, composed: true }));
  }

  #down = (e: PointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    (e.currentTarget as HTMLElement).focus();
    this.#drag = { id: e.pointerId, x: e.clientX, y: e.clientY, start: this.value };
  };

  #move = (e: PointerEvent) => {
    const d = this.#drag;
    if (!d || d.id !== e.pointerId) return;
    this.#emit(dragValue(d.start, e.clientX - d.x, e.clientY - d.y, e.shiftKey));
  };

  #up = (e: PointerEvent) => {
    if (this.#drag?.id === e.pointerId) this.#drag = null;
  };

  #wheel = (e: WheelEvent) => {
    e.preventDefault();
    this.#emit(wheelValue(this.value, e.deltaY, e.shiftKey));
  };

  #key = (e: KeyboardEvent) => {
    const v = keyValue(this.value, e.key, e.shiftKey);
    if (v === null) return;
    e.preventDefault();
    e.stopPropagation();
    this.#emit(v);
  };

  render() {
    const angle = dialAngle(this.value);
    const from = this.bipolar ? 0 : -135;
    const t = ((angle - 90) * Math.PI) / 180;
    return html`
      <div
        class="dial"
        role="slider"
        tabindex="0"
        aria-label=${this.label}
        aria-valuemin="0"
        aria-valuemax="255"
        aria-valuenow=${this.value}
        aria-valuetext=${this.display || String(this.value)}
        @pointerdown=${this.#down}
        @pointermove=${this.#move}
        @pointerup=${this.#up}
        @pointercancel=${this.#up}
        @wheel=${this.#wheel}
        @keydown=${this.#key}
        @dblclick=${() => this.#emit(this.reset)}
      >
        <svg viewBox="0 0 48 48" aria-hidden="true">
          ${svg`<path class="track" d=${arcPath(24, 24, 20, -135, 135)} />
          <path class="arc" d=${arcPath(24, 24, 20, from, angle)} />
          <circle class="cap" cx="24" cy="24" r="14" />
          <line class="needle" x1=${24 + 6 * Math.cos(t)} y1=${24 + 6 * Math.sin(t)} x2=${24 + 13 * Math.cos(t)}
            y2=${24 + 13 * Math.sin(t)} />`}
        </svg>
      </div>
      <span class="value">${this.display || this.value}</span>
      <span class="label">${this.label}</span>
    `;
  }
}

customElements.define("wb-knob", WbKnob);

declare global {
  interface HTMLElementTagNameMap {
    "wb-knob": WbKnob;
  }
}
