/**
 * Concept 2, pages.
 * THESIS: the OP-Z's own model laid flat: every page a row, every encoder a column (green, blue, yellow, red), so the
 * sixteen parameters read as the device turns them, the row the dials are on framed. Each row's drawing beside it
 * (the plug, the envelope, the LFO or the arpeggiator's run, the stereo image), the track settings and the knob being
 * turned under them, the sequencer at the bottom.
 * OWN-WORLD: TE's cells and glyphs on zoon's black panel, the page LEDs' colours on the rows' heads.
 * FIRST VIEWPORT: the track over a 4 × 4 matrix of every parameter, the lit row framed.
 * FORM: owner-pinned, the device-order variation of the full-track overview.
 */

import { TRACKS } from "@zoon/core";
import { P } from "@zoon/core/play/params.ts";
import { css, html, nothing, svg } from "lit";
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

export class OzPages extends LiveView {
  static styles = [
    ...viewBase,
    gridStyles,
    css`
      :host {
        display: block;
        container: mx / inline-size;
        padding: var(--s4) var(--s5);
      }
      .mx {
        --u: min(calc(100cqw / 3000), calc((100dvh - 7rem) / 2150));
        display: grid;
        gap: calc(36 * var(--u));
        width: calc(3000 * var(--u) + 2px);
        margin: 0 auto;
      }
      .matrix {
        display: grid;
        grid-template-columns: calc(420 * var(--u)) repeat(4, calc(380 * var(--u))) minmax(0, 1fr);
        grid-auto-rows: minmax(calc(300 * var(--u)), auto);
        gap: 1px;
        padding: 1px;
        background: var(--hair);
      }
      .matrix > *,
      .row > * {
        background: var(--bg);
        min-width: 0;
      }
      .enc {
        height: calc(16 * var(--u));
        align-self: end;
      }
      .matrix .enchead {
        display: contents;
      }
      .encrow {
        display: grid;
        grid-template-columns: calc(420 * var(--u)) repeat(4, calc(380 * var(--u))) minmax(0, 1fr);
        gap: 1px;
        padding: 0 1px;
      }
      .encrow span {
        height: max(3px, calc(14 * var(--u)));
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
      .row {
        display: contents;
      }
      .row > * {
        grid-row: var(--r);
      }
      .row > .phead {
        grid-column: 1;
      }
      .row > .cell:nth-child(2) {
        grid-column: 2;
      }
      .row > .cell:nth-child(3) {
        grid-column: 3;
      }
      .row > .cell:nth-child(4) {
        grid-column: 4;
      }
      .row > .cell:nth-child(5) {
        grid-column: 5;
      }
      .row > .draw {
        grid-column: 6;
      }
      .phead {
        position: relative;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        padding: calc(30 * var(--u)) calc(36 * var(--u));
      }
      .phead .num {
        font-size: max(10px, calc(40 * var(--u)));
        font-weight: 600;
        color: var(--ink-3);
        font-variant-numeric: tabular-nums;
      }
      .pled {
        width: calc(60 * var(--u));
        height: calc(60 * var(--u));
        border-radius: 50%;
        border: max(1.5px, calc(6 * var(--u))) solid var(--off);
      }
      .lit .pled {
        background: var(--led);
        border-color: var(--led);
        box-shadow: 0 0 calc(40 * var(--u)) calc(4 * var(--u)) color-mix(in srgb, var(--led) 55%, transparent);
      }
      .lit .phead .sec {
        color: var(--ink);
      }
      .phead .sec {
        color: var(--ink-2);
      }
      .matrix > .rowsel {
        grid-column: 1 / -1;
        background: none;
        border: max(2px, calc(10 * var(--u))) solid var(--sel);
        pointer-events: none;
        z-index: 1;
      }
      .lit .phead {
        background: var(--surface);
      }
      .draw {
        position: relative;
        display: grid;
        grid-template: minmax(0, 1fr) / minmax(0, 1fr);
        place-items: center;
        padding: calc(30 * var(--u)) calc(60 * var(--u));
        min-height: 0;
        overflow: hidden;
      }
      .draw > svg {
        width: 100%;
        height: 100%;
      }
      .wide .sendm {
        min-height: calc(460 * var(--u));
      }
      .phead .hint {
        display: none;
      }
      .draw.card {
        place-items: center start;
        gap: calc(18 * var(--u));
        grid-template-columns: auto minmax(0, 1fr);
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
        font-size: max(16px, calc(110 * var(--u)));
      }
      .draw.card .ptype {
        font-size: max(11px, calc(46 * var(--u)));
        color: var(--ink-2);
      }
      .row > .wide {
        grid-column: 2 / span 4;
      }
      .wide {
        display: grid;
      }
      .wide .meters,
      .wide .kb,
      .wide .markrow {
        height: 100%;
      }
      .te-stereo {
        width: 100%;
        height: 100%;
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
        grid-template-columns: calc(420 * var(--u)) calc(1520 * var(--u)) minmax(0, 1fr);
        grid-template-rows: calc(300 * var(--u)) calc(300 * var(--u));
        gap: 1px;
        padding: 1px;
        background: var(--hair);
      }
      .lower > * {
        background: var(--bg);
        min-width: 0;
      }
      .lower .trk {
        grid-column: 2;
        grid-row: 1;
        grid-template-rows: none;
        grid-template-columns: repeat(var(--rows, 4), minmax(0, 1fr));
      }
      .lower .trk .row {
        display: flex;
        border-bottom: 0;
        border-right: 1px solid var(--hair);
      }
      .lower .trk .row:last-child {
        border-right: 0;
      }
      .lower .turned {
        grid-column: 3;
        grid-row: 1 / span 2;
        border-top: 0;
        padding: calc(36 * var(--u)) calc(50 * var(--u));
      }
      .lower .seq {
        grid-column: 1 / span 2;
        grid-row: 2;
      }
      .lower .thead {
        grid-row: 1;
      }
      .heldwrap {
        display: grid;
        min-height: calc(1200 * var(--u));
        border: 1px solid var(--hair);
      }

      @container mx (max-width: 759px) {
        .mx {
          --u: calc((100cqw - 2px) / 1720);
          width: 100%;
        }
        .head {
          grid-template-columns: 1fr auto;
        }
        .head .where {
          display: none;
        }
        .matrix {
          grid-template-columns: repeat(4, minmax(0, 1fr));
          grid-auto-rows: auto;
        }
        .encrow,
        .matrix > .rowsel {
          display: none;
        }
        .row > *,
        .row > .phead,
        .row > .cell:nth-child(n),
        .row > .draw,
        .row > .wide {
          grid-row: auto;
          grid-column: auto;
        }
        .row > .phead,
        .row > .draw,
        .row > .wide {
          grid-column: 1 / -1;
        }
        .phead {
          grid-column: 1 / -1;
          flex-direction: row;
          align-items: center;
          gap: calc(30 * var(--u));
          padding: calc(24 * var(--u)) calc(30 * var(--u));
        }
        .matrix > .cell {
          height: calc(380 * var(--u));
        }
        .draw {
          grid-column: 1 / -1;
          height: calc(320 * var(--u));
        }
        .row > .draw.x {
          display: none;
        }
        .phead .hint {
          display: inline;
          margin-left: auto;
        }
        .wide {
          grid-column: 1 / -1;
          height: calc(520 * var(--u));
        }
        .lower {
          grid-template-columns: minmax(0, 1fr);
          grid-template-rows: none;
        }
        .lower > * {
          grid-column: 1 !important;
          grid-row: auto !important;
        }
        .lower .trk {
          height: calc(300 * var(--u));
        }
        .lower .seq {
          height: calc(300 * var(--u));
        }
      }
    `,
  ];

