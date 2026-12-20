import { arcPath, BYTE_RANGE, crossPath, knobAngle, pixelsPerStep, polar, wheelSteps } from "@zoon/core/play/dial.ts";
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
  type Layout,
  layoutEncoderX,
  layoutFor,
  ROW_Y,
  STEP_KEYS,
  stepRadius,
  stepX,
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
  /** A dial that does nothing on this page (the hold-track page's note length): drawn, its name dimmed, no value. */
  inert?: boolean;
}

/** A white key's LED: lit (a preset there), or blinking (the preset loaded). */
export type KeyLed = "on" | "blink";
/** What the source switch shows: none, or which source plays. */
export type SourceKind = "" | "lead" | "loop";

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
/** The keys left of the keyboard with a mark: [column, row, mark] (− and + are the octave keys). */
const LEFT_KEYS: ReadonlyArray<readonly [number, number, Exclude<Mark, "minus" | "plus">]> = [
  [0, 0, "track"],
  [0, 1, "record"],
  [1, 1, "play"],
  [2, 1, "stop"],
  [2, 2, "shift"],
];
/** The keys held while pressed (their events fire on press and release). */
type HoldKey = "track" | "shift";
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

/**
 * The emulator mode's ids (`os`): OS 1.2.45's key ids and its LED buffer's order. The 16 step keys are 0–15, the 14
 * white keys 16–29 (F3…E5) and the 10 black keys 30–39 (1…0), as keys and as LEDs. The top edge's four keys have no
 * LED: LEDs 40–43 are the encoders'.
 */
const OS_KEY = {
  project: 40,
  mixer: 41,
  tempo: 42,
  screen: 43,
  shift: 44,
  plus: 45,
  minus: 46,
  stop: 47,
  record: 48,
  play: 49,
  track: 50,
} as const;
const OS_BAND_KEYS = [OS_KEY.project, OS_KEY.mixer, OS_KEY.tempo, OS_KEY.screen] as const;
const OS_BAND_NAMES = ["project", "mixer", "tempo", "screen"] as const;
const OS_LED_ENCODER = 40;
const OS_LED_MIC = 51;
const OS_LED_POWER = 52;
/**
 * With no dials given, the encoder's line turns this much a step, a byte's share of the dial's travel (the device's
 * encoders are endless: the angle only answers the hand).
 */
const OS_DETENT_DEG = 270 / 255;

/**
 * An LED: unlit, a dark dot; lit in `colour`, a glow around a brighter core with a small highlight, so every colour
 * (the purple and orange pages too) reads on the dark body.
 */
