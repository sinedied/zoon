/**
 * Concept 2, pages.
 * THESIS: the OP-Z's own model laid flat: every page a row, every encoder a column (green, blue, yellow, red), so the
 * sixteen parameters read as the device turns them, the row the dials are on framed. Each row's drawing beside it
 * (the plug, the envelope, the LFO or the arpeggiator's run, the stereo image), the track settings and the knob being
 * turned under them, the sequencer at the bottom.
 * OWN-WORLD: TE's cells and glyphs on zoon's black panel, the page LEDs' colours on the rows' heads.
 * FIRST VIEWPORT: the track over a 4 × 4 matrix of every parameter, the lit row framed, the whole view filled with no
 * scrolling. Taller than wide: each page a strip (its name, LED and drawing) over its four cells.
 * FORM: owner-pinned, the device-order variation of the full-track overview.
 */

import { TRACKS } from "@zoon/core";
import { P } from "@zoon/core/play/params.ts";
import { css, html, nothing, svg, unsafeCSS } from "lit";
import { LiveView, viewBase } from "../parts/base.ts";
import { plugIcon } from "../parts/knobs.ts";
import { type Overview, overviewOf, type Section } from "../parts/overview.ts";
import { pageLed, screenOf } from "../parts/screen-state.ts";
import { teArp, teEnvelope, teLfoPreview } from "../parts/te-draw.ts";
import {
  cell,
  type Fresh,
  gridStyles,
  headRow,
  keyboard,
  markRow,
  meters,
  mixerScreenTile,
  projectTile,
  scaleLine,
  seqTile,
  tempoTile,
  trackTile,
  turnedBlock,
} from "../parts/te-grid.ts";

/** Where a page sits among the OP-Z's four (its page LED). */
function pageNumber(o: Overview, key: Section["key"]): number {
  const keys = Object.keys(o.sections).filter((k) => k !== "track");
  return keys.indexOf(key) + 1;
}

/** The stereo image: a dot at the pan, as large as the level. */
function stereo(o: Overview, lit: boolean) {
  const pan = o.view.bytes[P.pan] ?? 128;
  const level = o.view.bytes[P.level] ?? 0;
  const x = 60 + (pan / 255) * 880;
  const r = 8 + (level / 255) * 62;
  return svg`<svg class=${`te-stereo ${lit ? "lit" : ""}`} viewBox="0 0 1000 200" aria-hidden="true">
    <line class="axis" x1="60" y1="100" x2="940" y2="100" />
    <line class="mid" x1="500" y1="40" x2="500" y2="160" />
    <text x="0" y="112">L</text><text x="1000" y="112" text-anchor="end">R</text>
    <circle cx=${x.toFixed(1)} cy="100" r=${r.toFixed(1)} />
  </svg>`;
}

const fr = (n: number) => `minmax(0, ${n}fr)`;

/** A matrix row: a page (four cells and its drawing) or one the OP-Z has no page for (sends, mixer, marks, keys). */
interface RowSpec {
  sec?: Section;
  name?: string;
  body?: unknown;
  side?: unknown;
  /** Its height in landscape, a page's being 1. */
  weight: number;
  /** Its body's height in portrait, in TE units (a page's cells 300). */
  tall: number;
}

/** Portrait: each row's head strip, in TE units. */
const STRIP = 120;
/** Portrait: the lower band (its strip, the track row, the knob turned, the sequencer), in TE units. */
const LOWER = STRIP + 300 + 300 + 300;

