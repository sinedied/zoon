import { arcPath, BYTE_RANGE, crossPath, knobAngle, polar } from "@zoon/core/play/dial.ts";
import { BLACK_KEYS, blackAfter, keyNote, keyVelocity, noteName, WHITE_KEYS } from "@zoon/core/play/keys.ts";
import {
  BAND_H,
  COL,
  COLUMNS,
  colX,
  DEVICE_H,
  DEVICE_W,
  ENCODER_COL,
  ENCODER_COLOURS,
  encoderX,
  ROW_Y,
  WHITE_COL,
} from "@zoon/core/play/layout.ts";
import { css, html, LitElement, nothing, svg } from "lit";
import { base } from "../styles/shared.ts";
import { KnobGesture } from "./knob-gesture.ts";

export interface DialView {
  label: string;
  value: number;
  display: string;
  bipolar: boolean;
  reset: number;
}

const KEY_R = 16;
const WELL_Y = 54;
const WELL_R = 44;
type Mark = "track" | "record" | "play" | "stop" | "shift" | "minus" | "plus";
/**
 * The marks printed on the keys of the first three columns, as on the production OP-Z (measured on its top view,
 * scaled to the drawing's keys, r 16), centred on the key.
 */
const MARKS: Record<Mark, ReturnType<typeof svg>> = {
  track: svg`<path d="M-5.8 -5.1h11.6M-5.8 5.1h11.6M0 -5.1v10.2" />`,
  record: svg`<circle class="dot" r="2.9" />`,
  play: svg`<path d="M-4.15 -5.2L4.9 0L-4.15 5.2Z" />`,
  stop: svg`<path d="M-5.1 -5.1h10.2v10.2h-10.2Z" />`,
  shift: svg`<path d="M-5 -0.4L0 -5.7L5 -0.4M0 -5.7V5.9" />`,
  minus: svg`<path d="M-6.7 0h13.4" />`,
  plus: svg`<path d="M-6.7 0h13.4M0 -6.7v13.4" />`,
};
/** The inert keys' marks: [column, row, mark] (− and + are the octave keys). */
const LEFT_KEYS: ReadonlyArray<readonly [number, number, Mark]> = [
  [0, 0, "track"],
  [0, 1, "record"],
  [1, 1, "play"],
  [2, 1, "stop"],
  [2, 2, "shift"],
];
/**
 * The top edge's prints over columns 1–4, as on the production OP-Z (measured; from the column's centre and the
 * band's top): project, mixer, tempo (a metronome), screen.
 */
const BAND_MARKS = [
  svg`<path d="M-3.1 24.2V13.2H0.6A3.1 3.1 0 0 1 0.6 19.4H-3.1" />`,
  svg`<path d="M-3.4 24.2V16.9M0 24.2V12.4M3.4 24.2V14.6M6.75 24.2V19.7" />`,
  svg`<path stroke-width="1.5" d="M-1.3 13.2H1.3L4 23.8H-4ZM0.2 21.6L7.2 13.8" />
    <circle class="dot" cx="7.2" cy="13.8" r="1.7" />`,
  svg`<path d="M-6.05 14.9h12.4v7.05h-12.4Z" />`,
];

const mark = (x: number, y: number, m: Mark) =>
  svg`<g class="mark" transform=${`translate(${x} ${y})`}>${MARKS[m]}</g>`;

/**
 * The OP-Z, drawn after TE's top view, minimal: the dark grey body, the speaker grille and the top edge's prints in
 * the top band (no name: the page says which engine plays),
 * the four encoders in their wells (green P1, blue P2, yellow filter, red resonance) with their value and name under
 * them, and the 17 × 3 keys. The encoders turn like every knob (drag, wheel, arrows, double click to reset); the 14
 * white keys and the 10 numbered black keys play (lit while held, from any input), − and + change the octave; the
 * other keys are drawn and do nothing. Events: `dial` {index, value}, `key-down` {index, velocity: 127 with shift, else
 * undefined}, `key-up` {index}, `octave` {delta}.
 */
export class OzOpz extends LitElement {
  static properties = {
    dials: { attribute: false },
    held: { attribute: false },
    octave: { type: Number },
    drum: { type: Boolean },
    engine: {},
    pressed: { state: true },
  };
  declare dials: DialView[];
  declare held: number[];
  declare octave: number;
  declare drum: boolean;
  declare engine: string;
  declare pressed: number;

