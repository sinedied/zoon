/**
 * Concept 2, dashboard.
 * THESIS: the whole OP-Z at once: twelve tracks, each a row of its pages, so nothing hides behind a page you're not
 * on. Refuses the one-thing-at-a-time device screen.
 * OWN-WORLD: zoon's black panel, ruled rows like TE's reference tables, each page block underlined in its LED colour,
 * small dials in their encoder colours, tabular values, the active track's row opened.
 * STORY: see every track's sound, envelope, LFO and mix side by side. The track and page the OP-Z is on are lit, a
 * value that moves flashes where it sits.
 * FIRST VIEWPORT: a strip (project, pattern, chain, tempo, mixer, held), then the rows kick to master, the active one
 * taller with names, its current page outlined.
 * FORM: user-pinned concept 2 of 4, TE's reference tables as the staging.
 */

import { TRACKS } from "@zoon/core";
import { type PageKey, type PageView, type TrackView, trackPages } from "@zoon/core/play/naming.ts";
import { css, html, nothing } from "lit";
import { LiveView, viewBase } from "../parts/base.ts";
import { knob, steps } from "../parts/draw.ts";
import { partStyles, plugLine, zoneStrip } from "../parts/knobs.ts";
import { DIALS, GROUPS, heldWords, pageLed, pageName, screenOf, swingText } from "../parts/screen-state.ts";

const COLUMNS: readonly PageKey[] = ["sound", "envelope", "lfo", "mix"];

export class OzDashboard extends LiveView {
  static styles = [
    ...viewBase,
    partStyles,
    css`
      :host {
        display: block;
        padding: var(--s4) var(--s4) var(--s6);
      }
      .strip {
        display: flex;
        flex-wrap: wrap;
        align-items: end;
        gap: var(--s3) var(--s6);
        padding-bottom: var(--s3);
        border-bottom: 1px solid var(--rule-strong);
      }
      .fact {
        display: grid;
        gap: 2px;
      }
      .fact b {
        font-size: var(--text-lg);
        font-stretch: 87.5%;
        font-weight: 700;
      }
      .bars {
        display: flex;
        gap: var(--s2);
        align-items: end;
      }
      .bar {
        display: grid;
        justify-items: center;
        gap: 2px;
      }
      .bar i {
        display: block;
        width: 8px;
        height: 24px;
        border-radius: 2px;
        background: var(--key-off);
        position: relative;
        overflow: hidden;
      }
      .bar i::after {
        content: "";
        position: absolute;
        inset: 0;
        background: var(--ink-2);
        transform-origin: bottom;
        transform: scaleY(var(--v));
      }
      .chips {
        display: flex;
        gap: 4px;
        flex-wrap: wrap;
      }
      .chip {
        padding: 2px 8px;
        border-radius: var(--radius-round);
        background: var(--key);
        color: var(--key-ink);
        font-weight: 600;
        font-stretch: 87.5%;
        font-size: var(--text-sm);
      }
      .grid {
        display: grid;
        grid-template-columns: 7.5rem minmax(9rem, 1.1fr) repeat(4, minmax(10rem, 1fr));
        min-width: 64rem;
      }
      .scroll {
        overflow-x: auto;
      }
      .head {
        display: contents;
      }
      .head > div {
        padding: var(--s2) var(--s2) var(--s1);
        border-bottom: 1px solid var(--rule);
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .head .led {
        width: 7px;
        height: 7px;
        border-radius: var(--radius-round);
        background: var(--led);
      }
      .row {
        display: contents;
      }
      .row > div {
        padding: var(--s2);
        border-bottom: 1px solid var(--rule);
        min-width: 0;
      }
      .row.active > div {
        background: var(--surface);
      }
      .name {
        display: grid;
        align-content: start;
        gap: var(--s1);
      }
      .name b {
        font-stretch: 87.5%;
        font-weight: 700;
        font-size: var(--text-lg);
        line-height: 1;
      }
      .name .num {
        color: var(--ink-3);
        font-size: var(--text-xs);
      }
      .row:not(.active) .plugline .ptype {
        display: none;
      }
      .tsteps {
        margin-top: var(--s2);
        --step-h: 4px;
        --step-gap: 2px;
      }
      .block {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 4px;
        border-radius: var(--radius-key);
        box-shadow: inset 0 -2px 0 color-mix(in srgb, var(--led) 55%, transparent);
        padding-bottom: 6px;
      }
      .block.current {
        box-shadow:
          inset 0 0 0 1px var(--led),
          inset 0 -2px 0 var(--led);
        padding: 4px 4px 6px;
      }
      .mini {
        display: grid;
        justify-items: center;
        gap: 1px;
        min-width: 0;
        border-radius: 4px;
        padding: 2px 0;
        transition: background var(--t-med) var(--ease-out);
      }
      .mini.fresh {
        background: color-mix(in srgb, var(--yellow-fill) 24%, transparent);
      }
      .mini .dial {
        width: 26px;
      }
      .mini .v {
        font-size: var(--text-sm);
        font-stretch: 87.5%;
        font-weight: 600;
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .mini .l {
        font-size: var(--text-xs);
        font-stretch: 75%;
        color: var(--ink-3);
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .mini.custom .l {
        color: var(--ink-2);
      }
      .mini.locked .v {
        color: var(--red);
      }
      .row:not(.active) .mini .l {
        display: none;
      }
      .row.active .mini .dial {
        width: 40px;
      }
      .row.active .mini .v {
        font-size: var(--text-md);
      }
      .zones {
        grid-column: 1 / -1;
      }
      .nopage {
        color: var(--ink-3);
        font-size: var(--text-xs);
        align-self: center;
      }
      .empty {
        color: var(--ink-3);
        padding: var(--s5) 0;
      }
      /* a phone: each track a ruled block, its name and plug on one line, its pages two by two */
      @media (max-width: 900px) {
        .grid {
          display: block;
          min-width: 0;
        }
        .head {
          display: none;
        }
        .row {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: var(--s2);
          padding: var(--s3) 0;
          border-bottom: 1px solid var(--rule);
        }
        .row > div {
          border-bottom: 0;
          padding: 0;
        }
        .row.active {
          background: var(--surface);
          margin: 0 calc(-1 * var(--s4));
          padding: var(--s3) var(--s4);
        }
        .row.active > div {
          background: none;
        }
        .name {
          grid-column: 1;
        }
        .row > [role="cell"]:nth-child(2) {
          grid-column: 2;
          align-self: start;
        }
        .row:not(.active) .mini .dial {
          width: 22px;
        }
      }
    `,
  ];

