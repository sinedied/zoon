/**
 * Master's chord progression, as TE's app draws it (UIChordProgressionPanel): the key face (the circle of fifths), the
 * mode face, their hands, the base and target key and mode boxes. The values come from zoon's port of the OP-Z's
 * chord logic (`live/chord.ts`), computed from master's notes, as TE's app computes them in its copy of the OS.
 */

import { html } from "lit";
import type { LiveStore } from "../../state/live.ts";
import type { Overview } from "./overview.ts";
import { markRow, sectionLabel } from "./te-grid.ts";

/** The chord clock with the tracks master's notes transpose under it. */
export function chordTile(_store: LiveStore, o: Overview) {
  return html`<section class="tile chord" aria-label="chord progression">
    ${sectionLabel("chords", html`<span class="hint">the tracks master's notes move</span>`)}
    <div class="clockbox"><div class="clock"></div>${markRow(o, 8)}</div>
  </section>`;
}