export class OzPages extends LiveView {
  static styles = [
    ...viewBase,
    gridStyles,
    css`
      :host {
        display: block;
        box-sizing: border-box;
        container: mx / size;
        overflow: hidden;
        padding: var(--s2) max(var(--s3), env(safe-area-inset-right)) max(var(--s2), env(safe-area-inset-bottom))
          max(var(--s3), env(safe-area-inset-left));
      }
      .mx {
        --ov-cols: 3000;
        --ov-rows: 1800;
        --ux: calc(100cqw / var(--ov-cols));
        --uy: calc(100cqh / var(--ov-rows));
        --u: min(var(--ux), var(--uy));
        display: grid;
        grid-template-rows: var(--mx-l);
        gap: calc(26 * var(--u));
        width: 100%;
        height: 100%;
      }
      .mx > .head {
        grid-row: 1;
      }
      .mx > .encrow {
        grid-row: 2;
      }
      .mx > .matrix,
      .mx > .heldwrap {
        grid-row: 3;
      }
      .mx > .lower {
        grid-row: 4;
      }
      .mx > .scale {
        grid-row: 5;
      }
      .matrix,
      .encrow {
        display: grid;
        grid-template-columns: ${unsafeCSS(`${fr(420)} repeat(4, ${fr(380)}) ${fr(1060)}`)};
      }
      .matrix {
        grid-template-rows: var(--mt-l);
        gap: 1px;
        padding: 1px;
        background: var(--hair);
        min-height: 0;
      }
      .encrow {
        gap: 1px;
        padding: 0 1px;
      }
      .encrow span {
        height: calc(14 * var(--u));
      }
      .encrow .green {
        background: var(--green-fill);
      }
      .encrow .blue {
        background: var(--blue-fill);
      }
      .encrow .yellow {
        background: var(--yellow-fill);
      }
      .encrow .red {
        background: var(--red-fill);
      }
      .prow {
        display: contents;
      }
      .prow > * {
        grid-row: var(--r);
        background: var(--bg);
        min-width: 0;
        min-height: 0;
      }
      .prow > .phead {
        grid-column: 1;
      }
      .prow > .cell:nth-child(2) {
        grid-column: 2;
      }
      .prow > .cell:nth-child(3) {
        grid-column: 3;
      }
      .prow > .cell:nth-child(4) {
        grid-column: 4;
      }
      .prow > .cell:nth-child(5) {
        grid-column: 5;
      }
      .prow > .draw {
        grid-column: 6;
      }
      .prow > .wide {
        grid-column: 2 / span 4;
        display: grid;
      }
      .matrix > .rowsel {
        grid-row: var(--r);
        grid-column: 1 / -1;
        border: max(2px, calc(10 * var(--u))) solid var(--sel);
        pointer-events: none;
        z-index: 1;
      }
      .phead {
        position: relative;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        padding: calc(30 * var(--u)) calc(36 * var(--u));
      }
      .phead .num {
        font-size: calc(40 * var(--u));
        font-weight: 600;
        color: var(--ink-3);
        font-variant-numeric: tabular-nums;
      }
      .phead .hint {
        display: none;
      }
      .pled {
        width: calc(60 * var(--u));
        height: calc(60 * var(--u));
        border-radius: 50%;
        border: max(1.5px, calc(6 * var(--u))) solid var(--off);
        flex: none;
      }
      .lit .pled {
        background: var(--led);
        border-color: var(--led);
        box-shadow: 0 0 calc(40 * var(--u)) calc(4 * var(--u)) color-mix(in srgb, var(--led) 55%, transparent);
      }
      .phead .sec {
        color: var(--ink-2);
      }
      .lit > .phead {
        background: var(--surface);
      }
      .lit .phead .sec {
        color: var(--ink);
      }
      .draw {
        position: relative;
        display: grid;
        grid-template: minmax(0, 1fr) / minmax(0, 1fr);
        place-items: center;
        padding: calc(30 * var(--u)) calc(60 * var(--u));
        overflow: hidden;
      }
      .draw > svg {
        width: 100%;
        height: 100%;
      }
      .draw.card {
        grid-template-columns: auto minmax(0, 1fr);
        place-items: center start;
        gap: calc(18 * var(--u));
      }
      .draw.card .icon {
        width: calc(160 * var(--u));
        height: calc(160 * var(--u));
        display: inline-block;
        background: var(--ink);
        mask: var(--icon) center / contain no-repeat;
      }
      .draw.card .txt {
        display: grid;
        gap: calc(14 * var(--u));
        min-width: 0;
      }
      .draw.card .pname {
        font-size: calc(96 * var(--u));
      }
      .draw.card .src {
        display: none;
      }
      .draw.card .ptype {
        font-size: calc(46 * var(--u));
        color: var(--ink-2);
      }
      .wide .meters,
      .wide .kb,
      .wide .markrow {
        height: 100%;
        min-height: 0;
      }
      .te-stereo {
        overflow: visible;
      }
      .te-stereo .axis,
      .te-stereo .mid {
        stroke: var(--hair);
        stroke-width: 4;
      }
      .te-stereo text {
        fill: var(--ink-3);
        font-size: 44px;
        font-weight: 700;
      }
      .te-stereo circle {
        fill: var(--off);
      }
      .te-stereo.lit circle {
        fill: var(--led-orange);
      }
      .lower {
        display: grid;
        grid-template-columns: ${unsafeCSS(`${fr(420)} ${fr(1520)} ${fr(1060)}`)};
        grid-template-rows: ${unsafeCSS(`${fr(1)} ${fr(1)}`)};
        gap: 1px;
        padding: 1px;
        background: var(--hair);
        min-height: 0;
      }
      .lower > * {
        background: var(--bg);
        min-width: 0;
        min-height: 0;
      }
      .lower > .thead {
        grid-column: 1;
        grid-row: 1;
      }
      .lower > .trk {
        grid-column: 2;
        grid-row: 1;
        grid-template-rows: none;
        grid-template-columns: repeat(var(--rows, 4), minmax(0, 1fr));
      }
      .lower > .trk .row {
        border-bottom: 0;
        border-right: 1px solid var(--hair);
      }
      .lower > .trk .row:last-child {
        border-right: 0;
      }
      .lower > .turned {
        grid-column: 3;
        grid-row: 1 / span 2;
        border-top: 0;
        padding: calc(36 * var(--u)) calc(50 * var(--u));
        overflow: hidden;
      }
      .lower > .turned > .text {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 3;
        overflow: hidden;
      }
      .lower > .seq {
        grid-column: 1 / span 2;
        grid-row: 2;
      }
      .heldwrap {
        display: grid;
        min-height: 0;
        border: 1px solid var(--hair);
      }

      @container mx (aspect-ratio < 1.1) {
        .mx {
          --ov-cols: 1720;
          --ov-rows: 2900;
          grid-template-rows: var(--mx-p);
        }
        .head {
          grid-template-columns: minmax(0, 1fr) auto;
        }
        .head .where,
        .mx > .encrow {
          display: none;
        }
        .matrix {
          grid-template-columns: repeat(4, minmax(0, 1fr));
          grid-template-rows: var(--mt-p);
        }
        .prow > .phead {
          grid-row: var(--rp);
          grid-column: 1 / -1;
          flex-direction: row;
          align-items: center;
          justify-content: start;
          gap: calc(30 * var(--u));
          padding: 0 calc(30 * var(--u));
        }
        .prow > .cell {
          grid-row: var(--rq);
        }
        .prow > .cell:nth-child(2) {
          grid-column: 1;
        }
        .prow > .cell:nth-child(3) {
          grid-column: 2;
        }
        .prow > .cell:nth-child(4) {
          grid-column: 3;
        }
        .prow > .cell:nth-child(5) {
          grid-column: 4;
        }
        .prow > .draw {
          grid-row: var(--rp);
          grid-column: 3 / -1;
          z-index: 1;
          background: transparent;
          padding: calc(14 * var(--u)) calc(30 * var(--u));
        }
        .prow > .draw.x {
          display: none;
        }
        .prow > .wide {
          grid-row: var(--rq);
          grid-column: 1 / -1;
        }
        .phead .hint {
          display: inline;
          margin-left: auto;
        }
        .matrix > .rowsel {
          grid-row: var(--rp) / span 2;
        }
        .draw.card {
          justify-content: end;
        }
        .draw.card .icon {
          width: calc(76 * var(--u));
          height: calc(76 * var(--u));
        }
        .draw.card .txt {
          grid-auto-flow: column;
          align-items: baseline;
          gap: calc(20 * var(--u));
        }
        .draw.card .pname {
          font-size: calc(64 * var(--u));
        }
        .draw.card .ptype {
          font-size: calc(38 * var(--u));
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .draw.card .src {
          display: none;
        }
        .lower {
          grid-template-columns: minmax(0, 1fr);
          grid-template-rows: ${unsafeCSS([STRIP, 300, 300, 300].map(fr).join(" "))};
        }
        .lower > .thead {
          grid-column: 1;
          grid-row: 1;
          flex-direction: row;
          align-items: center;
          padding: 0 calc(30 * var(--u));
        }
        .lower > .trk {
          grid-column: 1;
          grid-row: 2;
        }
        .lower > .turned {
          grid-column: 1;
          grid-row: 3;
          display: grid;
          grid-template-columns: auto minmax(0, 1fr);
          align-content: center;
          gap: calc(10 * var(--u)) calc(30 * var(--u));
          padding: calc(16 * var(--u)) calc(36 * var(--u));
        }
        .lower > .turned > .lbl,
        .lower > .turned > .byte,
        .lower > .turned > .hint {
          grid-column: 1;
        }
        .lower > .turned > .big {
          grid-column: 2;
          grid-row: 1 / span 2;
          font-size: calc(90 * var(--u));
        }
        .lower > .turned > .os {
          display: none;
        }
        .lower > .turned > .zstrip,
        .lower > .turned > .text {
          grid-column: 1 / -1;
        }
        .lower > .turned > .text {
          -webkit-line-clamp: 1;
        }
        .lower > .seq {
          grid-column: 1;
          grid-row: 4;
        }
      }
    `,
  ];

