/**
 * Concept 1, faithful.
 * THESIS: the OP-Z's missing screen, one thing at a time: whatever the device shows now, as TE's app does, named as
 * the engine means it. Refuses the "all parameters" grid: the page you're on is the screen.
 * OWN-WORLD: zoon's black panel, the four encoder colours as the four dials, the page's LED colour on its name and
 * drawing, condensed lowercase legends, big tabular values.
 * STORY: turn a knob on the OP-Z and see its name, its value as the OS reads it, its zone. Hold tempo, mixer, project
 * or track and the screen becomes that, as on the device.
 * FIRST VIEWPORT: the track and its plug on one line, the page's name in its LED colour, four dials across, the
 * page's drawing (envelope, LFO) under them, the 16 step lights at the bottom.
 * FORM: user-pinned concept 1 of 4, TE app's navigation (UISynthNavigator) as the staging.
 */

import { trackPages } from "@zoon/core/play/naming.ts";
import { css, html, nothing } from "lit";
import { LiveView, viewBase } from "../parts/base.ts";
import { envelope, lfo, steps } from "../parts/draw.ts";
import { mixerScreen, pageKnobs, partStyles, plugLine, projectScreen, tempoScreen } from "../parts/knobs.ts";
import { pageLed, pageName, type Screen, screenOf, trackLabel } from "../parts/screen-state.ts";

