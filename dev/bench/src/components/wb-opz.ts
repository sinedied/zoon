import { css, html, LitElement, nothing, svg } from "lit";
import { base } from "../../../../app/src/styles/shared.ts";
import { arcPath, dialAngle, dragValue, keyValue, wheelValue } from "../model/dial.ts";
import { KEYS, keyboardLegend, keyNote, noteName } from "../model/keys.ts";

export interface DialView {
  label: string;
  value: number;
  display: string;
  bipolar: boolean;
  reset: number;
}

export interface TrackView {
  track: number;
  name: string;
  voices: number;
}

const DIAL_COLOURS = ["green", "blue", "yellow", "red"] as const;
const DIAL_X = [265, 365, 465, 565];
const DIAL_Y = 72;
const KEY_W = 58;
const KEY_STEP = 66;
const KEY_X0 = 40;
const BLACK_Y = 170;
const WHITE_Y = 236;
const KEY_H = 56;
/** Semitone from F → white key position in the octave, or the white key a black key follows. */
const WHITE_POS: Record<number, number> = { 0: 0, 2: 1, 4: 2, 6: 3, 7: 4, 9: 5, 11: 6 };
const BLACK_AFTER: Record<number, number> = { 1: 0, 3: 1, 5: 2, 8: 4, 10: 5 };

/** x of key `index` (0–23) on the drawing. */
function keyX(index: number): number {
  const s = index % 12;
  const o = Math.floor(index / 12);
  if (s in WHITE_POS) return KEY_X0 + (7 * o + WHITE_POS[s]!) * KEY_STEP;
  return KEY_X0 + (7 * o + BLACK_AFTER[s]!) * KEY_STEP + KEY_STEP / 2;
}

/**
 * The OP-Z drawn in SVG: speaker, volume, the four dials (green P1, blue P2, yellow filter, red resonance) with live
 * readouts, track keys with their voice counts, octave keys, and the 24 keys from F to E. Events: `dial`
 * {index, value}, `key-down`/`key-up` {index}, `octave` {delta}, `track` {track}, `volume` (0–255).
 */
export class WbOpz extends LitElement {
  static properties = {
    dials: { attribute: false },
    held: { attribute: false },
    octave: { type: Number },
    drum: { type: Boolean },
    tracks: { attribute: false },
    track: { type: Number },
    volume: { type: Number },
    engine: {},
  };
  declare dials: DialView[];
  declare held: number[];
  declare octave: number;
  declare drum: boolean;
  declare tracks: TrackView[];
  declare track: number;
  declare volume: number;
  declare engine: string;

  #drag: { id: number; dial: number; x: number; y: number; start: number } | null = null;
  #pointers = new Map<number, number>();