  private rowHead(o: Overview, sec: Section) {
    return html`<div class="phead">
      <span class="sec">${sec.title}</span>
      <span class="pled"></span>
      <span class="num">page ${pageNumber(o, sec.key)}</span>
    </div>`;
  }

  private drawing(o: Overview, sec: Section, t: number) {
    const tempo = this.store.model.global?.block.tempo ?? 120;
    switch (sec.key) {
      case "sound":
        return html`<div class="draw card">
          ${plugIcon(this.store, o.plug)}
          <span class="txt">
            <span class="pname">${o.plug.name}</span>
            ${o.plug.type ? html`<span class="ptype">${o.plug.type}</span>` : nothing}
            ${o.plug.source === "zoon" ? html`<span class="src">zoon</span>` : nothing}
          </span>
        </div>`;
      case "envelope":
        return html`<div class="draw">${teEnvelope(o.view.bytes, o.kind === "drum", sec.lit)}</div>`;
      case "lfo":
        return html`<div class="draw">${teLfoPreview(o.view.bytes, t, tempo, sec.lit)}</div>`;
      case "arp":
        return html`<div class="draw">${teArp(o.view.bytes, sec.lit)}</div>`;
      case "mix":
        return html`<div class="draw">${stereo(o, sec.lit)}</div>`;
      default:
        return html`<div class="draw"></div>`;
    }
  }

