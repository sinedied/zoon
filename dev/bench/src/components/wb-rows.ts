import { css, html, LitElement } from "lit";
import { base } from "../../../../app/src/styles/shared.ts";
import {
  LFO_SHAPES,
  LFO_TARGETS,
  NOTE_STYLE_BYTES,
  type NoteStyle,
  noteStyle,
  P,
  paramView,
  zone,
  zoneByte,
} from "../model/params.ts";
import "./wb-knob.ts";

const ROWS: Array<{ title: string; note: string; params: number[] }> = [
  {
    title: "envelope",
    note: "the host's ADSR, stepped by the engine",
    params: [P.attack, P.decay, P.sustain, P.release],
  },
  { title: "lfo", note: "depth 128 = off", params: [P.lfoDepth, P.lfoSpeed, P.lfoTarget, P.lfoShape] },
  { title: "send / mix", note: "fx 1 delay, fx 2 reverb", params: [P.fx1, P.fx2, P.pan, P.level] },
];

/**
 * The three rows of the OP-Z's other pages for the engine's track (envelope, LFO, sends and mix), and the play
 * controls (portamento, note style, velocity, pitch bend). Fires `param` {index, value}, `velocity`, `bend`.
 */
export class WbRows extends LitElement {
  static properties = {
    bytes: { attribute: false },
    defaults: { attribute: false },
    velocity: { type: Number },
    bend: { type: Number },
    synth: { type: Boolean },
  };
  declare bytes: number[];
  declare defaults: number[];
  declare velocity: number;
  declare bend: number;
  declare synth: boolean;

  static styles = [
    base,
    css`
      :host {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
        gap: var(--s3);
      }
      section {
        border: 1px solid var(--rule);
        border-radius: 10px;
        background: var(--surface);
        padding: var(--s3);
        display: grid;
        gap: var(--s2);
        align-content: start;
      }
      header {
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        gap: var(--s2);
      }
      h2 {
        font-size: var(--text-md);
      }
      .knobs {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        justify-items: center;
        align-items: start;
      }
      .play {
        display: flex;
        justify-content: space-between;
        align-items: center;
        flex-wrap: wrap;
        gap: var(--s2);
      }
      .chips {
        display: flex;
        gap: var(--s1);
        flex-wrap: wrap;
        align-items: center;
      }
      .chips button {
        min-height: 30px;
        padding: 0 var(--s2);
        border: 1px solid var(--rule);
        border-radius: var(--radius-round);
        background: transparent;
        font-size: var(--text-xs);
        font-stretch: 87.5%;
        cursor: pointer;
      }
      .chips button[aria-pressed="true"] {
        background: var(--blue-fill);
        border-color: var(--blue-fill);
        color: #fff;
      }
      label.slider {
        display: grid;
        grid-template-columns: 72px 1fr 52px;
        align-items: center;
        gap: var(--s2);
      }
      input[type="range"] {
        width: 100%;
        accent-color: var(--ink);
      }
      .data {
        text-align: right;
      }
    `,
  ];

  constructor() {
    super();
    this.bytes = new Array(18).fill(0);
    this.defaults = new Array(18).fill(0);
    this.velocity = 100;
    this.bend = 0;
    this.synth = true;
  }

  #param(index: number, value: number): void {
    this.dispatchEvent(new CustomEvent("param", { detail: { index, value }, bubbles: true, composed: true }));
  }

  #fire(name: string, detail: number): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  #knob(index: number) {
    const v = paramView(index);
    const value = this.bytes[index] ?? 0;
    return html`<wb-knob
      .value=${value}
      .label=${v.label}
      .display=${v.format(value)}
      .bipolar=${v.bipolar}
      .reset=${this.defaults[index] ?? 0}
      @change=${(e: CustomEvent<number>) => this.#param(index, e.detail)}
    ></wb-knob>`;
  }

  #choices(index: number, names: readonly string[]) {
    const current = zone(this.bytes[index] ?? 0, names.length);
    return html`<div class="chips" role="group" aria-label=${paramView(index).label}>
      ${names.map(
        (n, i) =>
          html`<button aria-pressed=${i === current ? "true" : "false"} @click=${() => this.#param(index, zoneByte(i, names.length))}>
            ${n}
          </button>`,
      )}
    </div>`;
  }

  render() {
    const style = noteStyle(this.bytes[P.noteStyle] ?? 0);
    return html`
      ${ROWS.map(
        (row) => html`<section aria-label=${row.title}>
          <header><h2>${row.title}</h2><span class="label">${row.note}</span></header>
          <div class="knobs">${row.params.map((i) => this.#knob(i))}</div>
          ${
            row.title === "lfo"
              ? html`${this.#choices(P.lfoTarget, LFO_TARGETS)} ${this.#choices(P.lfoShape, LFO_SHAPES)}`
              : ""
          }
        </section>`,
      )}
      <section aria-label="play">
        <header><h2>play</h2><span class="label">portamento, note style, velocity, bend</span></header>
        <div class="play">
          ${this.synth ? this.#knob(P.portamento) : ""}
          <div class="chips" role="group" aria-label="note style" ?hidden=${!this.synth}>
            ${(["poly", "mono", "legato"] as NoteStyle[]).map(
              (s) =>
                html`<button aria-pressed=${s === style ? "true" : "false"} @click=${() => this.#param(P.noteStyle, NOTE_STYLE_BYTES[s])}>
                  ${s}
                </button>`,
            )}
          </div>
        </div>
        <label class="slider"
          ><span class="label">velocity</span
          ><input
            type="range"
            min="1"
            max="127"
            .value=${String(this.velocity)}
            @input=${(e: Event) => this.#fire("velocity", Number((e.target as HTMLInputElement).value))}
          /><span class="data">${this.velocity}</span></label
        >
        <label class="slider"
          ><span class="label">bend</span
          ><input
            type="range"
            min="-200"
            max="200"
            .value=${String(this.bend)}
            @input=${(e: Event) => this.#fire("bend", Number((e.target as HTMLInputElement).value))}
            @pointerup=${() => this.#fire("bend", 0)}
            @keyup=${() => this.#fire("bend", 0)}
          /><span class="data">${this.bend} ¢</span></label
        >
      </section>
    `;
  }
}

customElements.define("wb-rows", WbRows);

declare global {
  interface HTMLElementTagNameMap {
    "wb-rows": WbRows;
  }
}
