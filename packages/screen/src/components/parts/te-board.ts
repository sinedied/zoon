/**
 * TE's overview board, placed as TE's app places it (the Unity scene of the OP-Z app 1.3.1, in canvas units): the
 * label column, four 300-unit cells a row, the mix block, the track column and, where TE has its touch pad, zoon's
 * column. Laid out per kind: an instrument's sound, envelope and LFO rows, FX1/FX2's sound with timing and dry
 * level, LFO and sends, the tape's sound, marks and keys, master's sound, envelope, marks and mixer. A held tempo,
 * mixer or project button takes the parameters' place, the sequencer stays. It fills its view exactly, no scrolling:
 * the tracks follow the view's width and height in TE's proportions, the cells' content scales with the tighter of
 * the two (`--u`). A view taller than 1.25 times its width gets the portrait arrangement, on a 1,700-unit canvas.
 */

import { knobView, MODULE_TRACK, MOTION_TRACK } from "@zoon/core/play/naming.ts";
import { P } from "@zoon/core/play/params.ts";
import { css, html, nothing, unsafeCSS } from "lit";
import type { LiveStore } from "../../state/live.ts";
import { plugIcon } from "./knobs.ts";
import { type Overview, overviewOf, trackKnob } from "./overview.ts";
import { screenOf } from "./screen-state.ts";
import { chordTile } from "./te-chord.ts";
import {
  cells,
  envelopeTile,
  type Fresh,
  headRow,
  keysTile,
  lfoTile,
  marksTile,
  mixTile,
  plugBlock,
  scaleLine,
  sectionLabel,
  sendsTile,
  seqTile,
  soloCell,
  trackTile,
  turnedBlock,
} from "./te-grid.ts";
import {
  componentsTile,
  inputPanel,
  ioTile,
  lightsTile,
  micPanel,
  mixerPanel,
  performanceTile,
  projectPanel,
  samplerPanel,
  tempoPanel,
} from "./te-panels.ts";

export type Layout = "inst" | "fx" | "tape" | "master" | "io" | "lights" | "none";

export function layoutOf(o: Overview | null): Layout {
  if (!o) return "none";
  if (o.kind === "drum" || o.kind === "synth") return "inst";
  if (o.kind === "fx" || o.kind === "tape" || o.kind === "master") return o.kind;
  if (o.track === MODULE_TRACK || o.track === MOTION_TRACK) return "io";
  if (o.track === LIGHTS_TRACK) return "lights";
  return "none";
}

const LIGHTS_TRACK = 14;

/** One of TE's I/O panel's rows: its title, four cells. */
function rowTile(o: Overview, key: "sound" | "envelope" | "mix", area: string, fresh: Fresh) {
  const sec = o.sections[key];
  if (!sec) return nothing;
  return html`<section class=${`tile snd ${area}`} aria-label=${sec.title}>
    ${sectionLabel(sec.title)} ${cells(o, sec, fresh)}
  </section>`;
}

/** The bytes the tape has no page for: only a preset changes them (host.md § Pages). */
function presetTile(o: Overview) {
  const knobs = [2, 3, 4, 5, 13, 14, 15, 16].map((i) => knobView(o.view, i));
  return html`<section class="tile keys preset" aria-label="preset only">
    ${sectionLabel("preset only", html`<span class="hint">no page turns these</span>`)}
    <div class="presetvals">
      ${knobs.map(
        (k) => html`<div class="ev">
          <span class="lbl">${k.label}</span><span class="val">${k.display}</span>
        </div>`,
      )}
    </div>
  </section>`;
}

function soundTile(store: LiveStore, o: Overview, fresh: Fresh) {
  return html`<section class="tile snd" aria-label="sound">
    ${sectionLabel("sound", plugBlock(store, o))} ${cells(o, o.sections.sound, fresh)}
  </section>`;
}

function zoonTile(store: LiveStore, o: Overview | null) {
  if (!o) return html`<aside class="tile zoon"></aside>`;
  const p = o.plug;
  // the performance, module, lights and motion tracks play no engine
  const engine = o.track < 12;
  return html`<aside class=${`tile zoon ${engine ? "" : "no-eng"}`} aria-label="engine">
    ${
      engine
        ? html`<div class="eng">
            ${plugIcon(store, p)}
            <span class="ztype">${p.type ?? (p.source === "unknown" ? "a plug zoon doesn't know" : "")}</span>
          </div>`
        : nothing
    }
    ${turnedBlock(store, o)}
  </aside>`;
}