  #pointers = new Map<number, number>();
  #gestures = [0, 1, 2, 3].map(
    (i) =>
      new KnobGesture(
        () => {
          const d = this.dials[i];
          return { value: d?.value ?? 0, range: BYTE_RANGE, reset: d?.reset ?? 0 };
        },
        (value) => this.#fire("dial", { index: i, value }),
      ),
  );

  static styles = [
    base,
    css`
      :host {
        display: block;
        --body: #4a4b4f;
        --seam: #2b2c2f;
        --key: #77787c;
        --key-off: #626367;
        --key-edge: #2a2b2e;
        --led: #29292c;
        --black: #161719;
        --print: #b7b9bc;
        --well: #2c2d30;
        --well-edge: #18191b;
        /* the prints on the keys and the top edge */
        --mark: #c9c8cd;
        --lit: #f4f4f3;
        --value: #f1f1ef;
      }
      svg {
        width: 100%;
        height: auto;
        display: block;
        touch-action: none;
        user-select: none;
        -webkit-user-select: none;
      }
      .body {
        fill: var(--body);
        stroke: var(--seam);
        stroke-width: 1.5;
      }
      .seam {
        stroke: var(--seam);
        stroke-width: 1.6;
      }
      .print {
        fill: var(--print);
        font-family: var(--font);
        font-stretch: 75%;
        font-weight: 600;
        letter-spacing: 0.04em;
      }
      .mark {
        fill: none;
        stroke: var(--mark);
        stroke-width: 1.4;
        stroke-linecap: butt;
        stroke-linejoin: miter;
        pointer-events: none;
      }
      .mark.band {
        stroke-width: 1.7;
      }
      .mark .dot {
        fill: var(--mark);
        stroke: none;
      }
      .grille {
        fill: #1d1e20;
      }
      .enc {
        cursor: ns-resize;
        outline: none;
      }
      .hit {
        fill: transparent;
      }
      .well {
        fill: var(--well);
        stroke: var(--well-edge);
        stroke-width: 3;
      }
      .enc:focus-visible .well {
        stroke: var(--focus);
      }
      .rim {
        fill: none;
        stroke: rgb(255 255 255 / 0.07);
        stroke-width: 3;
      }
      .arc {
        fill: none;
        stroke-width: 3;
        stroke-linecap: round;
      }
      .line {
        stroke-width: 5;
        stroke-linecap: round;
      }
      .socket {
        fill: rgb(0 0 0 / 0.38);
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
      .arc.green,
      .arc.blue,
      .arc.yellow,
      .arc.red {
        fill: none;
      }
      .value {
        fill: var(--value);
        font-family: var(--font-data);
        font-size: 14px;
      }
      .led {
        fill: var(--led);
      }
      .key circle.cap {
        fill: var(--key);
        stroke: var(--key-edge);
        stroke-width: 1.5;
        transition: fill 50ms;
      }
      .key.off circle.cap {
        fill: var(--key-off);
      }
      .key.black circle.cap {
        fill: var(--black);
        stroke: #0c0c0d;
      }
      .key text {
        fill: #ededeb;
        font-family: var(--font);
        font-weight: 600;
        font-size: 15px;
        pointer-events: none;
      }
      .key.lit circle.cap {
        fill: var(--lit);
      }
      .key.lit .led {
        fill: var(--ink-on-lit, #111214);
      }
      .key.lit text {
        fill: #111214;
      }
      /* − or + while the octave is below or above 0 */
      .key.oct.on .mark {
        stroke: var(--lit);
        stroke-width: 1.8;
      }
      .key.lit .mark {
        stroke: #111214;
      }
      .key.play,
      .key.oct {
        cursor: pointer;
        outline: none;
      }
      .key.oct:focus-visible circle.cap {
        stroke: var(--focus);
        stroke-width: 3;
      }
    `,
  ];

  constructor() {
    super();
    this.dials = [];
    this.held = [];
    this.octave = 0;
    this.drum = false;
    this.engine = "";
    this.pressed = 0;
  }

  connectedCallback(): void {
    super.connectedCallback();
    addEventListener("pointerup", this.#release);
    addEventListener("pointercancel", this.#release);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    removeEventListener("pointerup", this.#release);
    removeEventListener("pointercancel", this.#release);
  }

  #fire(name: string, detail: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  /* ---- the top band ----------------------------------------------------------------------------------------- */

  #band() {
    const dots = [];
    for (let row = 0; row < 2; row++) {
      for (let k = 0; k < 4; k++)
        dots.push(svg`<circle class="grille" cx=${104 + k * 11} cy=${60 + row * 11} r="2.2" />`);
    }
    // the top edge's keys, printed above columns 1–4: project, mixer, tempo, screen
    const top = BAND_MARKS.map((m, i) => svg`<g class="mark band" transform=${`translate(${colX(i + 1)} 0)`}>${m}</g>`);
    return svg`${top}${dots}
      ${[0, 1, 2, 3].map((i) => svg`<line class="seam" x1=${(ENCODER_COL + 2 * i) * COL} y1="0" x2=${(ENCODER_COL + 2 * i) * COL} y2=${BAND_H} />`)}
      ${[0, 1, 2, 3].map((i) => this.#encoder(i))}`;
  }

  #encoder(i: number) {
    const d = this.dials[i];
    if (!d) return nothing;
    const g = this.#gestures[i]!;
    const cx = encoderX(i);
    const cy = WELL_Y;
    const colour = ENCODER_COLOURS[i]!;
    const angle = knobAngle(BYTE_RANGE, d.value);
    const [ax, ay] = polar(cx, cy, WELL_R - 10, angle);
    const [bx, by] = polar(cx, cy, WELL_R - 10, angle + 180);
    const left = (ENCODER_COL + 2 * i) * COL;
    return svg`<g class="enc" tabindex="0" role="slider" aria-label=${`${colour} encoder: ${d.label}`}
        aria-valuemin="0" aria-valuemax="255" aria-valuenow=${d.value} aria-valuetext=${d.display}
        @pointerdown=${g.down} @pointermove=${g.move} @pointerup=${g.up} @pointercancel=${g.up}
        @wheel=${g.wheel} @keydown=${g.keydown} @keyup=${g.keyup} @dblclick=${g.dblclick}>
      <rect class="hit" x=${left} y="0" width=${2 * COL} height=${BAND_H} />
      <circle class="well" cx=${cx} cy=${cy} r=${WELL_R} />
      <path class="rim" d=${arcPath(cx, cy, WELL_R - 5.5, -135, 135)} />
      <path class=${`arc ${colour}`} d=${arcPath(cx, cy, WELL_R - 5.5, d.bipolar ? 0 : -135, angle)} />
      <line class=${`line ${colour}`} x1=${ax} y1=${ay} x2=${bx} y2=${by} />
      <circle class=${`hub ${colour}`} cx=${cx} cy=${cy} r="13.5" />
      <path class="socket" d=${crossPath(cx, cy, 8, 4.6, angle)} />
      <circle class="led" cx=${left + 11} cy=${BAND_H - 11} r="2.4" />
      <text class="value" x=${cx} y=${WELL_Y + WELL_R + 20} text-anchor="middle">${d.display}</text>
      <text class="print" x=${cx} y=${WELL_Y + WELL_R + 37} font-size="13" text-anchor="middle">${d.label}</text>
    </g>`;
  }

  /* ---- keys ------------------------------------------------------------------------------------------------- */

  #keyDown(e: PointerEvent, index: number): void {
    if (e.button > 0) return;
    e.preventDefault();
    (e.target as Element).releasePointerCapture?.(e.pointerId);
    this.#pointers.set(e.pointerId, index);
    this.#fire("key-down", { index, velocity: keyVelocity(e.shiftKey) });
  }

  #keyEnter(e: PointerEvent, index: number): void {
    const was = this.#pointers.get(e.pointerId);
    if (was === undefined || was === index) return;
    if (was >= 0) this.#fire("key-up", { index: was });
    this.#pointers.set(e.pointerId, index);
    this.#fire("key-down", { index, velocity: keyVelocity(e.shiftKey) });
  }

  #keyLeave(e: PointerEvent, index: number): void {
    if (this.#pointers.get(e.pointerId) !== index) return;
    this.#pointers.set(e.pointerId, -1);
    this.#fire("key-up", { index });
  }

  #release = (e: PointerEvent) => {
    this.pressed = 0;
    const was = this.#pointers.get(e.pointerId);
    if (was === undefined) return;
    this.#pointers.delete(e.pointerId);
    if (was >= 0) this.#fire("key-up", { index: was });
  };

  /** One of the 24 playing keys: white on the bottom row, black on the seams of the middle row. */
  #playKey(index: number, black: boolean) {
    const x = black ? (WHITE_COL + blackAfter(index) + 1) * COL : colX(WHITE_COL + WHITE_KEYS.indexOf(index));
    const y = black ? ROW_Y[1] : ROW_Y[2];
    const note = keyNote(index, this.octave, this.drum);
    const lit = this.held.includes(note);
    const n = BLACK_KEYS.indexOf(index);
    const hit = black
      ? svg`<circle class="hit" cx=${x} cy=${y} r=${0.38 * COL} />`
      : svg`<rect class="hit" x=${x - COL / 2} y=${ROW_Y[1] + 0.37 * COL} width=${COL} height=${DEVICE_H - ROW_Y[1] - 0.37 * COL} />`;
    return svg`<g class=${`key play ${black ? "black" : "white"}${lit ? " lit" : ""}`} role="button" tabindex="-1"
        aria-label=${`key ${noteName(note)}`} aria-pressed=${lit ? "true" : "false"}
        @pointerdown=${(e: PointerEvent) => this.#keyDown(e, index)}
        @pointerenter=${(e: PointerEvent) => this.#keyEnter(e, index)}
        @pointerleave=${(e: PointerEvent) => this.#keyLeave(e, index)}>
      ${hit}
      <circle class="cap" cx=${x} cy=${y} r=${KEY_R} />
      ${black ? svg`<text x=${x} y=${y + 5.5} text-anchor="middle">${(n + 1) % 10}</text>` : svg`<circle class="led" cx=${x} cy=${y} r="2.6" />`}
    </g>`;
  }

  /** − and +: the octave, as on the device (their mark lights while the octave is below or above 0). */
  #octaveKey(delta: -1 | 1) {
    const x = colX(delta < 0 ? 0 : 1);
    const y = ROW_Y[2];
    const on = delta < 0 ? this.octave < 0 : this.octave > 0;
    const lit = this.pressed === delta;
    const press = () => {
      this.pressed = delta;
      this.#fire("octave", { delta });
    };
    return svg`<g class=${`key oct${on ? " on" : ""}${lit ? " lit" : ""}`} role="button" tabindex="0"
        aria-label=${`octave ${delta < 0 ? "down" : "up"} (octave ${this.octave > 0 ? "+" : ""}${this.octave})`}
        @pointerdown=${(e: PointerEvent) => {
          if (e.button > 0) return;
          e.preventDefault();
          press();
        }}
        @keydown=${(e: KeyboardEvent) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) press();
        }}
        @keyup=${() => {
          this.pressed = 0;
        }}>
      <rect class="hit" x=${x - COL / 2} y=${ROW_Y[1] + 0.37 * COL} width=${COL} height=${DEVICE_H - ROW_Y[1] - 0.37 * COL} />
      <circle class="cap" cx=${x} cy=${y} r=${KEY_R} />
      ${mark(x, y, delta < 0 ? "minus" : "plus")}
    </g>`;
  }

  /** Every key that doesn't play here: the track keys, record / play / stop, shift. */
  #inertKeys() {
    const keys: Array<readonly [number, number, Mark | null]> = [];
    for (let c = 1; c < COLUMNS; c++) keys.push([c, 0, null]);
    keys.push(...LEFT_KEYS);
    return keys.map(([c, row, m]) => {
      const x = colX(c);
      const y = ROW_Y[row as 0 | 1 | 2];
      return svg`<g class="key off" aria-hidden="true">
        <circle class="cap" cx=${x} cy=${y} r=${KEY_R} />
        ${m ? mark(x, y, m) : svg`<circle class="led" cx=${x} cy=${y} r="2.6" />`}
      </g>`;
    });
  }

  render() {
    const seams = Array.from(
      { length: COLUMNS - 1 },
      (_, k) => svg`<line class="seam" x1=${(k + 1) * COL} y1=${BAND_H} x2=${(k + 1) * COL} y2=${DEVICE_H} />`,
    );
    return html`<svg viewBox=${`0 0 ${DEVICE_W} ${DEVICE_H}`} role="group" aria-label=${`OP-Z: ${this.engine}`}>
      <rect class="body" x="0.75" y="0.75" width=${DEVICE_W - 1.5} height=${DEVICE_H - 1.5} />
      <line class="seam" x1="0" y1=${BAND_H} x2=${DEVICE_W} y2=${BAND_H} />
      ${seams} ${this.#band()} ${this.#inertKeys()} ${this.#octaveKey(-1)} ${this.#octaveKey(1)}
      ${WHITE_KEYS.map((i) => this.#playKey(i, false))} ${BLACK_KEYS.map((i) => this.#playKey(i, true))}
    </svg>`;
  }
}

customElements.define("oz-opz", OzOpz);

declare global {
  interface HTMLElementTagNameMap {
    "oz-opz": OzOpz;
  }
}
