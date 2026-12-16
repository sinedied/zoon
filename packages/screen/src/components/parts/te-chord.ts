/**
 * Master's chord progression, as TE's app draws it (UIChordProgressionPanel): the key face (the circle of fifths), the
 * mode face and its hand, the base and target key and mode boxes. The values come from zoon's port of the OP-Z's chord
 * logic (`@zoon/core` `live/chord.ts`), computed from master's notes, as TE's app computes them in its copy of the OS.
 */

import { type ChordFields, chordKeyName, chordModeName, chordNoteName, fifths } from "@zoon/core";
import { css, html, svg } from "lit";
import type { LiveStore } from "../../state/live.ts";
import type { Overview } from "./overview.ts";
import { markRow, sectionLabel } from "./te-grid.ts";

const KEYS = ["c", "d♭", "d", "e♭", "e", "f", "g♭", "g", "a♭", "a", "b♭", "b"];
/** The mode face's numerals, clockwise from the top in fifths: i on the key, v a fifth up, iv a fifth down. */
const NUMERALS: readonly [string, number][] = [
  ["i", 0],
  ["v", 1],
  ["ii", 2],
  ["vi", 3],
  ["iii", 4],
  ["vii", 5],
  ["iv", -1],
];

/** The last angles drawn, so a turn takes the short way round (TE tweens them over half a second). */
const last = { face: 0, hand: 0 };

function near(prev: number, target: number): number {
  return target + 360 * Math.round((prev - target) / 360);
}

function keyBox(name: string, label: string, cls: string) {
  return html`<div class=${`cbox ${cls}`}><span class="cval">${name}</span><span class="clbl">${label}</span></div>`;
}

function column(
  title: string,
  base: [string, string],
  target: [string, string] | null,
  kind: "key" | "mode",
  undef: boolean,
) {
  const changed = target !== null;
  return html`<div class=${`ccol ${kind}`}>
    <span class="ctitle">${title}</span>
    ${keyBox(undef ? "-" : base[0], undef ? "undef" : base[1], undef || changed ? "grey" : kind)}
    ${
      changed && !undef
        ? html`<span class="carrow" aria-hidden="true">↓</span>${keyBox(target[0], target[1], kind)}`
        : html`<span class="carrow off" aria-hidden="true"></span><span class="cbox off"></span>`
    }
  </div>`;
}

function clock(f: ChordFields, undef: boolean) {
  last.face = near(last.face, undef ? 0 : -30 * fifths(0, f.targetKey));
  last.hand = near(last.hand, undef ? 0 : 30 * fifths(f.targetKey, f.targetNote));
  return svg`<svg class=${`clock ${undef ? "undef" : ""}`} viewBox="-640 -640 1280 1280" role="img"
    aria-label=${undef ? "no key" : `${chordKeyName(f.targetKey, f.targetAlt)} ${f.targetAlt ? "minor" : "major"}, on ${chordNoteName(f.targetKey, f.targetAlt, f.targetNote)}`}>
    <g class="face" style=${`transform: rotate(${last.face}deg)`}>
      <circle class="keyface" r="550" />
      ${KEYS.map((name, k) => {
        const a = 30 * fifths(0, k);
        return svg`<text class=${`kl ${!undef && k === f.targetKey ? "on" : ""}`} transform=${`rotate(${a}) translate(0 -473)`} dy="0.35em">${name}</text>`;
      })}
    </g>
    <circle class="ring" r="352.5" />
    <circle class="modeface" r="350" />
    ${NUMERALS.map(([n, steps]) => svg`<text class="nl" transform=${`rotate(${30 * steps}) translate(0 -274)`} dy="0.35em">${n}</text>`)}
    <rect class="marker" x="-25" y="-625" width="50" height="50" />
    <g class="hand" style=${`transform: rotate(${last.hand}deg)`}><rect x="-10" y="-199" width="20" height="300" /></g>
  </svg>`;
}

