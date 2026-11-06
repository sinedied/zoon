import { css, html, LitElement } from "lit";
import { StoreController } from "../../../../app/src/state/store.ts";
import { base } from "../../../../app/src/styles/shared.ts";
import { bench } from "../bench.ts";
import {
  DEFAULT_FX_TIMING,
  FX_TIMING,
  formatFdnDecay,
  formatFdnTone,
  formatFxTiming,
  formatPan,
  formatPreDelay,
  modelBytes,
  P,
  paramView,
  TRACK,
} from "../model/params.ts";
import { store } from "../state.ts";
import "./wb-knob.ts";

type Knob = { index: number; label?: string; format?: (byte: number) => string };
/** An FX track's page: its knobs and what its FX timing means (FX1: the delay time, fdn reverb: the pre-delay). */
type Page = { track: number; title: string; timing: "delay" | "pre-delay"; knobs: Knob[] };

/** The knobs every TE effect shares after P1/P2: the track filter, pan = the wet return's balance, the dry level of
 * the sending tracks (byte 12) and level (host.md § FX tracks). */
const SHARED: Knob[] = [
  { index: P.filter },
  { index: P.resonance, label: "reso" },
  { index: P.pan, label: "balance", format: formatPan },
  { index: P.portamento, label: "dry level" },
  { index: P.level },
];

/** The send effects in op-zoo's host model: FX1 = its delay, FX2 = its fdn reverb (dev/sim/README.md § The chain). */
const PAGES: readonly Page[] = [
  {
    track: TRACK.fx1,
    title: "fx 1 · delay",
    timing: "delay",
    knobs: [{ index: P.p1, label: "feedback" }, { index: P.p2, label: "tone" }, ...SHARED],
  },
  {
    track: TRACK.fx2,
    title: "fx 2 · fdn reverb",
    timing: "pre-delay",
    knobs: [
      { index: P.p1, label: "decay", format: formatFdnDecay },
      { index: P.p2, label: "tone", format: formatFdnTone },
      ...SHARED,
    ],
  },
];

/**
 * The send effects the engine's track feeds (its fx 1 and fx 2 sends in the mix row): FX1 delay with its timing and
 * FX2 fdn reverb with its pre-delay, tracks 8 and 9 of the OS chain. When the engine is itself an effect on FX1 or
 * FX2, that page is the engine's: its knobs are the OP-Z's encoders and rows.
 */
export class WbFx extends LitElement {
  #state = new StoreController(this, store);

  static styles = [
    base,
    css`
      :host {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 380px), 1fr));
        gap: var(--s4) var(--s6);
      }
      section {
        border-top: 1px solid var(--rule);
        padding-top: var(--s2);
        display: grid;
        gap: var(--s2);
        align-content: start;
        min-width: 0;
      }
      h3 {
        font-size: var(--text-md);
      }
      .knobs {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s3) 0;
      }
    `,
  ];

  #page(p: Page) {
    const s = this.#state.value;
    if (bench.engine?.kind === "fx" && s.track === p.track) {
      return html`<section aria-label=${p.title}>
        <h3>${p.title.split(" · ")[0]} · ${bench.engine.name}</h3>
        <p class="note">The engine under test plays here: its knobs are the OP-Z's encoders and rows above.</p>
      </section>`;
    }
    const bytes = bench.bytesOf(p.track);
    const defaults = modelBytes(p.track);
    const timing = s.chain.fxTiming[p.track === TRACK.fx2 ? 1 : 0] ?? DEFAULT_FX_TIMING;
    const delay = p.timing === "delay";
    return html`<section aria-label=${p.title}>
      <h3>${p.title}</h3>
      <div class="knobs">
        ${p.knobs.map((k) => {
          const view = paramView(k.index, { fx: true });
          const value = bytes[k.index] ?? 0;
          return html`<wb-knob
            .value=${value}
            .reset=${defaults[k.index] ?? 0}
            .label=${k.label ?? view.label}
            .display=${(k.format ?? view.format)(value)}
            .bipolar=${view.bipolar}
            @change=${(e: CustomEvent<number>) => bench.setParam(p.track, k.index, e.detail)}
          ></wb-knob>`;
        })}
        <wb-knob
          title=${
            delay
              ? "FX timing: the delay's time, a fraction of a bar at the tempo (a note held on the FX track)"
              : "FX timing: the fdn reverb's pre-delay, 32 t² + 128 t samples (a note held on the FX track)"
          }
          .options=${FX_TIMING.map((_, i) => (delay ? formatFxTiming(i) : formatPreDelay(i)))}
          .value=${timing}
          .reset=${DEFAULT_FX_TIMING}
          .label=${delay ? "timing" : "pre-delay"}
          @change=${(e: CustomEvent<number>) => bench.setFxTiming(p.track, e.detail)}
        ></wb-knob>
      </div>
    </section>`;
  }

  render() {
    return PAGES.map((p) => this.#page(p));
  }
}

customElements.define("wb-fx", WbFx);

declare global {
  interface HTMLElementTagNameMap {
    "wb-fx": WbFx;
  }
}
