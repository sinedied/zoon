import { css, html, LitElement, unsafeCSS } from "lit";
import { base } from "../../../../app/src/styles/shared.ts";
import { ENCODER_COLOURS, ENCODER_SHARE } from "../model/device.ts";
import { enumParam, P, type ParamView, paramView } from "../model/params.ts";
import "./wb-knob.ts";

/** The OP-Z lights a page's LED in its own colour: envelope green, LFO purple, mix orange. */
const ROWS: ReadonlyArray<{ title: string; led: string; params: number[]; labels: string[] }> = [
  {
    title: "envelope",
    led: "#19b06a",
    params: [P.attack, P.decay, P.sustain, P.release],
    labels: ["attack", "decay", "sustain", "release"],
  },
  {
    title: "lfo",
    led: "#9b5cf6",
    params: [P.lfoDepth, P.lfoSpeed, P.lfoTarget, P.lfoShape],
    labels: ["depth", "speed", "target", "shape"],
  },
  {
    title: "mix",
    led: "#f59e0b",
    params: [P.fx1, P.fx2, P.pan, P.level],
    labels: ["fx 1 send", "fx 2 send", "", "level"],
  },
];

/**
 * The OP-Z's other pages for the engine's track, as three rows of four knobs under the device: envelope, lfo, mix,
 * each with its page LED (green, purple, orange).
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
        --enc-w: calc(var(--dev-w, 100%) * ${unsafeCSS(ENCODER_SHARE)});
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
        display: inline-flex;
        align-items: center;
        gap: var(--s2);
        padding-right: var(--s4);
        font-size: var(--text-lg);
      }
      .led {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: var(--led);
        box-shadow:
          0 0 0 1px color-mix(in srgb, var(--led) 35%, transparent),
          0 0 7px 1px color-mix(in srgb, var(--led) 55%, transparent);
      }
      wb-knob {
        justify-self: center;
        width: min(100%, 92px);
      }
      h2 + wb-knob {
        grid-column: 2;
      }
      @container (max-width: 720px) {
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
        <h2>${row.title}<span class="led" style=${`--led: ${row.led}`} aria-hidden="true"></span></h2>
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