/** The chord clock with the tracks master's notes move under it. */
export function chordTile(store: LiveStore, o: Overview) {
  const f = store.chord();
  if (!f) {
    return html`<section class="tile chord" aria-label="chord progression">
      ${sectionLabel("chords")}
      <div class="clockbox"><p class="hint">waiting for the pattern…</p>${markRow(o, 8)}</div>
    </section>`;
  }
  const undef = f.targetKey < 0;
  const keyChanged = f.targetKey !== f.baseKey || f.targetAlt !== f.baseAlt;
  const modeChanged = f.targetNote !== f.baseNote || f.targetKey !== f.baseKey;
  const scale = (alt: number) => (alt > 0 ? "minor" : "major");
  return html`<section class="tile chord" aria-label="chord progression">
    ${sectionLabel("chords", html`<span class="hint">the key of the tracks marked on master</span>`)}
    <div class="clockbox">
      <div class="clockrow">
        ${column(
          "key",
          [chordKeyName(f.baseKey, f.baseAlt), scale(f.baseAlt)],
          keyChanged ? [chordKeyName(f.targetKey, f.targetAlt), scale(f.targetAlt)] : null,
          "key",
          undef,
        )}
        ${clock(f, undef)}
        ${column(
          "mode",
          [chordNoteName(f.baseKey, f.baseAlt, f.baseNote), chordModeName(f.baseKey, f.baseAlt, f.baseNote)],
          modeChanged
            ? [
                chordNoteName(f.targetKey, f.targetAlt, f.targetNote),
                chordModeName(f.targetKey, f.targetAlt, f.targetNote),
              ]
            : null,
          "mode",
          undef,
        )}
      </div>
      ${markRow(o, 8)}
    </div>
  </section>`;
}

export const chordStyles = css`
  .clockrow {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
    align-items: center;
    justify-items: center;
    gap: calc(40 * var(--u));
    padding: calc(30 * var(--u)) calc(40 * var(--u));
    min-height: 0;
  }
  .clock {
    height: 100%;
    max-height: calc(1000 * var(--u));
    aspect-ratio: 1;
    min-height: 0;
  }
  .clock .face,
  .clock .hand {
    transform-box: view-box;
    transform-origin: 0 0;
    transition: transform 0.5s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .clock.undef .face,
  .clock.undef .hand,
  .clock.undef .marker {
    opacity: 0;
  }
  .keyface,
  .modeface {
    fill: var(--surface);
  }
  .ring {
    fill: var(--ink-2);
  }
  .kl,
  .nl {
    fill: var(--ink-3);
    font-size: 78px;
    font-weight: 600;
    font-stretch: 87.5%;
    text-anchor: middle;
  }
  .kl.on {
    fill: var(--ink);
  }
  .nl {
    font-size: 64px;
    font-stretch: 75%;
  }
  .marker {
    fill: var(--blue-fill);
  }
  .hand rect {
    fill: var(--red-fill);
  }
  .ccol {
    display: grid;
    justify-items: center;
    gap: calc(24 * var(--u));
  }
  .ctitle {
    font-size: calc(48 * var(--u));
    font-weight: 700;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .cbox {
    display: grid;
    grid-template-rows: calc(260 * var(--u)) auto;
    width: calc(260 * var(--u));
  }
  .cbox.off {
    visibility: hidden;
    height: calc(330 * var(--u));
  }
  .cval {
    display: grid;
    place-items: center;
    font-size: calc(120 * var(--u));
    font-weight: 600;
    font-stretch: 87.5%;
    color: var(--ink);
  }
  .clbl {
    padding: calc(10 * var(--u)) 0;
    text-align: center;
    font-size: calc(40 * var(--u));
    font-weight: 700;
    font-stretch: 75%;
    text-transform: uppercase;
    white-space: nowrap;
    color: var(--ink);
  }
  .cbox.key .cval,
  .cbox.key .clbl {
    background: var(--blue-fill);
  }
  .cbox.key .clbl {
    background: color-mix(in srgb, var(--blue-fill) 70%, black);
  }
  .cbox.mode .cval {
    background: var(--red-fill);
  }
  .cbox.mode .clbl {
    background: color-mix(in srgb, var(--red-fill) 70%, black);
  }
  .cbox.grey .cval {
    background: var(--surface-2);
    color: var(--ink-2);
  }
  .cbox.grey .clbl {
    background: var(--surface);
    color: var(--ink-3);
  }
  .carrow {
    font-size: calc(80 * var(--u));
    line-height: 1;
    color: var(--ink-2);
  }
  .carrow.off {
    visibility: hidden;
  }
  @container ov (aspect-ratio < 1.25) {
    .chord {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto minmax(0, 1fr);
    }
    .chord > .side {
      border-right: 0;
    }
    .clockrow {
      gap: calc(20 * var(--u));
      padding: calc(20 * var(--u));
    }
    .cbox {
      grid-template-rows: calc(200 * var(--u)) auto;
      width: calc(200 * var(--u));
    }
    .cbox.off {
      height: calc(260 * var(--u));
    }
  }
`;
