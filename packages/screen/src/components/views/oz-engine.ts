/**
 * Concept 3, engine.
 * THESIS: TE's overview for the device, zoon's engine page beside it, live: the grid on the left as TE draws it, on
 * the right the engine itself, its icon, its type line, the knob being turned large, then every knob it gives a job
 * or zones (where it sits on the OP-Z, its value, the zone it is in, its line) and its 24 keys. Made for building and
 * debugging an engine: what each byte means now, in the engine's words.
 * OWN-WORLD: TE's grid on the left, zoon's reading type on the right (the engines page's voice).
 * FIRST VIEWPORT: the grid at two thirds of the width, the engine's card and the turned knob at the right.
 * FORM: owner-pinned, the engine-reading variation of the full-track overview.
 */

import type { KnobView } from "@zoon/core/play/naming.ts";
import { css, html, nothing } from "lit";
import { LiveView, viewBase } from "../parts/base.ts";
import { osName, plugIcon, zonesOf } from "../parts/knobs.ts";
import { dialOf, type Overview, overviewOf, type Section } from "../parts/overview.ts";
import { board, boardStyles } from "../parts/te-board.ts";
import { cellValue, gridStyles, keyboard, turnedBlock } from "../parts/te-grid.ts";

const PAGE_WORD: Record<Section["key"], string> = {
  sound: "sound",
  envelope: "envelope",
  lfo: "lfo",
  arp: "arp",
  mix: "mix",
  track: "track held",
};

export class OzEngine extends LiveView {
  static styles = [
    ...viewBase,
    gridStyles,
    boardStyles,
    css`
      :host {
        display: block;
        container: eng / inline-size;
        padding: var(--s4) var(--s5);
      }
      .split {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(18rem, 27rem);
        gap: var(--s6);
        align-items: start;
      }
      .left {
        container: ov / inline-size;
        min-width: 0;
      }
      .panel {
        display: grid;
        gap: var(--s5);
        position: sticky;
        top: 4.5rem;
        max-height: calc(100dvh - 6rem);
        overflow-y: auto;
        padding-right: var(--s2);
        scrollbar-width: thin;
        --u: 0.42px;
      }
      .card {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        gap: var(--s2) var(--s4);
        align-items: center;
      }
      .card .icon {
        grid-row: span 2;
        width: 4.5rem;
        height: 4.5rem;
        display: inline-block;
        background: var(--ink);
        mask: var(--icon) center / contain no-repeat;
      }
      .card h2 {
        margin: 0;
        font-size: var(--text-3xl);
        font-stretch: 75%;
        font-weight: 700;
        line-height: 1;
      }
      .card .type {
        color: var(--ink-2);
      }
      .card .who {
        grid-column: 1 / -1;
        font-size: var(--text-sm);
        color: var(--ink-3);
      }
      .panel .turned {
        border-top: 1px solid var(--hair);
        padding-top: var(--s4);
        --u: 0.5px;
      }
      h3 {
        margin: 0;
        font-size: var(--text-sm);
        font-stretch: 75%;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--ink-2);
      }
      section {
        display: grid;
        gap: var(--s3);
      }
      ol {
        display: grid;
        gap: 0;
        margin: 0;
        padding: 0;
        list-style: none;
        border-top: 1px solid var(--hair);
      }
      li {
        position: relative;
        display: grid;
        gap: var(--s2);
        padding: var(--s3) 0;
        border-bottom: 1px solid var(--hair);
      }
      li.fresh::after {
        inset: 0 calc(-1 * var(--s2));
        border-width: 2px;
      }
      .kh {
        display: flex;
        align-items: baseline;
        gap: var(--s2);
        min-width: 0;
      }
      .kh .where {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex: none;
        font-size: var(--text-xs);
        font-stretch: 75%;
        font-weight: 700;
        text-transform: uppercase;
        color: var(--ink-3);
      }
      .kh .where i {
        width: 9px;
        height: 9px;
        border-radius: 50%;
        background: var(--c, var(--off));
      }
      .kh .name {
        font-stretch: 87.5%;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.02em;
      }
      .kh .osn {
        font-size: var(--text-xs);
        color: var(--ink-3);
      }
      .kh .v {
        margin-left: auto;
        font-stretch: 87.5%;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
      }
      .kh .b {
        font-family: var(--font-data);
        font-size: var(--text-xs);
        color: var(--ink-3);
        min-width: 2.2rem;
        text-align: right;
      }
      li .text {
        margin: 0;
        font-size: var(--text-sm);
        color: var(--ink-2);
        line-height: 1.4;
        max-width: 60ch;
      }
      .zstrip span {
        padding: 4px 4px;
        font-size: 0.7rem;
      }
      .panel .kb {
        height: 7.5rem;
        border: 1px solid var(--hair);
        --u: 0.33px;
      }
      .panel .kb .wk,
      .panel .kb .bk {
        font-size: 0.6rem;
      }
      .ktext {
        margin: 0;
        font-size: var(--text-sm);
        color: var(--ink-2);
      }
      .none {
        color: var(--ink-3);
        font-size: var(--text-sm);
      }
      @container eng (max-width: 1000px) {
        .split {
          grid-template-columns: minmax(0, 1fr);
        }
        .panel {
          position: static;
          max-height: none;
          overflow: visible;
        }
      }
    `,
  ];

