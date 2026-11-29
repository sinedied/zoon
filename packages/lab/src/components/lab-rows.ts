import { base } from "@zoon/app/styles/shared.ts";
import { ENCODER_COLOURS, ENCODER_SHARE } from "@zoon/core/play/layout.ts";
import {
  ARP_STYLE_HINTS,
  arpParam,
  enumParam,
  formatArpRange,
  P,
  type ParamView,
  paramView,
} from "@zoon/core/play/params.ts";
import { css, html, LitElement, unsafeCSS } from "lit";
import "./lab-knob.ts";

type Row = { title: string; params: number[]; labels: string[] };

const ROWS: readonly Row[] = [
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

/** On the arp track the LFO page is the arpeggiator: the same bytes 13–16 (dev/docs/host.md § Arpeggiator). */
const ARP_ROW: Row = {
  title: "arp",
  params: [P.lfoDepth, P.lfoSpeed, P.lfoTarget, P.lfoShape],
  labels: ["speed", "pattern", "style", "range"],
};

/**
 * The OP-Z's other pages for the engine's track, as three rows of four knobs under the device: envelope, lfo, mix; on
 * the arp track the lfo row is the arpeggiator (speed, pattern, style, range). `compact`: side by side in a line.
 * Each column sits under its encoder and wears its colour (green, blue, yellow, red), as the pages do on the OP-Z. The
 * columns take the device's proportions from `--dev-w` (the drawn device's width, set by the page). Fires `param`
 * {index, value}.
 */
export class LabRows extends LitElement {
  static properties = {
    bytes: { attribute: false },
    defaults: { attribute: false },
    fx: { type: Boolean },
    arp: { type: Boolean },
    only: { attribute: false },
    compact: { type: Boolean, reflect: true },
  };
  declare bytes: number[];
  declare defaults: number[];
  declare fx: boolean;
  /** The engine's track is the arp track: the lfo row is the arpeggiator. */
  declare arp: boolean;
  /** Only these rows (by title), e.g. ["mix"] for the loop's lead; null: all three. */
  declare only: readonly string[] | null;
  /** In a line with other controls (the loop's mix): the knobs side by side, not under the encoders. */
  declare compact: boolean;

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
      lab-knob {
        justify-self: center;
        width: min(100%, 92px);
      }
      h2 + lab-knob {
        grid-column: 2;
      }
      :host([compact]) {
        display: flex;
        align-items: center;
      }
      :host([compact]) lab-knob {
        width: 76px;
      }
      :host([compact]) h2 {
        padding: 0 var(--s1) 0 0;
        font-stretch: 75%;
        font-weight: 600;
        font-size: var(--text-xs);
        letter-spacing: 0.04em;
        color: var(--ink-3);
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
    this.arp = false;
    this.only = null;
    this.compact = false;
  }

  #param(index: number, value: number): void {
    this.dispatchEvent(new CustomEvent("param", { detail: { index, value }, bubbles: true, composed: true }));
  }

  #knob(index: number, label: string, column: number) {
    const view: ParamView = paramView(index, { fx: this.fx });
    const byte = this.bytes[index] ?? 0;
    const reset = this.defaults[index] ?? 0;
    const tone = ENCODER_COLOURS[column]!;
    const arp = this.arp && index >= P.lfoDepth && index <= P.lfoShape;
    const e = arp ? arpParam(index) : enumParam(index);
    if (e) {
      return html`<lab-knob
        tone=${tone}
        title=${arp && index === P.lfoTarget ? (ARP_STYLE_HINTS[e.index(byte)] ?? "") : ""}
        .options=${e.options}
        .value=${e.index(byte)}
        .reset=${e.index(reset)}
        .label=${label || view.label}
        @change=${(ev: CustomEvent<number>) => this.#param(index, e.byte(ev.detail))}
      ></lab-knob>`;
    }
    return html`<lab-knob
      tone=${tone}
      .value=${byte}
      .reset=${reset}
      .label=${label || view.label}
      .display=${arp ? formatArpRange(byte) : view.format(byte)}
      .bipolar=${arp ? false : view.bipolar}
      @change=${(ev: CustomEvent<number>) => this.#param(index, ev.detail)}
    ></lab-knob>`;
  }

  render() {
    return ROWS.filter((row) => !this.only || this.only.includes(row.title))
      .map((row) => (this.arp && row.title === "lfo" ? ARP_ROW : row))
      .map(
        (row) => html`<section class="row" aria-label=${row.title}>
        <h2>${row.title}</h2>
        ${row.params.map((index, column) => this.#knob(index, row.labels[column]!, column))}
      </section>`,
      );
  }
}

customElements.define("lab-rows", LabRows);

declare global {
  interface HTMLElementTagNameMap {
    "lab-rows": LabRows;
  }
}
