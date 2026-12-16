/**
 * Concept 1, faithful.
 * THESIS: TE's own overview, to the unit: every parameter of the active track at once, the page the dials are on
 * framed and lit in the encoders' colours, the rest grey, as the OP-Z app draws it (its Unity scene, measured).
 * zoon fills what TE can't: an engine's own names and zones, FX, tape and master engines named, the column where TE
 * has its touch pad showing the engine and the knob being turned.
 * OWN-WORLD: TE's grid language (hairline cells, uppercase legends, the "+" dial glyph) on zoon's black panel.
 * FIRST VIEWPORT: the track's name over the grid, sound, envelope, LFO, mix and track settings, the sequencer, the
 * whole view filled with no scrolling (a portrait arrangement when the view is taller than wide).
 * FORM: owner-pinned, the faithful variation of the full-track overview.
 */

import { css, html } from "lit";
import { LiveView, viewBase } from "../parts/base.ts";
import { board, boardStyles } from "../parts/te-board.ts";
import { chordStyles } from "../parts/te-chord.ts";
import { gridStyles } from "../parts/te-grid.ts";
import { panelStyles } from "../parts/te-panels.ts";

export class OzFaithful extends LiveView {
  static styles = [
    ...viewBase,
    gridStyles,
    boardStyles,
    panelStyles,
    chordStyles,
    css`
      :host {
        display: block;
        box-sizing: border-box;
        container: ov / size;
        overflow: hidden;
        padding: var(--s2) max(var(--s3), env(safe-area-inset-right)) max(var(--s2), env(safe-area-inset-bottom))
          max(var(--s3), env(safe-area-inset-left));
      }
    `,
  ];

  render() {
    return html`${board(this.store, (t, i) => t !== null && this.fresh(t, i), performance.now() / 1000)}`;
  }
}

customElements.define("oz-faithful", OzFaithful);