  static styles = [
    base,
    css`
      :host {
        display: block;
        --body: #d5d7da;
        --body-edge: #b4b7bb;
        --white-key: #f4f4f3;
        --white-ink: #111214;
        --black-key: #1b1c1f;
        --black-ink: #e9e9e7;
        --lit: var(--blue-fill);
        --print: #3d4045;
      }
      @media (prefers-color-scheme: dark) {
        :host {
          --body: #2a2c30;
          --body-edge: #3a3d42;
          --white-key: #d9dadc;
          --black-key: #0d0e10;
          --print: #b4b6ba;
        }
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
        stroke: var(--body-edge);
        stroke-width: 1.5;
      }
      .hole {
        fill: var(--body-edge);
      }
      text {
        font-family: var(--font);
        font-stretch: 75%;
        font-weight: 600;
        fill: var(--print);
        letter-spacing: 0.04em;
      }
      .readout {
        font-family: var(--font-data);
        font-stretch: 100%;
        font-weight: 500;
        font-size: 15px;
        fill: var(--ink);
      }
      .dial {
        cursor: ns-resize;
        outline: none;
      }
      .dial:focus-visible .ring {
        stroke: var(--focus);
        stroke-width: 3;
      }
      .ring {
        fill: none;
        stroke: var(--body-edge);
        stroke-width: 6;
        stroke-linecap: round;
      }
      .arc {
        fill: none;
        stroke-width: 6;
        stroke-linecap: round;
      }
      .cap {
        stroke: rgb(0 0 0 / 0.18);
        stroke-width: 1;
      }
      .groove {
        stroke: rgb(0 0 0 / 0.16);
        stroke-width: 2;
      }
      .mark {
        stroke: #fff;
        stroke-width: 4;
        stroke-linecap: round;
      }
      .green {
        fill: #19b06a;
        stroke: #19b06a;
      }
      .blue {
        fill: #3b7cf0;
        stroke: #3b7cf0;
      }
      .yellow {
        fill: #f6c700;
        stroke: #f6c700;
      }
      .red {
        fill: #e8392c;
        stroke: #e8392c;
      }
      .arc.green,
      .arc.blue,
      .arc.yellow,
      .arc.red {
        fill: none;
      }
      .key {
        cursor: pointer;
        outline: none;
      }
      .key rect {
        stroke: rgb(0 0 0 / 0.22);
        stroke-width: 1;
        transition: fill 60ms;
      }
      .key.white rect {
        fill: var(--white-key);
      }
      .key.black rect {
        fill: var(--black-key);
      }
      .key.white text {
        fill: var(--white-ink);
      }
      .key.black text {
        fill: var(--black-ink);
      }
      .key.lit rect {
        fill: var(--lit);
      }
      .key.lit text {
        fill: #fff;
      }
      .key:focus-visible rect {
        stroke: var(--focus);
        stroke-width: 3;
      }
      .button {
        cursor: pointer;
        outline: none;
      }
      .button rect {
        fill: var(--black-key);
        stroke: rgb(0 0 0 / 0.2);
      }
      .button text {
        fill: var(--black-ink);
      }
      .button.on rect {
        fill: var(--lit);
      }
      .button.on text {
        fill: #fff;
      }
      .button:focus-visible rect {
        stroke: var(--focus);
        stroke-width: 3;
      }
      .voice {
        fill: var(--black-ink);
        opacity: 0.6;
      }
      .button.on .voice {
        fill: #fff;
        opacity: 1;
      }
    `,
  ];

  constructor() {
    super();
    this.dials = [];
    this.held = [];
    this.octave = 0;
    this.drum = false;
    this.tracks = [];
    this.track = 5;
    this.volume = 200;
    this.engine = "";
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

  /* ---- dials: 0–3 the four encoders, 4 the volume ---------------------------------------------------------- */

  #dialValue(dial: number): number {
    return dial === 4 ? this.volume : (this.dials[dial]?.value ?? 0);
  }

  #setDial(dial: number, value: number): void {
    if (value === this.#dialValue(dial)) return;
    if (dial === 4) this.#fire("volume", value);
    else this.#fire("dial", { index: dial, value });
  }