  /** Where row `i` sits: its landscape row, its portrait strip and body rows. */
  private place(i: number): string {
    return `--r: ${i + 1}; --rp: ${2 * i + 1}; --rq: ${2 * i + 2}`;
  }

  private row(o: Overview, r: RowSpec, i: number, fresh: Fresh, t: number) {
    const sec = r.sec;
    if (sec) {
      return html`<div class=${`prow ${sec.lit ? "lit" : ""}`} style=${`--led: ${pageLed(sec.key)}; ${this.place(i)}`}>
        ${this.rowHead(o, sec)} ${sec.knobs.map((_, k) => cell(o, sec, k, fresh))} ${this.drawing(o, sec, t)}
      </div>`;
    }
    return html`<div class="prow" style=${this.place(i)}>
      <div class="phead"><span class="sec">${r.name}</span>${r.side ?? nothing}</div>
      ${r.body}
      <div class="draw x">${r.side ?? nothing}</div>
    </div>`;
  }

  /** The rows the OP-Z has no page for: the sends, master's mixer, the marks, the keys. */
  private extras(o: Overview, fresh: Fresh): RowSpec[] {
    const out: RowSpec[] = [];
    if (o.sends) {
      out.push({
        name: "sends",
        body: html`<div class="wide"><div class="meters">${meters(o.sends, fresh)}</div></div>`,
        side: html`<span class="hint">into ${TRACKS[o.track]!.label}</span>`,
        weight: 1.5,
        tall: 420,
      });
    }
    if (o.mixer?.length) {
      out.push({
        name: "mixer",
        body: html`<div class="wide"><div class="meters">${meters(o.mixer, fresh)}</div></div>`,
        weight: 1.5,
        tall: 420,
      });
    }
    if (o.marked) {
      const tape = o.kind === "tape";
      out.push({
        name: tape ? "into tape" : "transposes",
        body: html`<div class="wide">${markRow(o)}</div>`,
        side: html`<span class="hint">${tape ? "the tracks the tape takes" : "the tracks master's notes move"}</span>`,
        weight: 1,
        tall: tape ? 380 : 300,
      });
    }
    const kb = keyboard(o);
    if (kb !== nothing) {
      const keys = o.plug.manifest?.doc?.keys || null;
      out.push({
        name: "keys",
        body: html`<div class="wide">${kb}</div>`,
        side: html`<span class="hint">${keys ? keys.name : ""}</span>`,
        weight: 1,
        tall: 380,
      });
    }
    return out;
  }

