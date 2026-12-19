import { StoreController } from "@zoon/app/state/store.ts";
import { base } from "@zoon/app/styles/shared.ts";
import { css, html, LitElement } from "lit";
import { lab } from "../lab.ts";
import { store } from "../state.ts";

const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");

/**
 * The sample an engine that calls getSample plays, in one line: a WAV or AIFF file dropped on the line or chosen,
 * kept for the engine in this browser. The page sends it as the OP-Z holds a synth sample (mono, 44.1 kHz, its first
 * 6 s) and the module sets up again with it. None: the engine gets no pack, as on a plug without one.
 */
export class LabSample extends LitElement {
  #state = new StoreController(this, store);

  static styles = [
    base,
    css`
      :host {
        position: relative;
        display: block;
      }
      .strip {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s2) var(--s3);
        min-height: 30px;
      }
      .name {
        font-family: var(--font-data);
        font-size: var(--text-sm);
        overflow-wrap: anywhere;
      }
      .none,
      .note {
        color: var(--ink-3);
        font-size: var(--text-xs);
      }
      .mini {
        box-sizing: border-box;
        font: inherit;
        font-size: var(--text-xs);
        height: 28px;
        min-height: 28px;
        padding: 0 var(--s2);
        border-radius: var(--radius-key);
      }
      /* a file dragged over the line: it drops in as the sample */
      .drop {
        position: absolute;
        inset: calc(-1 * var(--s2));
        display: grid;
        place-items: center;
        border: 1.5px dashed var(--ink);
        border-radius: var(--radius-key);
        background: color-mix(in srgb, var(--bg) 88%, transparent);
        color: var(--ink);
        font-size: var(--text-sm);
        pointer-events: none;
      }
      input[type="file"] {
        display: none;
      }
    `,
  ];

  static properties = { over: { state: true } };
  declare over: boolean;
  /** dragenter and dragleave pair up over the line's children: the overlay goes when the last one leaves. */
  #depth = 0;

  constructor() {
    super();
    this.over = false;
    this.addEventListener("dragenter", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      this.#depth++;
      this.over = true;
    });
    this.addEventListener("dragover", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = "copy";
    });
    this.addEventListener("dragleave", () => {
      this.#depth = Math.max(0, this.#depth - 1);
      if (!this.#depth) this.over = false;
    });
    this.addEventListener("drop", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      this.#depth = 0;
      this.over = false;
      const file = e.dataTransfer?.files[0];
      if (file) void lab.setSampleFile(file);
    });
  }

  render() {
    const sample = this.#state.value.sample;
    return html`<div class="strip">
        ${
          sample
            ? html`<span class="name">${sample.name}</span>
              <span class="note">${sample.seconds.toFixed(2)} s${sample.cut ? ", its first 6 s" : ""}</span>`
            : html`<span class="none">none: the engine gets no sample pack</span>`
        }
        <button
          class="btn mini quiet"
          title="the sample the engine plays: a WAV or AIFF file (or drop one on this line)"
          @click=${() => this.renderRoot.querySelector<HTMLInputElement>("input[type=file]")?.click()}
        >
          file…
        </button>
        ${
          sample
            ? html`<button class="btn mini quiet" title="no sample: the engine gets no pack" @click=${() => lab.clearSample()}>
              clear
            </button>`
            : ""
        }
      </div>
      ${this.over ? html`<div class="drop" aria-hidden="true">drop a WAV or AIFF file to play it</div>` : ""}
      <input
        type="file"
        accept=".wav,.wave,.aif,.aiff,.aifc,audio/wav,audio/aiff"
        @change=${(e: Event) => {
          const input = e.target as HTMLInputElement;
          const file = input.files?.[0];
          if (file) void lab.setSampleFile(file);
          input.value = "";
        }}
      />`;
  }
}

customElements.define("lab-sample", LabSample);