  #dialDown(e: PointerEvent, dial: number): void {
    const el = e.currentTarget as SVGElement;
    el.setPointerCapture(e.pointerId);
    el.focus();
    this.#drag = { id: e.pointerId, dial, x: e.clientX, y: e.clientY, start: this.#dialValue(dial) };
  }

  #dialMove(e: PointerEvent): void {
    const d = this.#drag;
    if (!d || d.id !== e.pointerId) return;
    this.#setDial(d.dial, dragValue(d.start, e.clientX - d.x, e.clientY - d.y, e.shiftKey));
  }

  #dialUp(e: PointerEvent): void {
    if (this.#drag?.id === e.pointerId) this.#drag = null;
  }

  #dialWheel(e: WheelEvent, dial: number): void {
    e.preventDefault();
    this.#setDial(dial, wheelValue(this.#dialValue(dial), e.deltaY, e.shiftKey));
  }

  #dialKey(e: KeyboardEvent, dial: number): void {
    const v = keyValue(this.#dialValue(dial), e.key, e.shiftKey);
    if (v === null) return;
    e.preventDefault();
    e.stopPropagation();
    this.#setDial(dial, v);
  }

  #dial(i: number) {
    const d = this.dials[i];
    if (!d) return nothing;
    const cx = DIAL_X[i]!;
    const colour = DIAL_COLOURS[i]!;
    const angle = dialAngle(d.value);
    const t = ((angle - 90) * Math.PI) / 180;
    const grooves = Array.from({ length: 24 }, (_, k) => {
      const a = (k / 24) * 2 * Math.PI;
      return svg`<line class="groove" x1=${cx + 27 * Math.cos(a)} y1=${DIAL_Y + 27 * Math.sin(a)}
        x2=${cx + 33 * Math.cos(a)} y2=${DIAL_Y + 33 * Math.sin(a)} />`;
    });
    return svg`<g class="dial" tabindex="0" role="slider" aria-label=${`${colour} dial: ${d.label}`}
        aria-valuemin="0" aria-valuemax="255" aria-valuenow=${d.value} aria-valuetext=${d.display}
        @pointerdown=${(e: PointerEvent) => this.#dialDown(e, i)} @pointermove=${(e: PointerEvent) => this.#dialMove(e)}
        @pointerup=${(e: PointerEvent) => this.#dialUp(e)} @pointercancel=${(e: PointerEvent) => this.#dialUp(e)}
        @wheel=${(e: WheelEvent) => this.#dialWheel(e, i)} @keydown=${(e: KeyboardEvent) => this.#dialKey(e, i)}
        @dblclick=${() => this.#setDial(i, d.reset)}>
      <circle cx=${cx} cy=${DIAL_Y} r="48" fill="transparent" />
      <path class="ring" d=${arcPath(cx, DIAL_Y, 44, -135, 135)} />
      <path class=${`arc ${colour}`} d=${arcPath(cx, DIAL_Y, 44, d.bipolar ? 0 : -135, angle)} />
      <circle class=${`cap ${colour}`} cx=${cx} cy=${DIAL_Y} r="34" />
      ${grooves}
      <line class="mark" x1=${cx + 14 * Math.cos(t)} y1=${DIAL_Y + 14 * Math.sin(t)} x2=${cx + 26 * Math.cos(t)}
        y2=${DIAL_Y + 26 * Math.sin(t)} />
      <text class="readout" x=${cx} y="140" text-anchor="middle">${d.display}</text>
      <text x=${cx} y="158" text-anchor="middle" font-size="13">${d.label}</text>
    </g>`;
  }

  #volumeDial() {
    const cx = 175;
    const t = ((dialAngle(this.volume) - 90) * Math.PI) / 180;
    return svg`<g class="dial" tabindex="0" role="slider" aria-label="monitor volume" aria-valuemin="0"
        aria-valuemax="255" aria-valuenow=${this.volume}
        @pointerdown=${(e: PointerEvent) => this.#dialDown(e, 4)} @pointermove=${(e: PointerEvent) => this.#dialMove(e)}
        @pointerup=${(e: PointerEvent) => this.#dialUp(e)} @pointercancel=${(e: PointerEvent) => this.#dialUp(e)}
        @wheel=${(e: WheelEvent) => this.#dialWheel(e, 4)} @keydown=${(e: KeyboardEvent) => this.#dialKey(e, 4)}>
      <circle cx=${cx} cy=${DIAL_Y} r="24" fill="transparent" />
      <circle cx=${cx} cy=${DIAL_Y} r="19" fill="var(--body)" stroke="var(--body-edge)" stroke-width="3" />
      <line class="groove" x1=${cx + 6 * Math.cos(t)} y1=${DIAL_Y + 6 * Math.sin(t)} x2=${cx + 16 * Math.cos(t)}
        y2=${DIAL_Y + 16 * Math.sin(t)} style="stroke: var(--print); stroke-width: 3" />
      <text x=${cx} y="158" text-anchor="middle" font-size="13">vol</text>
    </g>`;
  }

  /* ---- keys ------------------------------------------------------------------------------------------------- */

  #keyDown(e: PointerEvent, index: number): void {
    e.preventDefault();
    (e.target as Element).releasePointerCapture?.(e.pointerId);
    this.#pointers.set(e.pointerId, index);
    this.#fire("key-down", { index });
  }

  #keyEnter(e: PointerEvent, index: number): void {
    const was = this.#pointers.get(e.pointerId);
    if (was === undefined || was === index) return;
    if (was >= 0) this.#fire("key-up", { index: was });
    this.#pointers.set(e.pointerId, index);
    this.#fire("key-down", { index });
  }

  #keyLeave(e: PointerEvent, index: number): void {
    if (this.#pointers.get(e.pointerId) !== index) return;
    this.#pointers.set(e.pointerId, -1);
    this.#fire("key-up", { index });
  }

  #release = (e: PointerEvent) => {
    const was = this.#pointers.get(e.pointerId);
    if (was === undefined) return;
    this.#pointers.delete(e.pointerId);
    if (was >= 0) this.#fire("key-up", { index: was });
  };

  #keyKey(e: KeyboardEvent, index: number, down: boolean): void {
    if (e.key !== " " && e.key !== "Enter") return;
    e.preventDefault();
    e.stopPropagation();
    if (down && !e.repeat) this.#fire("key-down", { index });
    if (!down) this.#fire("key-up", { index });
  }

  #key(index: number) {
    const k = KEYS[index]!;
    const x = keyX(index);
    const y = k.black ? BLACK_Y : WHITE_Y;
    const note = keyNote(index, this.octave, this.drum);
    const lit = this.held.includes(note);
    const name = k.name === "F" || k.name === "C" ? noteName(note) : "";
    return svg`<g class=${`key ${k.black ? "black" : "white"}${lit ? " lit" : ""}`} tabindex="0" role="button"
        aria-label=${`key ${noteName(note)}`} aria-pressed=${lit ? "true" : "false"}
        @pointerdown=${(e: PointerEvent) => this.#keyDown(e, index)}
        @pointerenter=${(e: PointerEvent) => this.#keyEnter(e, index)}
        @pointerleave=${(e: PointerEvent) => this.#keyLeave(e, index)}
        @keydown=${(e: KeyboardEvent) => this.#keyKey(e, index, true)}
        @keyup=${(e: KeyboardEvent) => this.#keyKey(e, index, false)}>
      <rect x=${x} y=${y} width=${KEY_W} height=${KEY_H} rx="9" />
      <text x=${x + 8} y=${y + 18} font-size="13">${name}</text>
      <text x=${x + KEY_W - 8} y=${y + KEY_H - 9} font-size="12" text-anchor="end" opacity="0.6"
        >${keyboardLegend(index)}</text>
    </g>`;
  }

  /* ---- track and octave keys ------------------------------------------------------------------------------- */

  #button(x: number, y: number, w: number, label: string, on: boolean, onClick: () => void, extra?: unknown) {
    return svg`<g class=${`button${on ? " on" : ""}`} tabindex="0" role="button" aria-label=${label}
        aria-pressed=${on ? "true" : "false"} @click=${onClick}
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            onClick();
          }
        }}>
      <rect x=${x} y=${y} width=${w} height="44" rx="9" />
      <text x=${x + w / 2} y=${y + 22} text-anchor="middle" font-size="14">${label}</text>
      ${extra ?? nothing}
    </g>`;
  }

  #tracks() {
    return this.tracks.map((t, i) => {
      const x = 640 + i * 82;
      const dots = Array.from(
        { length: t.voices },
        (_, v) => svg`<circle class="voice" cx=${x + 37 - (t.voices - 1) * 4 + v * 8} cy="70" r="2.5" />`,
      );
      return this.#button(
        x,
        34,
        74,
        t.name,
        t.track === this.track,
        () => this.#fire("track", { track: t.track }),
        dots,
      );
    });
  }

  render() {
    const holes = [];
    for (let row = 0; row < 9; row++) {
      for (let col = 0; col < 10; col++) {
        holes.push(svg`<circle class="hole" cx=${36 + col * 10} cy=${32 + row * 10} r="2.3" />`);
      }
    }
    const octave = this.octave > 0 ? `+${this.octave}` : String(this.octave);
    return html`<svg viewBox="0 0 1000 320" role="group" aria-label=${`OP-Z: ${this.engine}`}>
      <rect class="body" x="1" y="1" width="998" height="318" rx="22" />
      ${holes}
      <text x="36" y="140" font-size="13">op-z∞ bench</text>
      <text x="36" y="158" font-size="13" class="readout" style="font-size: 13px">${this.engine}</text>
      ${this.#volumeDial()} ${[0, 1, 2, 3].map((i) => this.#dial(i))} ${this.#tracks()}
      ${this.#button(640, 96, 74, "oct −", false, () => this.#fire("octave", { delta: -1 }))}
      <text x="758" y="124" text-anchor="middle" class="readout">oct ${octave}</text>
      ${this.#button(804, 96, 74, "oct +", false, () => this.#fire("octave", { delta: 1 }))}
      ${KEYS.map((k) => this.#key(k.index))}
    </svg>`;
  }
}

customElements.define("wb-opz", WbOpz);

declare global {
  interface HTMLElementTagNameMap {
    "wb-opz": WbOpz;
  }
}
