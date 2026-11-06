import { css, html, LitElement } from "lit";
import { StoreController } from "../../../../app/src/state/store.ts";
import { base } from "../../../../app/src/styles/shared.ts";
import { bench } from "../bench.ts";
import { TRACK_NAMES } from "../model/params.ts";
import {
  nextPresetIndex,
  PRESET_NAME_MAX,
  presetName,
  presetSlotFor,
  presetsFileJson,
  presetsFor,
} from "../model/presets.ts";
import { store } from "../state.ts";

/**
 * The engine's presets for the track's slot as one-line chips, the current one (last loaded or written, until a knob
 * changes the sound) filled: a click loads one. In write mode a click writes the current sound (18 bytes and the
 * octave) over it, keeping its name, and "+" opens a name field on the same line (up to 11 characters, Enter saves it
 * at the slot's next free index); both go straight into the engine's presets.json. "export all" downloads the file.
 */
export class WbPresets extends LitElement {
  static properties = { naming: { state: true } };
  declare naming: boolean;

  #state = new StoreController(this, store);

  static styles = [
    base,
    css`
      :host {
        display: grid;
        gap: var(--s3);
      }
      .bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s2);
        min-height: 36px;
      }
      .bar .grow {
        flex: 1;
      }
      /* the tweak line's size (reset, save as defaults) */
      .mini {
        box-sizing: border-box;
        font: inherit;
        font-size: var(--text-xs);
        height: 28px;
        min-height: 28px;
        padding: 0 var(--s2);
        border-radius: var(--radius-key);
      }
      .btn[aria-pressed="true"] {
        background: var(--yellow-fill);
        border-color: var(--yellow-fill);
        color: #111214;
      }
      /* one-line chips, as wide as their name; the current preset filled */
      .keys {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s2);
        min-height: 32px;
      }
      .chip {
        box-sizing: border-box;
        display: inline-flex;
        align-items: center;
        gap: var(--s2);
        height: 32px;
        padding: 0 var(--s3);
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        background: transparent;
        color: var(--ink);
        font: inherit;
        font-weight: 500;
        font-size: var(--text-sm);
        white-space: nowrap;
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
        transition: background var(--t-fast) var(--ease-out);
      }
      .chip:hover {
        background: var(--surface-2);
      }
      /* an effect's preset 0: the only one the OP-Z applies (when the plug is picked) */
      .chip .used {
        font-family: var(--font);
        font-stretch: 75%;
        font-weight: 600;
        font-size: var(--text-xs);
        letter-spacing: 0.04em;
        opacity: 0.6;
      }
      .chip .idx {
        font-family: var(--font-data);
        font-size: var(--text-xs);
        color: var(--ink-3);
      }
      .chip.on {
        background: var(--ink);
        border-color: var(--ink);
        color: var(--bg);
      }
      .chip.on .idx {
        color: var(--bg);
        opacity: 0.6;
      }
      .writing .chip {
        border-color: var(--yellow-fill);
      }
      .writing .chip.on {
        background: var(--yellow-fill);
        border-color: var(--yellow-fill);
        color: #111214;
      }
      .writing .chip.on .idx {
        color: #111214;
      }
      .chip.add {
        border-style: dashed;
        border-color: var(--yellow-fill);
        color: var(--ink-2);
        padding: 0 11px;
      }
      .chip.add:disabled {
        opacity: 0.4;
        cursor: not-allowed;
      }
      .naming {
        display: contents;
      }
      input {
        box-sizing: border-box;
        height: 32px;
        width: 150px;
        padding: 0 10px;
        border: 1px solid var(--yellow-fill);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink);
        font: inherit;
        font-weight: 500;
        font-size: var(--text-sm);
      }
      input:focus-visible {
        outline: none;
        box-shadow: 0 0 0 1px var(--yellow-fill);
      }
    `,
  ];

  constructor() {
    super();
    this.naming = false;
  }

  #export(): void {
    const e = bench.engine;
    if (!e) return;
    const blob = new Blob([presetsFileJson(e.presets)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "presets.json";
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async #save(e: Event): Promise<void> {
    e.preventDefault();
    const input = this.renderRoot.querySelector<HTMLInputElement>("input[name=name]");
    const name = presetName(input?.value ?? "");
    if (!name) {
      input?.focus();
      return;
    }
    if (await bench.newPreset(name)) this.naming = false;
  }

  willUpdate(): void {
    if (!store.value.presetWrite && this.naming) this.naming = false;
  }

  updated(): void {
    if (this.naming) this.renderRoot.querySelector<HTMLInputElement>("input[name=name]")?.focus();
  }

  render() {
    const s = this.#state.value;
    const engine = bench.engine;
    if (!engine) return html``;
    const slot = presetSlotFor(engine.kind, s.track);
    const list = presetsFor(engine.presets, engine.kind, s.track);
    const write = s.presetWrite;
    const full = nextPresetIndex(engine.presets, slot) === null;
    return html`
      <div class="bar">
        <span class="label">${TRACK_NAMES[s.track]} · slot ${slot} · ${list.length} of 14</span>
        <span class="grow"></span>
        <button
          class="btn mini"
          aria-pressed=${write ? "true" : "false"}
          title="a preset key takes the current sound; + adds a new preset (writes presets.json)"
          @click=${() => bench.setPresetWrite(!s.presetWrite)}
        >
          write mode
        </button>
        <button class="btn mini" @click=${() => this.#export()} ?disabled=${!engine.presets.length}>
          export all
        </button>
      </div>
      <div class="keys ${write ? "writing" : ""}" role="group" aria-label="presets">
        ${
          list.length || write
            ? list.map(
                (p) => html`<button
                  class="chip ${p.index === s.presetCurrent ? "on" : ""}"
                  aria-label=${`${write ? "write over" : "load"} preset ${p.index} ${p.name}`}
                  aria-pressed=${p.index === s.presetCurrent ? "true" : "false"}
                  title=${`${p.values.join(" ")} · octave ${p.default_octave ?? 0}`}
                  @click=${() => bench.presetKey(p.index)}
                >
                  <span class="idx">${p.index}</span>${p.name}${
                    engine.kind === "fx" && slot === 0 && p.index === 0
                      ? html`<span class="used">used by the OP-Z</span>`
                      : ""
                  }
                </button>`,
              )
            : html`<span class="note">No preset for ${TRACK_NAMES[s.track]} in presets.json.</span>`
        }
        ${
          write
            ? html`<button
                class="chip add"
                aria-label="new preset"
                ?disabled=${full}
                title=${full ? "this slot holds 14 presets: the device keeps no more" : "save the current sound as a new preset"}
                @click=${() => (this.naming = !this.naming)}
              >
                +
              </button>`
            : ""
        }
        ${
          write && this.naming
            ? html`<form class="naming" @submit=${(e: Event) => void this.#save(e)}>
                <input
                  name="name"
                  aria-label="new preset name"
                  placeholder="name, Enter"
                  maxlength=${PRESET_NAME_MAX}
                  @keydown=${(e: KeyboardEvent) => {
                    if (e.key === "Escape") this.naming = false;
                  }}
                />
              </form>`
            : ""
        }
      </div>
    `;
  }
}

customElements.define("wb-presets", WbPresets);

declare global {
  interface HTMLElementTagNameMap {
    "wb-presets": WbPresets;
  }
}