  private strip() {
    const s = this.store;
    const m = s.model;
    const g = m.global?.block;
    const held = heldWords(s);
    return html`<div class="strip">
      ${m.chain ? html`<div class="fact"><span class="label">project · pattern</span><b>${m.chain.project} · ${m.chain.pattern}</b></div>` : nothing}
      ${m.chain && m.chain.chain.length > 1 ? html`<div class="fact"><span class="label">chain</span><b>${m.chain.chain.join(" ")}</b></div>` : nothing}
      ${g ? html`<div class="fact"><span class="label">tempo · swing</span><b>${g.tempo} · ${swingText(g.swing)}</b></div>` : nothing}
      <div class="fact"><span class="label">play</span><b>${m.play?.playing ? "▶" : "■"}</b></div>
      ${
        g
          ? html`<div class="fact">
              <span class="label">mixer</span>
              <div class="bars">
                ${GROUPS.map((n, i) => html`<span class="bar" title=${`${n} ${g.groups[i]}`}><i style=${`--v: ${g.groups[i]! / 255}`}></i></span>`)}
              </div>
            </div>`
          : nothing
      }
      ${held.length ? html`<div class="fact"><span class="label">held</span><div class="chips">${held.map((h) => html`<span class="chip">${h}</span>`)}</div></div>` : nothing}
      ${m.synth ? html`<div class="fact"><span class="label">battery</span><b>${m.synth.battery}%</b></div>` : nothing}
    </div>`;
  }

  private block(view: TrackView, page: PageView, current: boolean, active: boolean) {
    const led = pageLed(page.key);
    const zoned = active ? page.knobs.find((k) => k.zone && k.custom) : undefined;
    return html`<div class=${`block ${current ? "current" : ""}`} style=${`--led: ${led}`}>
      ${page.knobs.map((k, i) => {
        const cls = [
          "mini",
          k.custom ? "custom" : "",
          k.locked ? "locked" : "",
          this.fresh(view.track, k.index) ? "fresh" : "",
        ].join(" ");
        return html`<div class=${cls} title=${`${k.label}: ${k.display} (${k.value})${k.zone ? ` · ${k.zone}` : ""}${k.text ? `\n${k.text}` : ""}`}>
          <span class="dial">${knob(k.value, { dial: DIALS[i], bipolar: k.bipolar, inert: k.inert })}</span>
          <span class="v">${k.inert ? "—" : k.display}</span>
          <span class="l">${k.label}${k.sublabel ? ` · ${k.sublabel}` : ""}</span>
        </div>`;
      })}
      ${zoned ? zoneStrip(view, zoned) : nothing}
    </div>`;
  }

  render() {
    const s = this.store;
    const m = s.model;
    if (!m.bank) return html`${this.strip()}<p class="empty">Waiting for the OP-Z's project…</p>`;
    const screen = screenOf(s);
    const heads = m.playhead(s.now());
    return html`${this.strip()}
      <div class="scroll">
        <div class="grid" role="table" aria-label="every track's pages">
          <div class="head" role="row">
            <div class="label" role="columnheader">track</div>
            <div class="label" role="columnheader">plays</div>
            ${COLUMNS.map((c) => html`<div class="label" role="columnheader" style=${`--led: ${pageLed(c)}`}><span class="led"></span>${pageName(c)}</div>`)}
          </div>
          ${TRACKS.slice(0, 12).map((t) => {
            const view = s.view(t.index);
            if (!view) return nothing;
            const pages = trackPages(view);
            const active = m.activeTrack === t.index;
            const rec = m.track(t.index);
            return html`<div class=${`row ${active ? "active" : ""}`} role="row">
              <div class="name" role="rowheader">
                <span class="num">${t.index + 1}</span><b>${t.label}</b>
                <div class="tsteps">${steps(m.trigs(t.index), { playhead: m.play?.playing ? heads?.[t.index] : null, count: rec?.stepCount })}</div>
              </div>
              <div role="cell">${plugLine(s, view.plug)}</div>
              ${COLUMNS.map((c) => {
                const page = pages.find((p) => p.key === c || (c === "lfo" && p.key === "arp"));
                const current = active && screen.kind === "page" && screen.page?.key === page?.key;
                return html`<div role="cell">${page ? this.block(view, page, current, active) : html`<span class="nopage">—</span>`}</div>`;
              })}
            </div>`;
          })}
        </div>
      </div>`;
  }
}

customElements.define("oz-dashboard", OzDashboard);
