/**
 * Concept 4, stage.
 * THESIS: across the room: only what moves, huge. The knob just turned owns the screen; everything else steps back.
 * Refuses dense readouts a performer can't read from two metres.
 * OWN-WORLD: zoon's black panel at its starkest, condensed Archivo at display size, the turned knob's encoder colour
 * as its one field of colour, the 16 step lights as a full-width bar.
 * STORY: turn a knob and its name and value fill the screen in its colour; the track and plug sit above it; the four
 * dials of the page wait below; the steps run along the bottom edge.
 * FIRST VIEWPORT: the track and plug top left, the spotlit knob centre (its value at ~18vw), the page's four values in
 * a row, the step bar at the bottom.
 * FORM: user-pinned concept 4 of 4, a stage monitor as the staging.
 */

import { knobView, trackPages } from "@zoon/core/play/naming.ts";
import { css, html, nothing } from "lit";
import { LiveView, viewBase } from "../parts/base.ts";
import { knob, steps } from "../parts/draw.ts";
import { partStyles, plugLine, tempoScreen } from "../parts/knobs.ts";
import { DIALS, lastChange, pageLed, pageName, screenOf, trackLabel } from "../parts/screen-state.ts";

/** How long a turned knob keeps the spotlight after it stops (ms). */
const SPOTLIGHT_MS = 2600;

const DIAL_FILL: Record<string, string> = {
  green: "var(--green-fill)",
  blue: "var(--blue-fill)",
  yellow: "var(--yellow-fill)",
  red: "var(--red-fill)",
};

export class OzStage extends LiveView {
  static styles = [
    ...viewBase,
    partStyles,
    css`
      :host {
        display: grid;
        grid-template-rows: auto 1fr auto auto;
        gap: var(--s4);
        padding: var(--s5) clamp(var(--s4), 4vw, var(--s7)) var(--s4);
        background: #000;
        --step-h: clamp(14px, 2.4vw, 28px);
        --step-gap: clamp(4px, 0.8vw, 10px);
      }
      .who {
        display: flex;
        align-items: baseline;
        gap: var(--s4);
        flex-wrap: wrap;
      }
      .track {
        font-size: clamp(2.5rem, 9vw, 7rem);
        font-stretch: 62%;
        font-weight: 800;
        line-height: 0.85;
        letter-spacing: -0.02em;
      }
      .plugline {
        font-size: clamp(1.1rem, 2.4vw, 1.8rem);
      }
      .meta {
        margin-left: auto;
        color: var(--ink-3);
        font-size: clamp(1rem, 1.8vw, 1.4rem);
        font-stretch: 87.5%;
      }
      .spot {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        align-items: center;
        gap: clamp(var(--s4), 4vw, var(--s7));
        min-height: 0;
      }
      .spot .ring {
        width: clamp(7rem, 22vw, 18rem);
      }
      .spot .name {
        font-size: clamp(1.6rem, 4.5vw, 3.5rem);
        font-stretch: 75%;
        font-weight: 700;
        line-height: 1;
        padding-bottom: var(--s2);
        box-shadow: inset 0 -6px 0 var(--fill);
        width: fit-content;
      }
      .spot .value {
        font-size: clamp(4rem, 17vw, 15rem);
        font-stretch: 62%;
        font-weight: 800;
        line-height: 0.82;
        letter-spacing: -0.03em;
        overflow-wrap: anywhere;
      }
      .spot .zname {
        margin-top: var(--s2);
        font-size: clamp(1.2rem, 3vw, 2.4rem);
        font-stretch: 75%;
        font-weight: 700;
        color: var(--ink-2);
      }
      .spot .page {
        font-size: clamp(1rem, 1.8vw, 1.4rem);
        color: var(--ink-3);
        display: flex;
        align-items: center;
        gap: var(--s2);
      }
      .spot .page::before {
        content: "";
        width: 10px;
        height: 10px;
        border-radius: var(--radius-round);
        background: var(--led);
      }
      .row {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: var(--s3);
      }
      .cell {
        display: grid;
        gap: 2px;
        min-width: 0;
        opacity: 0.55;
        transition: opacity var(--t-med) var(--ease-out);
      }
      .cell.lit {
        opacity: 1;
      }
      .cell {
        border-top: 4px solid var(--fill);
        padding-top: var(--s2);
      }
      .cell .n {
        font-stretch: 75%;
        font-weight: 600;
        color: var(--ink-2);
        font-size: clamp(0.9rem, 1.6vw, 1.25rem);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .cell .v {
        font-size: clamp(1.5rem, 3.4vw, 2.8rem);
        font-stretch: 75%;
        font-weight: 700;
        line-height: 1;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .held-screen .num {
        font-size: clamp(6rem, 24vw, 20rem);
      }
      .empty {
        color: var(--ink-3);
        font-size: var(--text-xl);
      }
      @media (max-width: 640px) {
        :host {
          grid-template-rows: auto 1fr auto auto;
        }
        .spot {
          grid-template-columns: 1fr;
          align-content: center;
          gap: var(--s3);
        }
        .spot .ring {
          width: 5.5rem;
        }
        .meta {
          margin-left: 0;
          flex-basis: 100%;
        }
        .row {
          grid-template-columns: repeat(2, minmax(0, 1fr));
          row-gap: var(--s4);
        }
      }
    `,
  ];

