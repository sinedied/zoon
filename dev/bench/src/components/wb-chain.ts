import { css, html, LitElement } from "lit";
import { StoreController } from "../../../../app/src/state/store.ts";
import { base } from "../../../../app/src/styles/shared.ts";
import { bench } from "../bench.ts";
import {
  FX_TIMING,
  formatFxTiming,
  MIXER_GROUPS,
  modelBytes,
  P,
  type ParamView,
  paramView,
  TRACK,
} from "../model/params.ts";
import { store } from "../state.ts";
import "./wb-knob.ts";

type Knob = { index: number; label?: string; tone?: "green" | "blue" | "yellow" | "red" | "ink" };

/** The FX tracks' pages in op-zoo's host model: FX1 = its delay, FX2 = its reverb (dev/sim/README.md § The chain). */
const PANELS: Array<{ track: number; title: string; timing: boolean; knobs: Knob[] }> = [
  {
    track: TRACK.fx1,
    title: "fx 1 · delay",
    timing: true,
    knobs: [
      { index: P.p1, label: "feedback", tone: "green" },
      { index: P.p2, label: "tone", tone: "blue" },
      { index: P.filter, tone: "yellow" },
      { index: P.resonance, tone: "red" },
      { index: P.pan, label: "balance" },
      { index: P.portamento, label: "dry level" },
      { index: P.level },
    ],
  },
  {
    track: TRACK.fx2,
    title: "fx 2 · reverb",
    timing: false,
    knobs: [
      { index: P.p1, label: "decay", tone: "green" },
      { index: P.p2, label: "low cut", tone: "blue" },
      { index: P.filter, tone: "yellow" },
      { index: P.resonance, tone: "red" },
      { index: P.pan, label: "balance" },
      { index: P.portamento, label: "dry level" },
      { index: P.level },
    ],
  },
  {
    track: TRACK.master,
    title: "master",
    timing: false,
    knobs: [
      { index: P.p2, label: "drive", tone: "blue" },
      { index: P.filter, tone: "yellow" },
      { index: P.resonance, tone: "red" },
    ],
  },
];

/**
 * The OS chain after the engine (host.h): the send effects' and master's track bytes (tracks 8, 9, 11), FX1's timing,
 * the project mixer and the tempo. When the engine is itself an effect on FX1 or FX2, that panel is the engine's
 * (its knobs are the OP-Z dials above).
 */
export class WbChain extends LitElement {
  #state = new StoreController(this, store);

  static styles = [
    base,
    css`
      :host {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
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
      section.off {
        opacity: 0.55;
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
        display: flex;
        flex-wrap: wrap;
        gap: var(--s1);
      }
      select,
      input[type="number"] {
        font: inherit;
        min-height: 32px;
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink);
        padding: 0 var(--s2);
      }
      input[type="number"] {
        width: 5.5em;
      }
      .row {
        display: flex;
        gap: var(--s2);
        align-items: center;
        flex-wrap: wrap;
      }
    `,
  ];

  #knob(track: number, k: Knob, view: ParamView, value: number, reset: number) {
    return html`<wb-knob
      tone=${k.tone ?? "ink"}
      .value=${value}
      .label=${k.label ?? view.label}
      .display=${view.format(value)}
      .bipolar=${view.bipolar}
      .reset=${reset}
      @change=${(e: CustomEvent<number>) => bench.setParam(track, k.index, e.detail)}
    ></wb-knob>`;
  }

  #panel(p: (typeof PANELS)[number]) {
    const s = this.#state.value;
    const mine = bench.engine?.kind === "fx" && s.track === p.track;
    const bytes = bench.bytesOf(p.track);
    const defaults = modelBytes(p.track);
    const timing = s.chain.fxTiming[p.track === TRACK.fx2 ? 1 : 0];
    return html`<section aria-label=${p.title} class=${s.chain.on ? "" : "off"}>
      <header>
        <h2>${mine ? `${p.title.split(" · ")[0]} · ${bench.engine?.name}` : p.title}</h2>
        ${
          p.timing
            ? html`<label class="row"
              ><span class="label">timing</span
              ><select
                aria-label=${`${p.title} timing`}
                @change=${(e: Event) => bench.setFxTiming(p.track, Number((e.target as HTMLSelectElement).value))}
              >
                ${FX_TIMING.map(
                  (_, i) => html`<option value=${i} ?selected=${i === timing}>${formatFxTiming(i)}</option>`,
                )}
              </select></label
            >`
            : ""
        }
      </header>
      ${
        mine
          ? html`<p class="note">The engine under test plays here: its knobs are the OP-Z's dials above.</p>`
          : html`<div class="knobs">
            ${p.knobs.map((k) =>
              this.#knob(p.track, k, paramView(k.index, { fx: true }), bytes[k.index] ?? 0, defaults[k.index] ?? 0),
            )}
          </div>`
      }
    </section>`;
  }

  render() {
    const s = this.#state.value;
    return html`
      ${PANELS.map((p) => this.#panel(p))}
      <section aria-label="mixer" class=${s.chain.on ? "" : "off"}>
        <header>
          <h2>mixer</h2>
          <label class="row"
            ><span class="label">tempo</span
            ><input
              type="number"
              min="20"
              max="400"
              aria-label="tempo"
              .value=${String(s.chain.tempo)}
              @change=${(e: Event) => bench.setTempo(Number((e.target as HTMLInputElement).value))}
            /><span class="label">bpm</span></label
          >
        </header>
        <div class="knobs">
          ${MIXER_GROUPS.map(
            (name, group) => html`<wb-knob
              .value=${s.chain.mixer[group] ?? 128}
              .label=${name}
              .display=${String(s.chain.mixer[group] ?? 128)}
              .reset=${group === 2 ? 48 : 128}
              @change=${(e: CustomEvent<number>) => bench.setMixer(group, e.detail)}
            ></wb-knob>`,
          )}
        </div>
      </section>
    `;
  }
}

customElements.define("wb-chain", WbChain);

declare global {
  interface HTMLElementTagNameMap {
    "wb-chain": WbChain;
  }
}
