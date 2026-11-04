import { css, html, LitElement } from "lit";
import { StoreController } from "../../../../app/src/state/store.ts";
import { base } from "../../../../app/src/styles/shared.ts";
import { bench } from "../bench.ts";
import { TRACK_NAMES } from "../model/params.ts";
import { store } from "../state.ts";

/** MIDI input: the OP-Z (or any controller) over USB plays the engine and turns the on-screen dials. */
export class WbMidi extends LitElement {
  #state = new StoreController(this, store);

  static styles = [
    base,
    css`
      :host {
        display: grid;
        gap: var(--s2);
      }
      .row {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s2);
        align-items: center;
      }
      select {
        font: inherit;
        min-height: 36px;
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink);
        padding: 0 var(--s2);
      }
    `,
  ];

  render() {
    const m = this.#state.value.midi;
    const track = this.#state.value.track;
    if (m.status === "off") {
      return html`<div class="row">
        <button class="btn small" @click=${() => bench.enableMidi()}>use midi</button>
        <span class="note">notes, encoders (CC 1–16) and bend from an OP-Z on USB; nothing is sent to it</span>
      </div>`;
    }
    if (m.status !== "on") {
      return html`<p class="note warn">
        ${m.status === "unsupported" ? "This browser has no Web MIDI (use Chrome or Edge)." : "MIDI access was refused."}
      </p>`;
    }
    return html`
      <div class="row">
        <label class="label" for="input">input</label>
        <select id="input" @change=${(e: Event) => bench.selectMidi((e.target as HTMLSelectElement).value || null)}>
          <option value="" ?selected=${!m.selected}>none</option>
          ${m.inputs.map((n) => html`<option ?selected=${n === m.selected}>${n}</option>`)}
        </select>
        <label class="row"
          ><input type="checkbox" .checked=${m.omni} @change=${(e: Event) => bench.setOmni((e.target as HTMLInputElement).checked)} />
          notes from every channel</label
        >
      </div>
      <p class="note">
        Plays on channel ${track + 1} (${TRACK_NAMES[track]}); encoders move the dials of that track and of fx 1 / fx 2
        (channels 9 and 10). ${m.last ? html`Last: <span class="data">${m.last}</span>` : ""}
      </p>
    `;
  }
}

customElements.define("wb-midi", WbMidi);

declare global {
  interface HTMLElementTagNameMap {
    "wb-midi": WbMidi;
  }
}