  render() {
    const store = this.store;
    const m = store.model;
    const s = screenOf(store);
    const g = m.global?.block;
    const t = s.track;
    if (t === null || !s.view) return html`<p class="empty">Waiting for the OP-Z…</p>`;
    // the spotlight: the knob just turned on this track, else the page's first
    const last = lastChange(store);
    const page = s.page;
    const turned = last && last.track === t && last.age < SPOTLIGHT_MS ? last.index : null;
    const spotIndex = turned ?? page?.knobs[0]?.index ?? 0;
    const k = knobView(s.view, spotIndex);
    // its encoder's colour: its place on the page it sits on (not always the page on show)
    const home = trackPages(s.view).find((p) => p.key !== "track" && p.knobs.some((x) => x.index === spotIndex));
    const pos = home?.knobs.findIndex((x) => x.index === spotIndex) ?? -1;
    const dial = pos >= 0 ? DIALS[pos]! : null;
    const fill = dial ? DIAL_FILL[dial]! : "var(--ink)";
    const head = m.play?.playing ? m.playhead(store.now())?.[t] : null;
    const rec = m.track(t);
    const meta = [m.chain ? `pattern ${m.chain.pattern}` : "", g ? `${g.tempo} bpm` : ""].filter(Boolean).join(" · ");
    const centre =
      s.kind === "tempo"
        ? tempoScreen(store)
        : html`<div class="spot" style=${`--fill: ${fill}; --led: ${home ? pageLed(home.key) : "var(--key-off)"}`}>
            <div class="ring">${knob(k.value, { dial, bipolar: k.bipolar, inert: k.inert })}</div>
            <div>
              <div class="page">${home ? pageName(home.key) : s.kind}${m.ui?.heldStep != null ? ` · step ${m.ui.heldStep + 1}` : ""}</div>
              <div class="name">${k.label}${k.sublabel ? ` · ${k.sublabel}` : ""}</div>
              <div class="value">${k.inert ? "unused" : k.display}</div>
              ${k.zone ? html`<div class="zname">${k.zone}</div>` : nothing}
            </div>
          </div>`;
    return html`<div class="who">
        <span class="track">${trackLabel(t)}</span>
        ${plugLine(store, s.view.plug)}
        <span class="meta">${meta}${m.play?.playing ? " · ▶" : ""}</span>
      </div>
      ${centre}
      ${
        page && s.kind !== "tempo"
          ? html`<div class="row">
              ${page.knobs.map(
                (
                  x,
                  i,
                ) => html`<div class=${`cell ${x.index === spotIndex ? "lit" : ""}`} style=${`--fill: ${DIAL_FILL[DIALS[i]!]}`}>
                  <span class="n">${x.label}</span><span class="v">${x.inert ? "—" : x.display}</span>
                </div>`,
              )}
            </div>`
          : html`<div></div>`
      }
      ${steps(m.trigs(t), { playhead: head, held: m.ui?.heldStep, count: rec?.stepCount })}`;
  }
}

customElements.define("oz-stage", OzStage);
