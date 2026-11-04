import type { Preset } from "@op-zoo/opz";
import { css, html, LitElement } from "lit";
import { StoreController } from "../../../../app/src/state/store.ts";
import { base } from "../../../../app/src/styles/shared.ts";
import { bench } from "../bench.ts";
import { TRACK_NAMES } from "../model/params.ts";
import { parseBytes, presetJson, presetSlot, presetsFor } from "../model/presets.ts";
import { store } from "../state.ts";

/** The engine's presets for this track, the current knobs as a presets.json entry, and pasting 18 bytes in. */
export class WbPresets extends LitElement {
  #state = new StoreController(this, store);
  #paste = "";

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
      pre,
      textarea {
        margin: 0;
        padding: var(--s2);
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink);
        font-family: var(--font-data);
        font-size: 0.8125rem;
        max-width: 100%;
        overflow-x: auto;
      }
      textarea {
        width: 100%;
        min-height: 64px;
        resize: vertical;
      }
    `,
  ];

  async #copy(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      store.set({ notice: "preset copied (presets.json format)" });
    } catch {
      store.set({ notice: "could not copy the preset" });
    }
  }

  #load(): void {
    const bytes = parseBytes(this.#paste);
    if (!bytes) {
      store.set({ notice: "paste a preset, a presets.json array or 18 numbers 0–255" });
      return;
    }
    bench.setBytes(bytes);
    store.set({ notice: "18 bytes loaded on the engine's track" });
  }

  render() {
    const s = this.#state.value;
    const engine = bench.engine;
    if (!engine) return html``;
    const list = presetsFor(engine.presets, engine.kind, s.track);
    const current: Preset = {
      slot: engine.kind === "synth" ? presetSlot(s.track) : 0,
      index: 0,
      name: `${TRACK_NAMES[s.track]} sound`,
      default_octave: s.octave,
      values: bench.bytesOf(s.track),
    };
    const json = presetJson(current);
    return html`
      <div class="row" role="group" aria-label="presets">
        ${
          list.length
            ? list.map(
                (
                  p,
                ) => html`<button class="btn small" @click=${() => bench.setBytes(p.values)} title=${p.values.join(" ")}>
                ${p.index}: ${p.name}
              </button>`,
              )
            : html`<span class="note">no preset for ${TRACK_NAMES[s.track]} in presets.json</span>`
        }
      </div>
      <pre aria-label="current knobs as a preset">${json}</pre>
      <div class="row">
        <button class="btn small" @click=${() => this.#copy(json)}>copy as preset</button>
      </div>
      <textarea
        aria-label="paste a preset"
        placeholder="paste a preset, a presets.json array or 18 bytes"
        @input=${(e: Event) => (this.#paste = (e.target as HTMLTextAreaElement).value)}
      ></textarea>
      <div class="row"><button class="btn small" @click=${() => this.#load()}>load pasted bytes</button></div>
    `;
  }
}

customElements.define("wb-presets", WbPresets);

declare global {
  interface HTMLElementTagNameMap {
    "wb-presets": WbPresets;
  }
}