/** A panel that takes the parameters' and the sequencer's place, as TE's navigator and main panel switch them. */
function heldTile(store: LiveStore, o: Overview | null, fresh: Fresh) {
  const s = screenOf(store);
  const ui = store.model.ui;
  switch (s.kind) {
    case "tempo":
      return tempoPanel(store, performance.now() / 1000);
    case "mixer":
      return mixerPanel(store, fresh);
    case "project":
      return projectPanel(store);
    case "components":
      return o && ui?.selectedStep != null ? componentsTile(store, o, ui.selectedStep) : null;
    case "performance":
      return o ? performanceTile(store, o) : null;
    case "microphone":
      return micPanel(store);
    case "sampling":
      return samplerPanel(store);
    case "input":
      return inputPanel(store);
    default:
      return null;
  }
}

/** The tiles of a layout (without the held screen). */
function tiles(store: LiveStore, o: Overview, layout: Layout, fresh: Fresh, t: number) {
  const tempo = store.model.global?.block.tempo ?? 120;
  switch (layout) {
    case "inst":
      return html`${soundTile(store, o, fresh)} ${envelopeTile(o, fresh)} ${lfoTile(o, fresh, t, tempo)}
      ${mixTile(o, fresh)} ${trackTile(o, fresh)}`;
    case "fx": {
      const timing = trackKnob(o, (k) => k.label === "timing");
      const dry = trackKnob(o, (k) => k.index === P.portamento);
      const rest = (o.sections.track?.knobs ?? []).filter((k) => k !== timing && k !== dry);
      return html`${soundTile(store, o, fresh)}
        <section class="tile tim">${soloCell(o, timing, fresh)}</section>
        <section class="tile dry">${soloCell(o, dry, fresh)}</section>
        ${lfoTile(o, fresh, t, tempo)} ${sendsTile(o, fresh)} ${trackTile(o, fresh, rest)}`;
    }
    case "tape": {
      const keys = keysTile(o);
      return html`${soundTile(store, o, fresh)} ${marksTile(o)} ${mixTile(o, fresh)} ${trackTile(o, fresh)}
      ${keys === nothing ? presetTile(o) : keys}`;
    }
    case "master":
      return html`${soundTile(store, o, fresh)} ${chordTile(store, o)} ${trackTile(o, fresh)}`;
    case "io":
      return html`${rowTile(o, "sound", "r1", fresh)} ${rowTile(o, "envelope", "r2", fresh)}
        ${lfoTile(o, fresh, t, tempo, { preview: false })} ${rowTile(o, "mix", "r4", fresh)} ${ioTile(store, o, t, tempo)}
        ${trackTile(o, fresh)}`;
    case "lights":
      return lightsTile(store, o);
    default:
      return html`<section class="tile none"><p class="hint">this track has no sound parameters</p></section>`;
  }
}

/** The board: TE's head row, the grid of tiles (zoon's column where TE has its touch pad), the scale line. */
export function board(store: LiveStore, fresh: Fresh, t: number) {
  const o = overviewOf(store);
  const layout = layoutOf(o);
  const held = heldTile(store, o, fresh);
  if (!o) {
    return html`<div class="ov"><p class="hint waiting">waiting for the OP-Z's project…</p></div>`;
  }
  // TE's tape, master and lights panels have no sequencer, and a held tempo, project or mixer button's panel replaces it
  const seq = !held && layout !== "tape" && layout !== "master" && layout !== "lights";
  return html`<div class=${`ov k-${layout} ${held ? "k-held" : ""} ${seq ? "" : "no-seq"}`}>
    ${headRow(store, o)}
    <div class="board">${held ?? tiles(store, o, layout, fresh, t)} ${zoonTile(store, o)} ${seq ? seqTile(o) : nothing}</div>
    ${seq ? scaleLine(o) : nothing}
  </div>`;
}

const fr = (...n: number[]) => n.map((x) => `minmax(0, ${x}fr)`).join(" ");

/**
 * Placing the tiles. Landscape: TE's columns (500, 1200, 500, 600, 500, then zoon's 400) and each layout's rows, on a
 * 3,700 × 1,500 canvas (the head row and scale line included: the cells need little more than half their rows).
 * Portrait: 1,100 + 600 columns, a 1,700 × 2,800 canvas.
 */
