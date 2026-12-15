/**
 * TE's overview board, placed as TE's app places it (the Unity scene of the OP-Z app 1.3.1, in canvas units): the
 * label column, four 300-unit cells a row, the mix block, the track column and, where TE has its touch pad, zoon's
 * column. Laid out per kind: an instrument's sound, envelope and LFO rows; FX1/FX2's sound with timing and dry
 * level, LFO and sends; the tape's sound, marks and keys; master's sound, envelope, marks and mixer. A held tempo,
 * mixer or project button takes the parameters' place, the sequencer stays. Under 760 px wide the tiles stack.
 */

import { knobView } from "@zoon/core/play/naming.ts";
import { P } from "@zoon/core/play/params.ts";
import { css, html, nothing } from "lit";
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

/**
 * The board: TE's head row, the grid of tiles, the scale line. `zoon`: TE's touch-pad column shows the engine and
 * the knob being turned.
 */
export function board(store: LiveStore, fresh: Fresh, t: number, opts: { zoon?: boolean } = {}) {
  const o = overviewOf(store);
  const layout = layoutOf(o);
  const held = heldTile(store, fresh);
  const zoon = opts.zoon !== false;
  if (!o) {
    return html`<div class="ov"><p class="hint waiting">waiting for the OP-Z's project…</p></div>`;
  }
  return html`<div class=${`ov k-${layout} ${held ? "k-held" : ""} ${zoon ? "with-zoon" : ""}`}>
    ${headRow(store, o)}
    <div class="board">
      ${held ?? tiles(store, o, layout, fresh, t)} ${zoon ? zoonTile(store, o) : nothing}
      ${seqTile(o)}
    </div>
    ${scaleLine(o)}
  </div>`;
}

/** Placing the tiles: TE's columns (500, 1200, 500, 600, 500, then zoon's 400) and each layout's rows. */
export const boardStyles = css`
  .ov {
    --ov-cols: 3700;
    --ov-rows: 1870;
    --u: min(calc(100cqw / var(--ov-cols)), calc((100dvh - 7rem) / var(--ov-rows)));
    display: grid;
    gap: calc(30 * var(--u));
    width: calc(var(--ov-cols) * var(--u) + 8px);
    margin: 0 auto;
  }
  .ov:not(.with-zoon) {
    --ov-cols: 3300;
  }
  .board {
    display: grid;
    gap: 1px;
    padding: 1px;
    background: var(--hair);
    grid-template-columns:
      calc(500 * var(--u)) calc(1200 * var(--u)) calc(500 * var(--u)) calc(600 * var(--u))
      calc(500 * var(--u)) calc(400 * var(--u));
    grid-template-rows: calc(300 * var(--u)) calc(600 * var(--u)) calc(300 * var(--u)) calc(300 * var(--u));
    grid-template-areas:
      "snd snd mix mix trk zoon"
      "env env mix mix trk zoon"
      "lfo lfo lfo lfo trk zoon"
      "seq seq seq seq seq zoon";
  }
  .ov:not(.with-zoon) .board {
    grid-template-columns:
      calc(500 * var(--u)) calc(1200 * var(--u)) calc(500 * var(--u)) calc(600 * var(--u))
      calc(500 * var(--u));
  }
  .k-fx .board {
    grid-template-rows: calc(300 * var(--u)) calc(300 * var(--u)) calc(600 * var(--u)) calc(300 * var(--u));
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
    grid-template-rows: calc(1200 * var(--u)) calc(300 * var(--u));
    grid-template-areas:
      "held held held held held zoon"
      "seq seq seq seq seq zoon";
  }
  .ov:not(.with-zoon) .board {
    grid-template-areas:
      "snd snd mix mix trk"
      "env env mix mix trk"
      "lfo lfo lfo lfo trk"
      "seq seq seq seq seq";
  }
  .ov.k-fx:not(.with-zoon) .board {
    grid-template-areas:
      "snd snd tim dry trk"
      "lfo lfo lfo lfo trk"
      "sends sends sends sends sends"
      "seq seq seq seq seq";
  }
  .ov.k-tape:not(.with-zoon) .board {
    grid-template-areas:
      "snd snd mix mix trk"
      "marks marks mix mix trk"
      "keys keys keys keys trk"
      "seq seq seq seq seq";
  }
  .ov.k-master:not(.with-zoon) .board {
    grid-template-areas:
      "snd snd mixer mixer trk"
      "env env mixer mixer trk"
      "marks marks marks marks trk"
      "seq seq seq seq seq";
  }
  .ov.k-held:not(.with-zoon) .board,
  .ov.k-none:not(.with-zoon) .board {
    grid-template-areas:
      "held held held held held"
      "seq seq seq seq seq";
  }
  .snd {
    grid-area: snd;
    display: grid;
    grid-template-columns: calc(500 * var(--u)) minmax(0, 1fr);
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

  @container ov (max-width: 759px) {
    .ov,
    .ov:not(.with-zoon) {
      --ov-cols: 1700;
      --u: calc((100cqw - 8px) / 1700);
    }
    .head {
      grid-template-columns: 1fr auto;
    }
    .head .where {
      display: none;
    }
    .board,
    .ov .board,
    .ov:not(.with-zoon) .board {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: none;
      grid-template-areas: none;
      grid-auto-rows: auto;
    }
    .board > * {
      grid-area: auto;
    }
    .snd,
    .tim,
    .dry,
    .keys {
      height: calc(300 * var(--u));
    }
    .tim,
    .dry {
      height: calc(320 * var(--u));
    }
    .env {
      height: calc(600 * var(--u));
    }
    .lfo .lfobox {
      grid-template-columns: repeat(4, minmax(0, 1fr));
      grid-template-rows: calc(300 * var(--u)) calc(260 * var(--u));
    }
    .lfo .preview {
      grid-column: 1 / -1;
      border-top: 1px solid var(--hair);
    }
    .mix,
    .mixer {
      height: calc(900 * var(--u));
    }
    .mix {
      grid-template-columns: calc(500 * var(--u)) repeat(2, minmax(0, 1fr));
    }
    .trk {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      grid-template-rows: none;
      grid-auto-rows: calc(250 * var(--u));
    }
    .trk .row:nth-child(odd) {
      border-right: 1px solid var(--hair);
    }
    .trk .row:nth-last-child(2):nth-child(odd) {
      border-bottom: 0;
    }
    .sends {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto calc(600 * var(--u));
    }
    .sends .side {
      border-right: 0;
      flex-direction: row;
      align-items: baseline;
      border-bottom: 1px solid var(--hair);
    }
    .marks {
      height: calc(600 * var(--u));
    }
    .keys {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto calc(420 * var(--u));
      height: auto;
    }
    .presetvals {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
    .presetvals .ev {
      padding: calc(30 * var(--u)) calc(22 * var(--u));
      border-bottom: 1px solid var(--hair);
    }
    .keys .side {
      border-right: 0;
      border-bottom: 1px solid var(--hair);
      flex-direction: row;
      align-items: baseline;
    }
    .zoon {
      flex-direction: row;
      flex-wrap: wrap;
      align-items: start;
    }
    .zoon .turned {
      flex: 1 1 calc(900 * var(--u));
      border-top: 0;
      padding-top: 0;
    }
    .seq {
      height: calc(300 * var(--u));
    }
    .held-screen {
      min-height: calc(1100 * var(--u));
    }
    .scale {
      padding: 0 calc(40 * var(--u));
      gap: calc(80 * var(--u));
    }
  }
`;