  private rowHead(o: Overview, sec: Section) {
    const led = pageLed(sec.key);
    return html`<div class="phead" style=${`--led: ${led}`}>
      <span class="sec">${sec.title}</span>
      <span class="pled"></span>
      <span class="num">page ${pageNumber(o, sec.key)}</span>
    </div>`;
  }

  private drawing(o: Overview, sec: Section, t: number) {
    const tempo = this.store.model.global?.block.tempo ?? 120;
    const sel = "";
    switch (sec.key) {
      case "sound":
        return html`<div class=${`draw card ${sel}`}>
          ${plugIcon(this.store, o.plug)}
          <span class="txt">
            <span class="pname">${o.plug.name}</span>
            ${o.plug.type ? html`<span class="ptype">${o.plug.type}</span>` : nothing}
            ${o.plug.source === "zoon" ? html`<span class="src">zoon</span>` : nothing}
          </span>
        </div>`;
      case "envelope":
        return html`<div class=${`draw ${sel}`}>${teEnvelope(o.view.bytes, o.kind === "drum", sec.lit)}</div>`;
      case "lfo":
        return html`<div class=${`draw ${sel}`}>${teLfoPreview(o.view.bytes, t, tempo, sec.lit)}</div>`;
      case "arp":
        return html`<div class=${`draw ${sel}`}>${teArp(o.view.bytes, sec.lit)}</div>`;
      case "mix":
        return html`<div class=${`draw ${sel}`}>${stereo(o, sec.lit)}</div>`;
      default:
        return html`<div class="draw"></div>`;
    }
  }

