/**
 * TE's overview board, placed as TE's app places it (the Unity scene of the OP-Z app 1.3.1, in canvas units): the
 * label column, four 300-unit cells a row, the mix block, the track column and, where TE has its touch pad, zoon's
 * column. Laid out per kind: an instrument's sound, envelope and LFO rows, FX1/FX2's sound with timing and dry
 * level, LFO and sends, the tape's sound, marks and keys, master's sound, envelope, marks and mixer. A held tempo,
 * mixer or project button takes the parameters' place, the sequencer stays. It fills its view exactly, no scrolling:
 * the tracks follow the view's width and height in TE's proportions, the cells' content scales with the tighter of
 * the two (`--u`). A view taller than 1.25 times its width gets the portrait arrangement, on a 1,700-unit canvas.
 */

import { knobView } from "@zoon/core/play/naming.ts";
import { P } from "@zoon/core/play/params.ts";
import { css, html, nothing, unsafeCSS } from "lit";
import type { LiveStore } from "../../state/live.ts";
import { plugIcon } from "./knobs.ts";
import { type Overview, overviewOf, trackKnob } from "./overview.ts";
import { screenOf } from "./screen-state.ts";
import {
  cells,
  envelopeTile,
  type Fresh,
  headRow,
  keysTile,
  lfoTile,
  marksTile,
  mixerScreenTile,
  mixerTile,
  mixTile,
  plugBlock,
  projectTile,
  scaleLine,
  sectionLabel,
  sendsTile,
  seqTile,
  soloCell,
  tempoTile,
  trackTile,
  turnedBlock,
} from "./te-grid.ts";

export type Layout = "inst" | "fx" | "tape" | "master" | "none";

export function layoutOf(o: Overview | null): Layout {
  if (!o) return "none";
  if (o.kind === "drum" || o.kind === "synth") return "inst";
  if (o.kind === "fx" || o.kind === "tape" || o.kind === "master") return o.kind;
  return "none";
}

/** The bytes the tape has no page for: only a preset changes them (host.md § Pages). */
function presetTile(o: Overview) {
  const knobs = [2, 3, 4, 5, 13, 14, 15, 16].map((i) => knobView(o.view, i));
  return html`<section class="tile keys preset" aria-label="preset only">
    ${sectionLabel("preset only", html`<span class="hint">no page turns these</span>`)}
    <div class="presetvals">
      ${knobs.map(
        (k) => html`<div class="ev" title=${`byte ${k.index} = ${k.value}`}>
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
  return html`<aside class="tile zoon" aria-label="engine">
    <div class="eng">
      ${plugIcon(store, p)}
      <span class="ztype">${p.type ?? (p.source === "unknown" ? "a plug zoon doesn't know" : "")}</span>
    </div>
    ${turnedBlock(store, o)}
  </aside>`;
}

function heldTile(store: LiveStore, fresh: Fresh) {
  const s = screenOf(store);
  if (s.kind === "tempo") return tempoTile(store);
  if (s.kind === "mixer") return mixerScreenTile(store, fresh);
  if (s.kind === "project") return projectTile(store);
  return null;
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
      return html`${soundTile(store, o, fresh)} ${envelopeTile(o, fresh)} ${mixerTile(o, fresh)} ${marksTile(o)}
      ${trackTile(o, fresh)}`;
    default:
      return html`<section class="tile none"><p class="hint">this track has no sound parameters</p></section>`;
  }
}

/** The board: TE's head row, the grid of tiles (zoon's column where TE has its touch pad), the scale line. */
export function board(store: LiveStore, fresh: Fresh, t: number) {
  const o = overviewOf(store);
  const layout = layoutOf(o);
  const held = heldTile(store, fresh);
  if (!o) {
    return html`<div class="ov"><p class="hint waiting">waiting for the OP-Z's project…</p></div>`;
  }
  return html`<div class=${`ov k-${layout} ${held ? "k-held" : ""}`}>
    ${headRow(store, o)}
    <div class="board">${held ?? tiles(store, o, layout, fresh, t)} ${zoonTile(store, o)} ${seqTile(o)}</div>
    ${scaleLine(o)}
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
    grid-template-areas:
      "snd snd mix mix trk zoon"
      "marks marks mix mix trk zoon"
      "keys keys keys keys trk zoon"
      "seq seq seq seq seq zoon";
  }
  .k-master .board {
    grid-template-areas:
      "snd snd mixer mixer trk zoon"
      "env env mixer mixer trk zoon"
      "marks marks marks marks trk zoon"
      "seq seq seq seq seq zoon";
  }
  .k-none .board,
  .k-held .board {
    grid-template-rows: ${unsafeCSS(fr(1200, 300))};
    grid-template-areas:
      "held held held held held zoon"
      "seq seq seq seq seq zoon";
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
  .mixer {
    grid-area: mixer;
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
      grid-template-rows: ${unsafeCSS(fr(300, 900, 450, 450, 300, 400))};
      grid-template-areas:
        "snd snd"
        "mix trk"
        "marks marks"
        "keys keys"
        "seq seq"
        "zoon zoon";
    }
    .k-master .board {
      grid-template-rows: ${unsafeCSS(fr(300, 600, 900, 300, 300, 400))};
      grid-template-areas:
        "snd snd"
        "env env"
        "mixer trk"
        "marks marks"
        "seq seq"
        "zoon zoon";
    }
    .k-none .board,
    .k-held .board {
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
    .hs-meters {
      flex-direction: column;
      height: 100%;
      gap: 0;
    }
    .hs-meters .meters.groups {
      border-left: 0;
      border-top: 1px solid var(--hair);
      padding: 0 calc(240 * var(--u));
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