  /** Every knob the engine gives a name, a job or zones, by page, then P1 and P2 of an engine with no doc. */
  private knobs(o: Overview): { sec: Section; k: KnobView; i: number }[] {
    const out: { sec: Section; k: KnobView; i: number }[] = [];
    for (const sec of Object.values(o.sections)) {
      if (!sec) continue;
      sec.knobs.forEach((k, i) => {
        if (k.custom || (k.index !== null && k.index <= 1)) out.push({ sec, k, i });
      });
    }
    return out;
  }

  private item(o: Overview, sec: Section, k: KnobView, i: number) {
    const dial = dialOf(sec, i);
    const zones = zonesOf(o.view, k);
    const fresh = this.fresh(o.track, k.index);
    const os = osName(o.view, k);
    return html`<li class=${`${dial ?? ""} ${fresh ? "fresh" : ""}`}>
      <div class="kh">
        <span class="where"><i></i>${PAGE_WORD[sec.key]}</span>
        <span class="name">${k.label}</span>
        ${os ? html`<span class="osn">${os} on the OP-Z</span>` : nothing}
        <span class="v">${k.inert ? "unused" : cellValue(o, k)}</span>
        <span class="b">${k.index === null ? "" : k.value}</span>
      </div>
      ${
        zones.length > 1
          ? html`<span class="zstrip">${zones.map(
              (z) =>
                html`<span class=${k.value >= z.from && k.value <= z.to ? "on" : ""} style=${`flex: ${z.to - z.from + 1}`}
                  >${z.name}</span
                >`,
            )}</span>`
          : nothing
      }
      ${k.text ? html`<p class="text">${k.text}</p>` : nothing}
    </li>`;
  }

  private panel(o: Overview) {
    const p = o.plug;
    const m = p.manifest;
    const who =
      p.source === "zoon"
        ? `zoon engine · plug ${p.id}${m ? ` · v${m.plug.version}` : ""}`
        : p.source === "te"
          ? `teenage engineering's engine · plug ${p.id}`
          : p.source === "sample"
            ? "your sample pack"
            : `plug ${p.id}`;
    const knobs = this.knobs(o);
    const kb = keyboard(o);
    const keys = m?.doc?.keys || null;
    return html`<aside class="panel" aria-label="engine">
      <div class="card">
        ${plugIcon(this.store, p)}
        <h2>${p.name}</h2>
        <span class="type">${p.type ?? ""}</span>
        <span class="who">${who}</span>
      </div>
      ${turnedBlock(this.store, o, { recent: 6000 })}
      <section aria-label="its knobs">
        <h3>${p.source === "zoon" ? "its knobs" : "p1 and p2"}</h3>
        ${
          knobs.length
            ? html`<ol>${knobs.map(({ sec, k, i }) => this.item(o, sec, k, i))}</ol>`
            : html`<p class="none">This track has no sound parameters.</p>`
        }
      </section>
      ${
        kb !== nothing
          ? html`<section aria-label="its keys">
              <h3>keys · ${keys ? keys.name : ""}</h3>
              ${keys?.text ? html`<p class="ktext">${keys.text}</p>` : nothing} ${kb}
            </section>`
          : nothing
      }
    </aside>`;
  }

  render() {
    const o = overviewOf(this.store);
    const fresh = (t: number | null, i: number | null) => t !== null && this.fresh(t, i);
    return html`<div class="split">
      <div class="left">${board(this.store, fresh, performance.now() / 1000, { zoon: false })}</div>
      ${o ? this.panel(o) : nothing}
    </div>`;
  }
}

customElements.define("oz-engine", OzEngine);
