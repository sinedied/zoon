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
 * The engine's presets for the track's slot as keys: a click loads one. In write mode a click writes the current
 * sound (18 bytes and the octave) over it, keeping its name, and "+" saves it as a new preset (a name of up to 11
 * characters, the slot's next free index); both go straight into the engine's presets.json. "export all" downloads
 * the whole file.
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
      .btn[aria-pressed="true"] {
        background: var(--yellow-fill);
        border-color: var(--yellow-fill);
        color: #111214;
      }
      .keys {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s2);
        min-height: 64px;
        align-items: stretch;
      }
      .key {
        display: grid;
        align-content: space-between;
        justify-items: start;
        gap: var(--s1);
        width: 128px;
        height: 64px;
        padding: var(--s2) var(--s3);
        border: 0;
        border-radius: 8px;
        background: var(--key);
        color: var(--key-ink);
        box-shadow: inset 0 -2px 0 rgb(0 0 0 / 0.35);
        text-align: left;
        cursor: pointer;
        font: inherit;
      }
      .key:active {
        transform: translateY(1px);
        box-shadow: none;
      }
      .key .idx {
        font-family: var(--font-data);
        font-size: 0.6875rem;
        opacity: 0.7;
      }
      .key .name {
        font-stretch: 87.5%;
        font-weight: 600;
        font-size: var(--text-sm);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 100%;
      }
      .writing .key:not(.add) {
        outline: 2px solid var(--yellow-fill);
        outline-offset: 2px;
      }
      .key.add {
        place-items: center;
        align-content: center;
        background: transparent;
        color: var(--ink);
        border: 1.5px dashed var(--ink-3);
        box-shadow: none;
        font-size: 1.5rem;
        font-weight: 400;
      }
      .key.add:disabled {
        opacity: 0.4;
        cursor: not-allowed;
      }
      form {
        display: flex;
        align-items: center;
        gap: var(--s2);
        height: 64px;
      }
      input {
        font: inherit;
        font-size: var(--text-sm);
        height: 36px;
        width: 11em;
        padding: 0 var(--s2);
        border: 1px solid var(--rule-strong);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink);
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
    const write = s.presetWrite && !engine.template;
    const full = nextPresetIndex(engine.presets, slot) === null;
    return html`
      <div class="bar">
        <span class="label">${TRACK_NAMES[s.track]} · slot ${slot} · ${list.length} of 14</span>
        <span class="grow"></span>
        <button
          class="btn small"
          aria-pressed=${write ? "true" : "false"}
          ?disabled=${engine.template}
          title=${engine.template ? "SDK templates are not written to" : "a preset key takes the current sound; + adds a new preset (writes presets.json)"}
          @click=${() => bench.setPresetWrite(!s.presetWrite)}
        >
          write mode
        </button>
        <button class="btn small quiet" @click=${() => this.#export()} ?disabled=${!engine.presets.length}>
          export all
        </button>
      </div>
      <div class="keys ${write ? "writing" : ""}" role="group" aria-label="presets">
        ${
          list.length || write
            ? list.map(
                (p) => html`<button
                  class="key"
                  aria-label=${`${write ? "write over" : "load"} preset ${p.index} ${p.name}`}
                  title=${`${p.values.join(" ")} · octave ${p.default_octave ?? 0}`}
                  @click=${() => bench.presetKey(p.index)}
                >
                  <span class="idx">${p.index}</span><span class="name">${p.name}</span>
                </button>`,
              )
            : html`<span class="note">No preset for ${TRACK_NAMES[s.track]} in presets.json.</span>`
        }
        ${
          write && this.naming
            ? html`<form @submit=${(e: Event) => void this.#save(e)}>
                <input
                  name="name"
                  aria-label="new preset name"
                  placeholder="name"
                  maxlength=${PRESET_NAME_MAX}
                  @keydown=${(e: KeyboardEvent) => {
                    if (e.key === "Escape") this.naming = false;
                  }}
                />
                <button class="btn small primary" type="submit">save</button>
                <button class="btn small quiet" type="button" @click=${() => (this.naming = false)}>cancel</button>
              </form>`
            : write
              ? html`<button
                  class="key add"
                  aria-label="new preset"
                  ?disabled=${full}
                  title=${full ? "this slot holds 14 presets: the device keeps no more" : "save the current sound as a new preset"}
                  @click=${() => (this.naming = true)}
                >
                  +
                </button>`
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