  render() {
    const fresh: Fresh = (t, i) => t !== null && this.fresh(t, i);
    const t = performance.now() / 1000;
    const o = overviewOf(this.store);
    if (!o) return html`<p class="hint waiting">waiting for the OP-Z's project…</p>`;
    const s = screenOf(this.store);
    const held =
      s.kind === "tempo"
        ? tempoTile(this.store)
        : s.kind === "mixer"
          ? mixerScreenTile(this.store, fresh)
          : s.kind === "project"
            ? projectTile(this.store)
            : null;
    const pages = Object.values(o.sections).filter((x): x is Section => !!x && x.key !== "track");
    const rows: RowSpec[] = [...pages.map((sec) => ({ sec, weight: 1, tall: 300 })), ...this.extras(o, fresh)];
    const land = rows.reduce((n, r) => n + r.weight, 0) || 4;
    const port = rows.reduce((n, r) => n + STRIP + r.tall, 0) || 4 * (STRIP + 300);
    const vars = [
      `--mx-l: auto auto ${fr(land)} ${fr(2)} auto`,
      `--mx-p: auto 0px ${fr(port)} ${fr(LOWER)} auto`,
      `--mt-l: ${rows.map((r) => fr(r.weight)).join(" ") || fr(1)}`,
      `--mt-p: ${rows.map((r) => `${fr(STRIP)} ${fr(r.tall)}`).join(" ") || fr(1)}`,
    ].join("; ");
    const lit = rows.findIndex((r) => r.sec?.lit);
    return html`<div class="mx" style=${vars}>
      ${headRow(this.store, o)}
      <div class="encrow" aria-hidden="true">
        <i></i><span class="green"></span><span class="blue"></span><span class="yellow"></span><span class="red"></span>
      </div>
      ${
        held
          ? html`<div class="heldwrap">${held}</div>`
          : html`<div class="matrix">
              ${rows.length ? rows.map((r, i) => this.row(o, r, i, fresh, t)) : html`<p class="hint">this track has no sound parameters</p>`}
              ${lit >= 0 ? html`<span class="rowsel" style=${this.place(lit)}></span>` : nothing}
            </div>`
      }
      <div class="lower">
        <div class="phead thead"><span class="sec">${o.held ? `step ${o.held.step + 1}` : "track"}</span></div>
        ${trackTile(o, fresh)} ${turnedBlock(this.store, o)} ${seqTile(o)}
      </div>
      ${scaleLine(o)}
    </div>`;
  }
}

customElements.define("oz-pages", OzPages);