function light(x: number, y: number, r: number, colour: string | null | undefined) {
  if (!colour) return svg`<circle class="led" cx=${x} cy=${y} r=${r} />`;
  return svg`<g class="light" style=${`--c: ${colour}`}>
    <circle class="glow" cx=${x} cy=${y} r=${r * 3} />
    <circle class="core" cx=${x} cy=${y} r=${r * 1.45} />
    <circle class="shine" cx=${x - r * 0.35} cy=${y - r * 0.35} r=${r * 0.55} />
  </g>`;
}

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
 *
 * The app's player turns on the rest (the lab leaves them off): `compact` draws the half for a narrow screen (one
 * octave from `keyBase`, the 16 step keys squeezed); `leds` light each encoder's LED; `controls` makes track and shift
 * (`track` and `shift` {down}), play and stop (`play`, `stop`) and the 16 step keys (`step` {index}) live, lit by
 * `trackHeld`, `shiftHeld`, `playing` and `steps` (each step's LED colour); `keyLeds` light the white keys' LEDs;
 * `marks` lights − and + instead of the octave; `source` draws the lead/loop switch left of the encoders (`source`
 * {kind}).
 *
 * The emulator's mode (`os`, the firmware emulator's Web UI) draws the whole device as the OS drives it, and none of
 * the above applies: `lights` holds the 53 LEDs' colours in the OS's order (null: unlit, blinking is the caller's), every
 * key is live by its OS id (`os-key` {id, down}, a right click `os-latch` {id}), the top edge's four prints included,
 * `down` draws the keys held and `latched` the keys latched, and the encoders turn relatively (`os-turn` {index,
 * delta}) at the lab's knob speed: a step a pixel dragged right or up (Shift a quarter), four a wheel notch, one an
 * arrow. Given `dials` (the page the OS's dials are on), each encoder turns to its knob's
 * value and shows it and its name under it, kept readable when the drawing is scaled down.
 */
export class OzOpz extends LitElement {
  static properties = {
    dials: { attribute: false },
    held: { attribute: false },
    octave: { type: Number },
    drum: { type: Boolean },
    engine: {},
    compact: { type: Boolean },
    keyBase: { type: Number },
    leds: { attribute: false },
    controls: { type: Boolean },
    trackHeld: { type: Boolean },
    shiftHeld: { type: Boolean },
    playing: { type: Boolean },
    steps: { attribute: false },
    keyLeds: { attribute: false },
    marks: { attribute: false },
    source: {},
    pressed: { state: true },
    os: { type: Boolean },
    lights: { attribute: false },
    down: { attribute: false },
    latched: { attribute: false },
  };
  declare dials: DialView[];
  declare held: number[];
  declare octave: number;
  declare drum: boolean;
  declare engine: string;
  declare compact: boolean;
  /** The first key drawn when compact (0 or 12). */
  declare keyBase: number;
  /** Each encoder's LED colour (a CSS colour), unlit when absent. */
  declare leds: Array<string | null>;
  declare controls: boolean;
  declare trackHeld: boolean;
  declare shiftHeld: boolean;
  declare playing: boolean;
  /** Each step key's LED colour (a CSS colour), unlit when absent. */
  declare steps: Array<string | null>;
  declare keyLeds: Readonly<Record<number, KeyLed>>;
  /** − and + lit, instead of the octave's sign. */
  declare marks: { minus: boolean; plus: boolean } | null;
  declare source: SourceKind;
  /** The octave key (−1, 1) or stop (2) pressed: lit while held. */
  declare pressed: number;
  /** The emulator's mode: the device as the OS drives it. */
  declare os: boolean;
  /** The OS's 53 LEDs (a CSS colour, null when unlit). */
  declare lights: ReadonlyArray<string | null>;
  /** OS key ids held. */
  declare down: readonly number[];
  /** OS key ids latched (held until released by a second right click). */
  declare latched: readonly number[];

  #pointers = new Map<number, number>();
  /** The emulator's mode: the OS key each pointer holds, the encoder a pointer turns and the lines' angles. */
  #osPointers = new Map<number, number>();
  /** A drag on an encoder: where it started and the steps it sent so far (the lab's knob speed). */
  #osTurn: { pointerId: number; index: number; x: number; y: number; sent: number } | null = null;
  /** Wheel pixels not yet a step, per encoder. */
  #osWheel = [0, 0, 0, 0];
  #osAngles = [0, 0, 0, 0];
  /** The drawing's rendered width over its viewBox's: below 1 when scaled down. */
  #scale = 1;
  #resize: ResizeObserver | null = null;
  #holds = new Map<number, HoldKey>();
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
      .key.ctl {
        cursor: pointer;
      }
      .key.ctl.lit circle.cap {
        fill: var(--lit);
      }
      .key.ctl.lit .mark {
        stroke: #111214;
      }
      .key.ctl.lit .mark .dot {
        fill: #111214;
      }
      /* play while the sequencer runs */
      .key.ctl.on .mark {
        stroke: var(--lit);
        fill: var(--lit);
        stroke-width: 1.8;
      }
      .led.on {
        fill: var(--led-white);
      }
      .light {
        pointer-events: none;
      }
      .light .glow {
        fill: var(--c);
        opacity: 0.38;
      }
      .light .core {
        fill: var(--c);
        stroke: rgb(255 255 255 / 0.45);
        stroke-width: 0.8;
      }
      .light .shine {
        fill: #fff;
        opacity: 0.5;
      }
      .led.blink {
        fill: var(--led-white);
        animation: blink 0.8s steps(1) infinite;
      }
      .key.lit .led.on,
      .key.lit .led.blink {
        fill: #111214;
      }
      @keyframes blink {
        50% {
          fill: var(--led);
        }
      }
      .enc.inert .print.dim {
        opacity: 0.55;
      }
      .source .half {
        cursor: pointer;
        outline: none;
      }
      .source .track {
        fill: var(--well);
        stroke: var(--well-edge);
        stroke-width: 2;
      }
      .source .thumb {
        fill: var(--lit);
      }
      .source .half.on .print {
        fill: #111214;
      }
      .source .half:focus-visible .thumb {
        stroke: var(--focus);
        stroke-width: 3;
      }
      /* the emulator's mode */
      .key.os {
        cursor: pointer;
      }
      .key.os.down circle.cap {
        fill: #5e5f63;
      }
      .key.os.black.down circle.cap {
        fill: #2c2d30;
      }
      .key.os.latched circle.cap {
        stroke: var(--lit);
        stroke-width: 2.5;
      }
      .band-key {
        cursor: pointer;
      }
      .band-key .frame {
        fill: transparent;
        stroke: transparent;
        stroke-width: 1.5;
      }
      .band-key.down .mark,
      .band-key.latched .mark {
        stroke: var(--lit);
      }
      .band-key.down .mark .dot,
      .band-key.latched .mark .dot {
        fill: var(--lit);
      }
      .band-key.latched .frame {
        stroke: var(--lit);
      }
      .enc.os:focus-visible .well {
        stroke: var(--focus);
      }
      .value.os {
        font-family: var(--font);
        font-stretch: 87.5%;
        font-weight: 600;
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
    this.compact = false;
    this.keyBase = 0;
    this.leds = [];
    this.controls = false;
    this.trackHeld = false;
    this.shiftHeld = false;
    this.playing = false;
    this.steps = [];
    this.keyLeds = {};
    this.marks = null;
    this.source = "";
    this.pressed = 0;
    this.os = false;
    this.lights = [];
    this.down = [];
    this.latched = [];
  }

  get #layout(): Layout {
    return layoutFor(this.compact);
  }

  connectedCallback(): void {
    super.connectedCallback();
    addEventListener("pointerup", this.#release);
    addEventListener("pointercancel", this.#release);
    // the emulator's readouts keep a readable size when the drawing is scaled down
    if (typeof ResizeObserver !== "undefined") {
      this.#resize = new ResizeObserver(([e]) => {
        const k = (e?.contentRect.width ?? DEVICE_W) / DEVICE_W;
        if (k > 0 && Math.abs(k - this.#scale) > 0.02) {
          this.#scale = k;
          if (this.os) this.requestUpdate();
        }
      });
      this.#resize.observe(this);
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    removeEventListener("pointerup", this.#release);
    removeEventListener("pointercancel", this.#release);
    this.#resize?.disconnect();
    this.#resize = null;
  }

  #fire(name: string, detail: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  /* ---- the top band ----------------------------------------------------------------------------------------- */

  #band() {
    const l = this.#layout;
    const dots = [];
    const top = [];
    if (!l.compact) {
      for (let row = 0; row < 2; row++) {
        for (let k = 0; k < 4; k++)
          dots.push(svg`<circle class="grille" cx=${104 + k * 11} cy=${60 + row * 11} r="2.2" />`);
      }
      // the top edge's keys, printed above columns 1–4: project, mixer, tempo, screen
      top.push(
        ...BAND_MARKS.map((m, i) => svg`<g class="mark band" transform=${`translate(${colX(i + 1)} 0)`}>${m}</g>`),
      );
    }
    return svg`${top}${dots}
      ${[0, 1, 2, 3].map((i) => svg`<line class="seam" x1=${(l.encoderCol + 2 * i) * COL} y1="0" x2=${(l.encoderCol + 2 * i) * COL} y2=${BAND_H} />`)}
      ${[0, 1, 2, 3].map((i) => this.#encoder(i))} ${this.#switch()}`;
  }

  /** The source switch, left of the encoders: lead or loop, the one playing lit (smaller when compact). */
  #switch() {
    if (!this.source) return nothing;
    const l = this.#layout;
    const w = l.compact ? 108 : 140;
    const h = l.compact ? 32 : 38;
    const x0 = (l.compact ? COL : (l.encoderCol - 1.5) * COL) - w / 2;
    const y0 = WELL_Y - h / 2;
    const halves = (["lead", "loop"] as const).map((kind, k) => {
      const hw = w / 2;
      const hh = h;
      const x = x0 + k * hw;
      const y = y0;
      const on = this.source === kind;
      return svg`<g class=${`half${on ? " on" : ""}`} role="radio" tabindex=${on ? 0 : -1} aria-checked=${on ? "true" : "false"}
          aria-label=${kind}
          @pointerdown=${(e: PointerEvent) => {
            if (e.button > 0) return;
            e.preventDefault();
            this.#fire("source", { kind });
          }}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key !== "Enter" && e.key !== " " && !e.key.startsWith("Arrow")) return;
            e.preventDefault();
            e.stopPropagation();
            this.#fire("source", { kind: e.key.startsWith("Arrow") ? (kind === "lead" ? "loop" : "lead") : kind });
          }}>
        <rect class="hit" x=${x} y=${y} width=${hw} height=${hh} />
        ${on ? svg`<rect class="thumb" x=${x + 4} y=${y + 4} width=${hw - 8} height=${hh - 8} rx=${(Math.min(hw, hh) - 8) / 2} />` : nothing}
        <text class="print" x=${x + hw / 2} y=${y + hh / 2 + 5} font-size=${l.compact ? 13 : 14} text-anchor="middle">${kind}</text>
      </g>`;
    });
    return svg`<g class="source" role="radiogroup" aria-label="source">
      <rect class="track" x=${x0} y=${y0} width=${w} height=${h} rx=${Math.min(w, h) / 2} />${halves}
    </g>`;
  }

  #encoder(i: number) {
    const d = this.dials[i];
    if (!d) return nothing;
    const g = this.#gestures[i]!;
    const l = this.#layout;
    const cx = layoutEncoderX(l, i);
    const cy = WELL_Y;
    const colour = ENCODER_COLOURS[i]!;
    const left = (l.encoderCol + 2 * i) * COL;
    const led = light(left + 11, BAND_H - 11, 2.4, this.leds[i]);
    if (d.inert) {
      const [ax, ay] = polar(cx, cy, WELL_R - 10, 0);
      const [bx, by] = polar(cx, cy, WELL_R - 10, 180);
      return svg`<g class="enc inert" aria-label=${`${colour} encoder: ${d.label}, not used here`} role="img">
        <circle class="well" cx=${cx} cy=${cy} r=${WELL_R} />
        <path class="rim" d=${arcPath(cx, cy, WELL_R - 5.5, -135, 135)} />
        <line class=${`line ${colour}`} x1=${ax} y1=${ay} x2=${bx} y2=${by} />
        <circle class=${`hub ${colour}`} cx=${cx} cy=${cy} r="13.5" />
        <path class="socket" d=${crossPath(cx, cy, 8, 4.6, 0)} />
        ${led}
        <text class="print dim" x=${cx} y=${WELL_Y + WELL_R + 37} font-size="13" text-anchor="middle">${d.label}</text>
      </g>`;
    }
    const angle = knobAngle(BYTE_RANGE, d.value);
    const [ax, ay] = polar(cx, cy, WELL_R - 10, angle);
    const [bx, by] = polar(cx, cy, WELL_R - 10, angle + 180);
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
      ${led}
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
    const osKey = this.#osPointers.get(e.pointerId);
    if (osKey !== undefined) {
      this.#osPointers.delete(e.pointerId);
      this.#fire("os-key", { id: osKey, down: false });
    }
    if (this.#osTurn?.pointerId === e.pointerId) this.#osTurn = null;
    this.pressed = 0;
    const hold = this.#holds.get(e.pointerId);
    if (hold) {
      this.#holds.delete(e.pointerId);
      this.#fire(hold, { down: false });
    }
    const was = this.#pointers.get(e.pointerId);
    if (was === undefined) return;
    this.#pointers.delete(e.pointerId);
    if (was >= 0) this.#fire("key-up", { index: was });
  };

  /** One of the 24 playing keys: white on the bottom row, black on the seams of the middle row. */
  #playKey(index: number, black: boolean) {
    const first = this.#firstKey();
    const skip = first ? WHITE_KEYS.indexOf(first) : 0;
    const x = black
      ? (WHITE_COL + blackAfter(index) - skip + 1) * COL
      : colX(WHITE_COL + WHITE_KEYS.indexOf(index) - skip);
    const y = black ? ROW_Y[1] : ROW_Y[2];
    const note = keyNote(index, this.octave, this.drum);
    const lit = this.held.includes(note);
    const led = black ? undefined : this.keyLeds[index];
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
      ${black ? svg`<text x=${x} y=${y + 5.5} text-anchor="middle">${(n + 1) % 10}</text>` : svg`<circle class=${`led${led ? ` ${led}` : ""}`} cx=${x} cy=${y} r="2.6" />`}
    </g>`;
  }

  /** The first key drawn: 0, or the half `keyBase` picks when compact. */
  #firstKey(): number {
    return this.#layout.compact && this.keyBase >= 12 ? 12 : 0;
  }

  /** The playing keys drawn: all 24, or the 12 of one octave when compact. */
  #drawnKeys(): number[] {
    const first = this.#firstKey();
    return Array.from({ length: this.#layout.keys }, (_, i) => first + i);
  }

  /** − and +: the octave, as on the device (their mark lights while the octave is below or above 0). */
  #octaveKey(delta: -1 | 1) {
    const x = colX(delta < 0 ? 0 : 1);
    const y = ROW_Y[2];
    const on = this.marks
      ? delta < 0
        ? this.marks.minus
        : this.marks.plus
      : delta < 0
        ? this.octave < 0
        : this.octave > 0;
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

  /** The 16 step keys on the top row: their LEDs, live with `controls` (`step` {index}). */
  #stepKeys() {
    const l = this.#layout;
    const r = stepRadius(l, KEY_R);
    return Array.from({ length: STEP_KEYS }, (_, i) => {
      const x = stepX(l, i);
      const y = ROW_Y[0];
      const led = this.steps[i];
      const dot = light(x, y, l.compact ? 2.2 : 2.6, led);
      if (!this.controls) {
        return svg`<g class="key off" aria-hidden="true"><circle class="cap" cx=${x} cy=${y} r=${r} />${dot}</g>`;
      }
      return svg`<g class="key off ctl" role="button" tabindex="-1" aria-label=${`step ${i + 1}`}
          @pointerdown=${(e: PointerEvent) => {
            if (e.button > 0) return;
            e.preventDefault();
            this.#fire("step", { index: i });
          }}>
        <circle class="hit" cx=${x} cy=${y} r=${r + 4} />
        <circle class="cap" cx=${x} cy=${y} r=${r} />${dot}
      </g>`;
    });
  }

  /** track, record, play, stop and shift: drawn, and live with `controls` (record stays inert). */
  #leftKeys() {
    return LEFT_KEYS.map(([c, row, m]) => {
      const x = colX(c);
      const y = ROW_Y[row];
      const live = this.controls && m !== "record";
      const lit =
        (m === "track" && this.trackHeld) || (m === "shift" && this.shiftHeld) || (m === "stop" && this.pressed === 2);
      const on = m === "play" && this.playing;
      const cap = svg`<circle class="cap" cx=${x} cy=${y} r=${KEY_R} />${mark(x, y, m)}`;
      if (!live) return svg`<g class="key off" aria-hidden="true">${cap}</g>`;
      const down = (e: PointerEvent) => {
        if (e.button > 0) return;
        e.preventDefault();
        if (m === "track" || m === "shift") {
          this.#holds.set(e.pointerId, m);
          this.#fire(m, { down: true });
        } else {
          if (m === "stop") this.pressed = 2;
          this.#fire(m, {});
        }
      };
      return svg`<g class=${`key off ctl${lit ? " lit" : ""}${on ? " on" : ""}`} role="button" tabindex="-1"
          aria-label=${m} aria-pressed=${m === "play" ? (this.playing ? "true" : "false") : nothing}
          @pointerdown=${down}>
        <circle class="hit" cx=${x} cy=${y} r=${KEY_R + 6} />${cap}
      </g>`;
    });
  }

  /* ---- the emulator's mode ---------------------------------------------------------------------------------- */

  #osKeyDown(e: PointerEvent, id: number): void {
    e.preventDefault();
    if (e.button === 2) {
      this.#fire("os-latch", { id });
      return;
    }
    if (e.button > 0) return;
    this.#osPointers.set(e.pointerId, id);
    this.#fire("os-key", { id, down: true });
  }

  #osClass(id: number): string {
    return `${this.down.includes(id) ? " down" : ""}${this.latched.includes(id) ? " latched" : ""}`;
  }

  /** A round key by its OS id: its cap, its LED (`led`: the OS LED id) and what is printed on it. */
  #osKey(id: number, x: number, y: number, label: string, print: unknown, led: number | null, kind = "") {
    return svg`<g class=${`key off os${kind ? ` ${kind}` : ""}${this.#osClass(id)}`} role="button" tabindex="-1"
        aria-label=${label} aria-pressed=${this.down.includes(id) || this.latched.includes(id) ? "true" : "false"}
        @pointerdown=${(e: PointerEvent) => this.#osKeyDown(e, id)}>
      <circle class="hit" cx=${x} cy=${y} r=${KEY_R + 6} />
      <circle class="cap" cx=${x} cy=${y} r=${KEY_R} />
      ${led === null ? nothing : light(x, y, 2.6, this.lights[led])}${print}
    </g>`;
  }

  #osTurnBy(index: number, delta: number): void {
    if (!delta) return;
    this.#osAngles[index] = (this.#osAngles[index] ?? 0) + delta * OS_DETENT_DEG;
    this.requestUpdate();
    this.#fire("os-turn", { index, delta });
  }

  /**
   * An OS-mode readout: the value (or the knob's name) as wide as its encoder's column at most, squeezed to fit rather
   * than spilling into the next one.
   */
  #fit(text: string, size: number, em: number) {
    const room = 2 * COL - 10;
    return text.length * size * em > room ? room : nothing;
  }

  #osEncoder(i: number) {
    const d = this.dials[i];
    // scaled down (a narrow window), the well shrinks and lifts so two readable lines fit under it
    const small = this.#scale < 0.65;
    const cy = small ? 46 : WELL_Y;
    const r = small ? 36 : WELL_R;
    const cx = encoderX(i);
    const colour = ENCODER_COLOURS[i]!;
    const left = (ENCODER_COL + 2 * i) * COL;
    const angle = d ? (d.inert ? 0 : knobAngle(BYTE_RANGE, d.value)) : (this.#osAngles[i] ?? 0);
    const [ax, ay] = polar(cx, cy, r - 10, angle);
    const [bx, by] = polar(cx, cy, r - 10, angle + 180);
    const fv = Math.max(15, 11 / this.#scale);
    const fl = Math.max(13, 10 / this.#scale);
    const vy = cy + r + 4 + fv * 0.82;
    const ly = vy + fl * 1.08;
    const readouts = d
      ? svg`${
          d.inert
            ? nothing
            : svg`<text class="value os" x=${cx} y=${vy} style=${`font-size: ${fv}px`} text-anchor="middle"
            textLength=${this.#fit(d.display, fv, 0.52)} lengthAdjust="spacingAndGlyphs">${d.display}</text>`
        }
          <text class=${`print${d.inert ? " dim" : ""}`} x=${cx} y=${d.inert ? vy : ly} style=${`font-size: ${fl}px`} text-anchor="middle"
            textLength=${this.#fit(d.label, fl, 0.46)} lengthAdjust="spacingAndGlyphs">${d.label}</text>`
      : nothing;
    return svg`<g class=${`enc os${d?.inert ? " inert" : ""}`} tabindex="0" role="slider"
        aria-label=${d ? `${colour} encoder: ${d.label}` : `${colour} encoder`}
        aria-valuetext=${d && !d.inert ? d.display : nothing}
        @pointerdown=${(e: PointerEvent) => {
          if (e.button > 0) return;
          e.preventDefault();
          (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
          this.#osTurn = { pointerId: e.pointerId, index: i, x: e.clientX, y: e.clientY, sent: 0 };
        }}
        @pointermove=${(e: PointerEvent) => {
          const t = this.#osTurn;
          if (!t || t.pointerId !== e.pointerId) return;
          // as the lab's knobs: a step a pixel right or up, a quarter of that with Shift, counted from the drag's start
          const dist = (e.clientX - t.x - (e.clientY - t.y)) * (e.shiftKey ? 0.25 : 1);
          const steps = Math.trunc(dist / pixelsPerStep(BYTE_RANGE));
          if (steps === t.sent) return;
          this.#osTurnBy(i, steps - t.sent);
          t.sent = steps;
        }}
        @wheel=${(e: WheelEvent) => {
          e.preventDefault();
          const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
          const { steps, acc } = wheelSteps(BYTE_RANGE, this.#osWheel[i] ?? 0, dy, e.shiftKey);
          this.#osWheel[i] = acc;
          this.#osTurnBy(i, steps);
        }}
        @keydown=${(e: KeyboardEvent) => {
          const step =
            e.key === "ArrowUp" || e.key === "ArrowRight" ? 1 : e.key === "ArrowDown" || e.key === "ArrowLeft" ? -1 : 0;
          if (!step) return;
          e.preventDefault();
          e.stopPropagation();
          this.#osTurnBy(i, step);
        }}>
      <rect class="hit" x=${left} y="0" width=${2 * COL} height=${BAND_H} />
      <circle class="well" cx=${cx} cy=${cy} r=${r} />
      <path class="rim" d=${arcPath(cx, cy, r - 5.5, -135, 135)} />
      ${d && !d.inert ? svg`<path class=${`arc ${colour}`} d=${arcPath(cx, cy, r - 5.5, d.bipolar ? 0 : -135, angle)} />` : nothing}
      <line class=${`line ${colour}`} x1=${ax} y1=${ay} x2=${bx} y2=${by} />
      <circle class=${`hub ${colour}`} cx=${cx} cy=${cy} r=${small ? 11.5 : 13.5} />
      <path class="socket" d=${crossPath(cx, cy, small ? 7 : 8, small ? 4 : 4.6, angle)} />
      ${readouts}
      ${light(left + 11, BAND_H - 11, 2.4, this.lights[OS_LED_ENCODER + i])}
    </g>`;
  }

  /** The top band: the speaker, the mic and power LEDs, the four keys printed on its edge, the encoders. */
  #osBand() {
    const dots = [];
    for (let row = 0; row < 2; row++) {
      for (let k = 0; k < 4; k++)
        dots.push(svg`<circle class="grille" cx=${104 + k * 11} cy=${60 + row * 11} r="2.2" />`);
    }
    const band = OS_BAND_KEYS.map((id, i) => {
      const x = colX(i + 1);
      return svg`<g class=${`band-key${this.#osClass(id)}`} role="button" tabindex="-1" aria-label=${OS_BAND_NAMES[i]}
          @pointerdown=${(e: PointerEvent) => this.#osKeyDown(e, id)}>
        <rect class="frame" x=${x - 16} y="6" width="32" height="26" rx="6" />
        <g class="mark band" transform=${`translate(${x} 0)`}>${BAND_MARKS[i]}</g>
      </g>`;
    });
    // the mic and power LEDs sit beside the speaker, drawn only while lit (unlit, they would read as grille holes)
    const mic = this.lights[OS_LED_MIC];
    const power = this.lights[OS_LED_POWER];
    return svg`${band}${dots}
      ${mic ? svg`<g aria-label="mic LED" role="img">${light(80, 60, 2.2, mic)}</g>` : nothing}
      ${power ? svg`<g aria-label="power LED" role="img">${light(80, 71, 2.2, power)}</g>` : nothing}
      ${[0, 1, 2, 3].map((i) => svg`<line class="seam" x1=${(ENCODER_COL + 2 * i) * COL} y1="0" x2=${(ENCODER_COL + 2 * i) * COL} y2=${BAND_H} />`)}
      ${[0, 1, 2, 3].map((i) => this.#osEncoder(i))}`;
  }

  #osRender() {
    const top = BAND_H;
    const seams = Array.from(
      { length: COLUMNS - 1 },
      (_, k) => svg`<line class="seam" x1=${(k + 1) * COL} y1=${top} x2=${(k + 1) * COL} y2=${DEVICE_H} />`,
    );
    const steps = Array.from({ length: STEP_KEYS }, (_, i) =>
      this.#osKey(i, colX(i + 1), ROW_Y[0], `step ${i + 1}`, nothing, i),
    );
    const left = [
      this.#osKey(OS_KEY.track, colX(0), ROW_Y[0], "track", mark(colX(0), ROW_Y[0], "track"), OS_KEY.track),
      this.#osKey(OS_KEY.record, colX(0), ROW_Y[1], "record", mark(colX(0), ROW_Y[1], "record"), OS_KEY.record),
      this.#osKey(OS_KEY.play, colX(1), ROW_Y[1], "play", mark(colX(1), ROW_Y[1], "play"), OS_KEY.play),
      this.#osKey(OS_KEY.stop, colX(2), ROW_Y[1], "stop", mark(colX(2), ROW_Y[1], "stop"), OS_KEY.stop),
      this.#osKey(OS_KEY.minus, colX(0), ROW_Y[2], "minus", mark(colX(0), ROW_Y[2], "minus"), OS_KEY.minus),
      this.#osKey(OS_KEY.plus, colX(1), ROW_Y[2], "plus", mark(colX(1), ROW_Y[2], "plus"), OS_KEY.plus),
      this.#osKey(OS_KEY.shift, colX(2), ROW_Y[2], "shift", mark(colX(2), ROW_Y[2], "shift"), OS_KEY.shift),
    ];
    const whites = WHITE_KEYS.map((index, k) =>
      this.#osKey(16 + k, colX(WHITE_COL + k), ROW_Y[2], `key ${noteName(keyNote(index, 0))}`, nothing, 16 + k),
    );
    const blacks = BLACK_KEYS.map((index, n) => {
      const x = (WHITE_COL + blackAfter(index) + 1) * COL;
      const digit = (n + 1) % 10;
      return this.#osKey(
        30 + n,
        x,
        ROW_Y[1],
        `black key ${digit}`,
        svg`<text x=${x} y=${ROW_Y[1] + 5.5} text-anchor="middle">${digit}</text>`,
        30 + n,
        "black",
      );
    });
    return html`<svg viewBox=${`0 0 ${DEVICE_W} ${DEVICE_H}`} role="group" aria-label="OP-Z"
        @contextmenu=${(e: Event) => e.preventDefault()}>
      <rect class="body" x="0.75" y="0.75" width=${DEVICE_W - 1.5} height=${DEVICE_H - 1.5} />
      <line class="seam" x1="0" y1=${BAND_H} x2=${DEVICE_W} y2=${BAND_H} />
      ${seams} ${this.#osBand()} ${steps} ${left} ${whites} ${blacks}
    </svg>`;
  }

  render() {
    if (this.os) return this.#osRender();
    const l = this.#layout;
    const top = (ROW_Y[0] + ROW_Y[1]) / 2;
    const seams = Array.from({ length: l.columns - 1 }, (_, k) =>
      l.compact && k > 0
        ? svg`<line class="seam" x1=${(k + 1) * COL} y1=${top} x2=${(k + 1) * COL} y2=${DEVICE_H} />`
        : svg`<line class="seam" x1=${(k + 1) * COL} y1=${BAND_H} x2=${(k + 1) * COL} y2=${DEVICE_H} />`,
    );
    const keys = this.#drawnKeys();
    return html`<svg viewBox=${`0 0 ${l.width} ${DEVICE_H}`} role="group" aria-label=${`OP-Z: ${this.engine}`}>
      <rect class="body" x="0.75" y="0.75" width=${l.width - 1.5} height=${DEVICE_H - 1.5} />
      <line class="seam" x1="0" y1=${BAND_H} x2=${l.width} y2=${BAND_H} />
      ${l.compact ? svg`<line class="seam" x1=${COL} y1=${top} x2=${l.width} y2=${top} />` : nothing}
      ${seams} ${this.#band()} ${this.#stepKeys()} ${this.#leftKeys()} ${this.#octaveKey(-1)} ${this.#octaveKey(1)}
      ${WHITE_KEYS.filter((i) => keys.includes(i)).map((i) => this.#playKey(i, false))}
      ${BLACK_KEYS.filter((i) => keys.includes(i)).map((i) => this.#playKey(i, true))}
    </svg>`;
  }
}

customElements.define("oz-opz", OzOpz);

declare global {
  interface HTMLElementTagNameMap {
    "oz-opz": OzOpz;
  }
}