export class OzFaithful extends LiveView {
  static styles = [
    ...viewBase,
    partStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: var(--s5);
        padding: var(--s5) var(--s5) var(--s4);
        max-width: 1120px;
        width: 100%;
        margin: 0 auto;
        --dial: clamp(64px, 11vw, 128px);
      }
      .top {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: var(--s4);
        flex-wrap: wrap;
      }
      .who {
        display: flex;
        align-items: baseline;
        gap: var(--s4);
        flex-wrap: wrap;
        min-width: 0;
      }
      .track {
        font-size: var(--text-3xl);
        font-stretch: 75%;
        font-weight: 700;
        line-height: 1;
      }
      .plugline {
        font-size: var(--text-lg);
      }
      .where {
        display: flex;
        gap: var(--s4);
        color: var(--ink-2);
        font-stretch: 87.5%;
      }
      .where b {
        color: var(--ink);
      }
      .page-head {
        display: flex;
        align-items: center;
        gap: var(--s3);
        border-top: 1px solid var(--rule-strong);
        padding-top: var(--s3);
      }
      .led {
        width: 10px;
        height: 10px;
        border-radius: var(--radius-round);
        background: var(--led);
        box-shadow: 0 0 12px 1px color-mix(in srgb, var(--led) 60%, transparent);
      }
      .page-name {
        font-size: var(--text-xl);
        font-stretch: 87.5%;
        font-weight: 700;
      }
      .pages {
        display: flex;
        gap: 6px;
        margin-left: auto;
      }
      .pages span {
        width: 22px;
        height: 4px;
        border-radius: 2px;
        background: var(--key-off);
      }
      .pages span.on {
        background: var(--led);
      }
      .step-badge {
        padding: 2px 10px;
        border-radius: var(--radius-round);
        background: var(--red-fill);
        color: #fff;
        font-weight: 600;
        font-stretch: 87.5%;
      }
      .stage {
        flex: 1;
        display: flex;
        flex-direction: column;
        gap: var(--s4);
        min-height: 18rem;
      }
      .stage > .held-screen {
        flex: 1;
        align-content: center;
      }
      .dials {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: var(--s3);
      }
      .drawing {
        flex: 1;
        min-height: 6rem;
        max-height: 22rem;
        padding: var(--s2) var(--s3) 0;
      }
      .bottom {
        display: grid;
        gap: var(--s2);
        --step-h: 10px;
      }
      .bottom .row {
        display: flex;
        justify-content: space-between;
      }
      .empty {
        color: var(--ink-3);
        text-align: center;
      }
      @media (max-width: 640px) {
        :host {
          padding: var(--s4);
          --dial: 72px;
        }
        .dials {
          grid-template-columns: repeat(2, minmax(0, 1fr));
          row-gap: var(--s4);
        }
        .track {
          font-size: var(--text-2xl);
        }
      }
    `,
  ];

  private head(s: Screen) {
    const m = this.store.model;
    const g = m.global?.block;
    return html`<div class="top">
      <div class="who">
        <span class="track">${trackLabel(s.track)}</span>
        ${s.view ? plugLine(this.store, s.view.plug) : nothing}
      </div>
      <div class="where">
        ${m.chain ? html`<span>project <b>${m.chain.project}</b> · pattern <b>${m.chain.pattern}</b></span>` : nothing}
        ${g ? html`<span><b>${g.tempo}</b> bpm</span>` : nothing}
        <span>${m.play?.playing ? "▶ playing" : "■ stopped"}</span>
        ${m.synth ? html`<span>${m.synth.battery}%</span>` : nothing}
      </div>
    </div>`;
  }

  private pageHead(s: Screen) {
    const title =
      s.kind === "page" || s.kind === "track" ? pageName(s.page!.key) : s.kind === "project" ? "project" : s.kind;
    const led = s.kind === "page" ? pageLed(s.page!.key) : "var(--key-off)";
    const pages = s.view ? trackPages(s.view).filter((p) => p.key !== "track") : [];
    const held = this.store.model.ui?.heldStep ?? null;
    return html`<div class="page-head" style=${`--led: ${led}`}>
      <span class="led"></span>
      <span class="page-name">${title}</span>
      ${held !== null ? html`<span class="step-badge">step ${held + 1}</span>` : nothing}
      ${
        s.kind === "page"
          ? html`<span class="pages" aria-label=${`page ${(this.store.model.ui?.page ?? 0) + 1} of ${pages.length}`}
              >${pages.map((p) => html`<span class=${p.key === s.page!.key ? "on" : ""}></span>`)}</span
            >`
          : nothing
      }
    </div>`;
  }

  private drawing(s: Screen) {
    if (s.kind !== "page" || !s.view || !s.page) return nothing;
    const led = pageLed(s.page.key);
    const bytes = s.view.bytes;
    if (s.page.key === "envelope") {
      return html`<div class="drawing" style=${`--led: ${led}`}>${envelope(bytes, (s.track ?? 0) < 4)}</div>`;
    }
    if (s.page.key === "lfo") return html`<div class="drawing" style=${`--led: ${led}`}>${lfo(bytes)}</div>`;
    return nothing;
  }

  private stage(s: Screen) {
    const fresh = (i: number | null) => s.track !== null && this.fresh(s.track, i);
    switch (s.kind) {
      case "tempo":
        return tempoScreen(this.store);
      case "mixer":
        return mixerScreen(this.store, (t, i) => this.fresh(t, i));
      case "project":
        return projectScreen(this.store);
      case "none":
        return html`<p class="empty">Waiting for the OP-Z's project…</p>`;
      default:
        if (!s.view || !s.page) return html`<p class="empty">This track has no dials page.</p>`;
        return html`<div class="dials">${pageKnobs(s.view, s.page, fresh)}</div>
          ${this.drawing(s)}`;
    }
  }

  render() {
    const s = screenOf(this.store);
    const m = this.store.model;
    const t = s.track;
    const rec = t === null ? null : m.track(t);
    const head = m.playhead(this.store.now());
    return html`${this.head(s)} ${this.pageHead(s)}
      <section class="stage">${this.stage(s)}</section>
      ${
        t !== null
          ? html`<div class="bottom">
              ${steps(m.trigs(t), { playhead: m.play?.playing ? head?.[t] : null, held: m.ui?.heldStep, count: rec?.stepCount })}
              <div class="row label"><span>1</span><span>${rec?.stepCount ?? 16} steps</span></div>
            </div>`
          : nothing
      }`;
  }
}

customElements.define("oz-faithful", OzFaithful);
