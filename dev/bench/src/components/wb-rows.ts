import { css, html, LitElement, unsafeCSS } from "lit";
import { base } from "../../../../app/src/styles/shared.ts";
import { ENCODER_COLOURS, ENCODER_SHARE } from "../model/device.ts";
import { enumParam, P, type ParamView, paramView } from "../model/params.ts";
import "./wb-knob.ts";

const ROWS: ReadonlyArray<{ title: string; params: number[]; labels: string[] }> = [
  {
    title: "envelope",
    params: [P.attack, P.decay, P.sustain, P.release],
    labels: ["attack", "decay", "sustain", "release"],
  },
  {
    title: "lfo",
    params: [P.lfoDepth, P.lfoSpeed, P.lfoTarget, P.lfoShape],
    labels: ["depth", "speed", "target", "shape"],
  },
  {
    title: "mix",
    params: [P.fx1, P.fx2, P.pan, P.level],
    labels: ["fx 1 send", "fx 2 send", "", "level"],
  },
];

/**
 * The OP-Z's other pages for the engine's track, as three rows of four knobs under the device: envelope, lfo, mix.
 * Each column sits under its encoder and wears its colour (green, blue, yellow, red), as the pages do on the OP-Z. The
 * columns take the device's proportions from `--dev-w` (the drawn device's width, set by the page). Fires `param`
 * {index, value}.
 */
export class WbRows extends LitElement {
  static properties = {
    bytes: { attribute: false },
    defaults: { attribute: false },
    fx: { type: Boolean },
  };
  declare bytes: number[];
  declare defaults: number[];
  declare fx: boolean;

  static styles = [
    base,
    css`
      :host {
        /* under its encoder; on the narrowest phones (< 4 × 87 px) a quarter of the width */
        --enc-w: min(calc(var(--dev-w, 100%) * ${unsafeCSS(ENCODER_SHARE)}), 25cqi);
        display: grid;
        grid-template-columns: minmax(0, 1fr) repeat(4, var(--enc-w));
        row-gap: var(--s4);
        align-items: center;
      }
      .row {
        display: contents;
      }
      h2 {
        grid-column: 1;
        justify-self: end;
        padding-right: var(--s4);
        font-size: var(--text-lg);
      }
      wb-knob {
        justify-self: center;
        width: min(100%, 92px);
      }
      h2 + wb-knob {
        grid-column: 2;
      }
      /* the labels go on top only when a label column and four knob columns (348 px) no longer fit side by side */
      @container (max-width: 450px) {
        :host {
          row-gap: var(--s2);
        }
        h2 {
          grid-column: 1 / -1;
          justify-self: start;
          padding: var(--s2) 0 0;
          font-size: var(--text-md);
        }
      }
    `,
  ];

  constructor() {
    super();
    this.bytes = new Array(18).fill(0);
    this.defaults = new Array(18).fill(0);
    this.fx = false;
  }

  #param(index: number, value: number): void {
    this.dispatchEvent(new CustomEvent("param", { detail: { index, value }, bubbles: true, composed: true }));
  }

  #knob(index: number, label: string, column: number) {
    const view: ParamView = paramView(index, { fx: this.fx });
    const byte = this.bytes[index] ?? 0;
    const reset = this.defaults[index] ?? 0;
    const tone = ENCODER_COLOURS[column]!;
    const e = enumParam(index);
    if (e) {
      return html`<wb-knob
        tone=${tone}
        .options=${e.options}
        .value=${e.index(byte)}
        .reset=${e.index(reset)}
        .label=${label || view.label}
        @change=${(ev: CustomEvent<number>) => this.#param(index, e.byte(ev.detail))}
      ></wb-knob>`;
    }
    return html`<wb-knob
      tone=${tone}
      .value=${byte}
      .reset=${reset}
      .label=${label || view.label}
      .display=${view.format(byte)}
      .bipolar=${view.bipolar}
      @change=${(ev: CustomEvent<number>) => this.#param(index, ev.detail)}
    ></wb-knob>`;
  }

  render() {
    return ROWS.map(
      (row) => html`<section class="row" aria-label=${row.title}>
        <h2>${row.title}</h2>
        ${row.params.map((index, column) => this.#knob(index, row.labels[column]!, column))}
      </section>`,
    );
  }
}

customElements.define("wb-rows", WbRows);

declare global {
  interface HTMLElementTagNameMap {
    "wb-rows": WbRows;
  }
}
