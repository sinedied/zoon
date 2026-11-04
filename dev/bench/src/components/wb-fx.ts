import { css, html, LitElement } from "lit";
import { base } from "../../../../app/src/styles/shared.ts";
import { P, paramView, TRACK } from "../model/params.ts";
import "./wb-knob.ts";

const FX_PARAMS = [P.p1, P.p2, P.filter, P.resonance, P.pan, P.portamento, P.level];
const FX_TRACKS = [
  { track: TRACK.fx1, title: "fx 1 · delay" },
  { track: TRACK.fx2, title: "fx 2 · reverb" },
];

/**
 * The send effects' tracks: FX1 (delay) and FX2 (reverb), the parameters their page has on the OP-Z (P1, P2, filter,
 * resonance, dry/wet, dry level = byte 12, level). They reach the host model through ws_track_param and sound once
 * the model runs the send effects. Fires `param` {track, index, value}.
 */
export class WbFx extends LitElement {
  static properties = {
    fx1: { attribute: false },
    fx2: { attribute: false },
    defaults: { attribute: false },
  };
  declare fx1: number[];
  declare fx2: number[];
  declare defaults: number[];

  static styles = [
    base,
    css`
      :host {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(420px, 1fr));
        gap: var(--s3);
      }
      section {
        border: 1px solid var(--rule);
        border-radius: 10px;
        background: var(--surface);
        padding: var(--s3);
        display: grid;
        gap: var(--s2);
      }
      h2 {
        font-size: var(--text-md);
      }
      .knobs {
        display: flex;
        flex-wrap: wrap;
        justify-content: space-between;
      }
    `,
  ];

  constructor() {
    super();
    this.fx1 = [];
    this.fx2 = [];
    this.defaults = [];
  }

  render() {
    return FX_TRACKS.map(({ track, title }) => {
      const bytes = track === TRACK.fx1 ? this.fx1 : this.fx2;
      return html`<section aria-label=${title}>
        <h2>${title}</h2>
        <div class="knobs">
          ${FX_PARAMS.map((index) => {
            const v = paramView(index, { fx: true });
            const value = bytes[index] ?? 0;
            const tone = index === P.p1 ? "green" : index === P.p2 ? "blue" : index === P.filter ? "yellow" : "ink";
            return html`<wb-knob
              tone=${index === P.resonance ? "red" : tone}
              .value=${value}
              .label=${v.label}
              .display=${v.format(value)}
              .bipolar=${v.bipolar}
              .reset=${this.defaults[index] ?? 0}
              @change=${(e: CustomEvent<number>) =>
                this.dispatchEvent(
                  new CustomEvent("param", {
                    detail: { track, index, value: e.detail },
                    bubbles: true,
                    composed: true,
                  }),
                )}
            ></wb-knob>`;
          })}
        </div>
      </section>`;
    });
  }
}

customElements.define("wb-fx", WbFx);

declare global {
  interface HTMLElementTagNameMap {
    "wb-fx": WbFx;
  }
}