export const boardStyles = css`
  .ov {
    --ov-cols: 3700;
    --ov-rows: 1500;
    --ux: calc(100cqw / var(--ov-cols));
    --uy: calc(100cqh / var(--ov-rows));
    --u: min(var(--ux), var(--uy));
    display: grid;
    grid-template-rows: auto minmax(0, 1fr) auto;
    gap: calc(24 * var(--u));
    width: 100%;
    height: 100%;
  }
  .board {
    display: grid;
    gap: 1px;
    padding: 1px;
    background: var(--hair);
    min-height: 0;
    grid-template-columns: ${unsafeCSS(fr(500, 1200, 500, 600, 500, 400))};
    grid-template-rows: ${unsafeCSS(fr(300, 600, 300, 300))};
    grid-template-areas:
      "snd snd mix mix trk zoon"
      "env env mix mix trk zoon"
      "lfo lfo lfo lfo trk zoon"
      "seq seq seq seq seq zoon";
  }
  .k-fx .board {
    grid-template-rows: ${unsafeCSS(fr(300, 300, 600, 300))};
    grid-template-areas:
      "snd snd tim dry trk zoon"
      "lfo lfo lfo lfo trk zoon"
      "sends sends sends sends sends zoon"
      "seq seq seq seq seq zoon";
  }
  .k-tape .board {
    grid-template-rows: ${unsafeCSS(fr(300, 600, 600))};
    grid-template-areas:
      "snd snd mix mix trk zoon"
      "marks marks mix mix trk zoon"
      "keys keys keys keys trk zoon";
  }
  .k-master .board {
    grid-template-rows: ${unsafeCSS(fr(300, 1200))};
    grid-template-areas:
      "snd snd snd snd trk zoon"
      "chord chord chord chord trk zoon";
  }
  .ov.k-held .board {
    grid-template-rows: ${unsafeCSS(fr(1500))};
    grid-template-areas: "held held held held held zoon";
  }
  .k-io .board {
    grid-template-rows: ${unsafeCSS(fr(300, 300, 300, 300, 300))};
    grid-template-areas:
      "r1 r1 io io trk zoon"
      "r2 r2 io io trk zoon"
      "lfo lfo io io trk zoon"
      "r4 r4 io io trk zoon"
      "seq seq seq seq seq zoon";
  }
  .k-lights .board {
    grid-template-rows: ${unsafeCSS(fr(1500))};
    grid-template-areas: "lights lights lights lights lights zoon";
  }
  .k-io .lfo .lfobox {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .k-none .board {
    grid-template-rows: ${unsafeCSS(fr(1200, 300))};
    grid-template-areas:
      "held held held held held zoon"
      "seq seq seq seq seq zoon";
  }
  .snd.r1 {
    grid-area: r1;
  }
  .snd.r2 {
    grid-area: r2;
  }
  .snd.r4 {
    grid-area: r4;
  }
  .io {
    grid-area: io;
  }
  .lights {
    grid-area: lights;
  }
  .snd {
    grid-area: snd;
    display: grid;
    grid-template-columns: calc(500 * var(--ux)) minmax(0, 1fr);
  }
  .env {
    grid-area: env;
  }
  .lfo {
    grid-area: lfo;
  }
  .mix {
    grid-area: mix;
  }
  .trk {
    grid-area: trk;
  }
  .zoon {
    grid-area: zoon;
  }
  .seq {
    grid-area: seq;
  }
  .tim {
    grid-area: tim;
    display: grid;
  }
  .dry {
    grid-area: dry;
    display: grid;
  }
  .sends {
    grid-area: sends;
  }
  .marks {
    grid-area: marks;
  }
  .keys {
    grid-area: keys;
  }
  .chord {
    grid-area: chord;
    display: grid;
    grid-template-columns: calc(500 * var(--ux)) minmax(0, 1fr);
  }
  .clockbox {
    display: grid;
    grid-template-rows: minmax(0, 1fr) auto;
    min-height: 0;
  }
  .clockbox > .markrow {
    border-top: 1px solid var(--hair);
    padding: calc(24 * var(--u)) 0;
  }
  .held-screen,
  .none {
    grid-area: held;
  }
  .none {
    display: grid;
    place-items: center;
  }
  .presetvals {
    display: grid;
    grid-template-columns: repeat(8, minmax(0, 1fr));
    grid-auto-rows: minmax(0, 1fr);
    min-height: 0;
  }
  .presetvals .ev .val {
    color: var(--ink-2);
  }
  .solo {
    border-right: 0;
  }
  .eng {
    display: flex;
    flex-direction: column;
    gap: calc(30 * var(--u));
  }
  .waiting {
    padding: var(--s6);
    text-align: center;
  }

  @container ov (aspect-ratio < 1.25) {
    .ov {
      --ov-cols: 1700;
      --ov-rows: 2900;
    }
    .head {
      grid-template-columns: minmax(0, 1fr) auto;
    }
    .head .where {
      display: none;
    }
    .scale {
      gap: calc(120 * var(--u));
      padding: 0 calc(60 * var(--u));
    }
    .board {
      grid-template-columns: ${unsafeCSS(fr(1100, 600))};
      grid-template-rows: ${unsafeCSS(fr(300, 600, 500, 900, 300, 400))};
      grid-template-areas:
        "snd snd"
        "env env"
        "lfo lfo"
        "mix trk"
        "seq seq"
        "zoon zoon";
    }
    .k-fx .board {
      grid-template-rows: ${unsafeCSS(fr(300, 300, 500, 600, 260, 300, 400))};
      grid-template-areas:
        "snd snd"
        "tim dry"
        "lfo lfo"
        "sends sends"
        "trk trk"
        "seq seq"
        "zoon zoon";
    }
    .k-tape .board {
      grid-template-rows: ${unsafeCSS(fr(300, 900, 450, 450, 400))};
      grid-template-areas:
        "snd snd"
        "mix trk"
        "marks marks"
        "keys keys"
        "zoon zoon";
    }
    .k-master .board {
      grid-template-rows: ${unsafeCSS(fr(300, 1500, 300, 400))};
      grid-template-areas:
        "snd snd"
        "chord chord"
        "trk trk"
        "zoon zoon";
    }
    .k-master .trk {
      grid-template-rows: none;
      grid-template-columns: repeat(var(--rows, 4), minmax(0, 1fr));
    }
    .k-master .trk .row {
      border-bottom: 0;
      border-right: 1px solid var(--hair);
    }
    .k-master .trk .row:last-child {
      border-right: 0;
    }
    .ov.k-held .board {
      grid-template-rows: ${unsafeCSS(fr(2500, 400))};
      grid-template-areas:
        "held held"
        "zoon zoon";
    }
    .k-io .board {
      grid-template-rows: ${unsafeCSS(fr(300, 300, 300, 300, 260, 400, 300, 400))};
      grid-template-areas:
        "r1 r1"
        "r2 r2"
        "lfo lfo"
        "r4 r4"
        "trk trk"
        "io io"
        "seq seq"
        "zoon zoon";
    }
    .k-io .trk {
      grid-template-rows: none;
      grid-template-columns: repeat(var(--rows, 4), minmax(0, 1fr));
    }
    .k-io .trk .row {
      border-bottom: 0;
      border-right: 1px solid var(--hair);
    }
    .k-io .trk .row:last-child {
      border-right: 0;
    }
    .k-lights .board {
      grid-template-rows: ${unsafeCSS(fr(2500, 400))};
      grid-template-areas:
        "lights lights"
        "zoon zoon";
    }
    .k-none .board {
      grid-template-rows: ${unsafeCSS(fr(2200, 300, 400))};
      grid-template-areas:
        "held held"
        "seq seq"
        "zoon zoon";
    }
    .lfo .lfobox {
      grid-template-columns: repeat(4, minmax(0, 1fr));
      grid-template-rows: ${unsafeCSS(fr(300, 200))};
    }
    .lfo .preview {
      grid-column: 1 / -1;
      border-top: 1px solid var(--hair);
      padding: calc(20 * var(--u)) calc(60 * var(--u));
    }
    .k-fx .trk {
      grid-template-rows: none;
      grid-template-columns: repeat(var(--rows, 2), minmax(0, 1fr));
    }
    .k-fx .trk .row {
      border-bottom: 0;
      border-right: 1px solid var(--hair);
    }
    .k-fx .trk .row:last-child {
      border-right: 0;
    }
    .sends,
    .keys {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto minmax(0, 1fr);
    }
    .sends .side,
    .keys .side {
      flex-direction: row;
      align-items: baseline;
      padding-block: calc(20 * var(--u));
      border-right: 0;
      border-bottom: 1px solid var(--hair);
    }
    .presetvals {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
    .presetvals .ev {
      border-bottom: 1px solid var(--hair);
    }
    .zoon {
      display: grid;
      grid-template-columns: calc(150 * var(--u)) minmax(0, 0.7fr) minmax(0, 2fr);
      align-items: center;
      gap: calc(36 * var(--u));
      padding: calc(20 * var(--u)) calc(36 * var(--u));
    }
    .zoon .eng {
      display: contents;
    }
    .zoon.no-eng {
      grid-template-columns: minmax(0, 1fr);
    }
    .zoon.no-eng .turned {
      padding: 0;
      border-left: 0;
    }
    .zoon .ztype {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 3;
      overflow: hidden;
    }
    .zoon .turned {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
      align-items: center;
      gap: calc(10 * var(--u)) calc(30 * var(--u));
      padding: 0 0 0 calc(36 * var(--u));
      border-top: 0;
      border-left: 1px solid var(--hair);
      align-self: stretch;
      align-content: center;
    }
    .zoon .turned > .lbl,
    .zoon .turned > .byte,
    .zoon .turned > .hint {
      grid-column: 1;
    }
    .zoon .turned > .big {
      grid-column: 2;
      grid-row: 1 / span 2;
      font-size: calc(90 * var(--u));
    }
    .zoon .turned > .os {
      display: none;
    }
    .zoon .turned > .zstrip,
    .zoon .turned > .text {
      grid-column: 1 / -1;
    }
    .zoon .turned > .text {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 1;
      overflow: hidden;
    }
  }
`;