  private pageRow(o: Overview, sec: Section, fresh: Fresh, t: number, row: number) {
    return html`<div class=${`row ${sec.lit ? "lit" : ""}`} style=${`--led: ${pageLed(sec.key)}; --r: ${row}`}>
      ${this.rowHead(o, sec)} ${sec.knobs.map((_, i) => cell(o, sec, i, fresh))} ${this.drawing(o, sec, t)}
    </div>`;
  }

  /** A row the OP-Z has no page for: the sends, the marks, the keys, master's mixer. */
  private extraRow(row: number, name: string, body: unknown, side: unknown = nothing) {
    return html`<div class="row" style=${`--r: ${row}`}>
      <div class="phead"><span class="sec">${name}</span>${side}</div>
      ${body}
      <div class="draw x">${side}</div>
    </div>`;
  }

  private extras(o: Overview, fresh: Fresh, first: number) {
    const out: unknown[] = [];
    const next = () => first + out.length;
    if (o.sends) {
      out.push(
        this.extraRow(
          next(),
          "sends",
          html`<div class="wide"><div class="meters sendm">${meters(o.sends, fresh)}</div></div>`,
          html`<span class="hint">into ${TRACKS[o.track]!.label}</span>`,
        ),
      );
    }
    if (o.mixer?.length) {
      out.push(
        this.extraRow(
          next(),
          "mixer",
          html`<div class="wide"><div class="meters">${meters(o.mixer, fresh)}</div></div>`,
        ),
      );
    }
    if (o.marked) {
      const tape = o.kind === "tape";
      out.push(
        this.extraRow(
          next(),
          tape ? "into tape" : "transposes",
          html`<div class="wide">${markRow(o)}</div>`,
          html`<span class="hint">${tape ? "the tracks the tape takes" : "the tracks master's notes move"}</span>`,
        ),
      );
    }
    const kb = keyboard(o);
    if (kb !== nothing) {
      const keys = o.plug.manifest?.doc?.keys || null;
      out.push(
        this.extraRow(
          next(),
          "keys",
          html`<div class="wide">${kb}</div>`,
          html`<span class="hint">${keys ? keys.name : ""}</span>`,
        ),
      );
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
    return html`<div class="mx">
      ${headRow(this.store, o)}
      ${
        held
          ? html`<div class="heldwrap">${held}</div>`
          : html`<div class="encrow" aria-hidden="true">
                <i></i><span class="green"></span><span class="blue"></span><span class="yellow"></span
                ><span class="red"></span>
              </div>
              <div class="matrix">
                ${pages.length ? pages.map((sec, i) => this.pageRow(o, sec, fresh, t, i + 1)) : html`<p class="hint">this track has no sound parameters</p>`}
                ${this.extras(o, fresh, pages.length + 1)}
                ${pages.map((sec, i) => (sec.lit ? html`<span class="rowsel" style=${`grid-row: ${i + 1}`}></span>` : nothing))}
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
