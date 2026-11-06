import { css, html, LitElement } from "lit";
import { StoreController } from "../../../../app/src/state/store.ts";
import { base } from "../../../../app/src/styles/shared.ts";
import { bench } from "../bench.ts";
import { TRACK } from "../model/params.ts";
import { startBytes } from "../model/presets.ts";
import { store } from "../state.ts";
import "./wb-rows.ts";

/**
 * What plays into an effect under test (the SYNTH section in FX-engine mode): a synth of engines/ on the lead track,
 * played from the OP-Z below (the dev server links it into the effect's module), or the loop: op-zoo's groove at the
 * tempo or a dropped WAV/AIFF file, started and stopped here. Either way it plays in the lead's place, so the lead's
 * sends feed the effect; with the loop its mix row (sends, pan, level) is shown here.
 */
export class WbSource extends LitElement {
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
        min-height: 30px;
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
      .switch {
        display: inline-flex;
      }
      .switch .btn {
        border-radius: 0;
      }
      .switch .btn:first-child {
        border-radius: var(--radius-key) 0 0 var(--radius-key);
      }
      .switch .btn:last-child {
        border-radius: 0 var(--radius-key) var(--radius-key) 0;
        margin-left: -1px;
      }
      .switch .btn[aria-pressed="true"],
      .play[aria-pressed="true"] {
        background: var(--ink);
        border-color: var(--ink);
        color: var(--bg);
      }
      .picker {
        position: relative;
        display: inline-flex;
        align-items: center;
      }
      .picker select {
        appearance: none;
        -webkit-appearance: none;
        box-sizing: border-box;
        font: inherit;
        font-size: var(--text-sm);
        height: 28px;
        border: 1px solid var(--rule-strong);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink);
        padding: 0 28px 0 var(--s2);
        cursor: pointer;
      }
      .picker svg {
        position: absolute;
        right: 9px;
        width: 10px;
        height: 10px;
        pointer-events: none;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.6;
        stroke-linecap: round;
        stroke-linejoin: round;
      }
      .drop {
        border: 1px dashed var(--rule-strong);
        border-radius: var(--radius-key);
        padding: var(--s3);
        color: var(--ink-3);
        font-size: var(--text-xs);
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s2);
      }
      .drop.over {
        border-color: var(--ink);
        color: var(--ink);
      }
      .drop .name {
        color: var(--ink);
        font-size: var(--text-sm);
      }
      input[type="file"] {
        display: none;
      }
      .note {
        color: var(--ink-3);
        font-size: var(--text-xs);
      }
    `,
  ];

  static properties = { over: { state: true } };
  declare over: boolean;

  constructor() {
    super();
    this.over = false;
  }

  #drop = (e: DragEvent) => {
    e.preventDefault();
    this.over = false;
    const file = e.dataTransfer?.files[0];
    if (file) void bench.setLoopFile(file);
  };

  #loop() {
    const s = this.#state.value;
    const lead = bench.bytesOf(TRACK.lead);
    return html`<div class="bar">
        <button
          class="btn mini play"
          aria-pressed=${s.loop.playing ? "true" : "false"}
          @click=${() => bench.setLoop(!s.loop.playing)}
        >
          ${s.loop.playing ? "stop" : "start"}
        </button>
        <span class="label">${s.loop.file ? s.loop.file : `groove · ${s.chain.tempo} bpm`}</span>
      </div>
      <div
        class="drop ${this.over ? "over" : ""}"
        @dragover=${(e: DragEvent) => {
          e.preventDefault();
          this.over = true;
        }}
        @dragleave=${() => {
          this.over = false;
        }}
        @drop=${this.#drop}
      >
        <span>${s.loop.file ? html`playing <span class="name">${s.loop.file}</span> in a loop` : "drop a WAV or AIFF file here to loop it instead of the groove"}</span>
        <button class="btn mini" @click=${() => this.renderRoot.querySelector<HTMLInputElement>("input[type=file]")?.click()}>
          choose a file
        </button>
        ${s.loop.file ? html`<button class="btn mini" @click=${() => bench.clearLoopFile()}>groove</button>` : ""}
        <input
          type="file"
          accept=".wav,.wave,.aif,.aiff,.aifc,audio/wav,audio/aiff"
          @change=${(e: Event) => {
            const input = e.target as HTMLInputElement;
            const file = input.files?.[0];
            if (file) void bench.setLoopFile(file);
            input.value = "";
          }}
        />
      </div>
      <p class="note">The loop plays as the lead track: its sends feed the effects.</p>
      <wb-rows
        .only=${["mix"]}
        .bytes=${lead}
        .defaults=${startBytes([], "synth", TRACK.lead)}
        @param=${(ev: CustomEvent<{ index: number; value: number }>) => bench.setParam(TRACK.lead, ev.detail.index, ev.detail.value)}
      ></wb-rows>`;
  }

  render() {
    const s = this.#state.value;
    const src = bench.sourceEngine;
    const synths = bench.synths;
    return html`<div class="bar">
        <span class="label">source</span>
        <span class="switch" role="group" aria-label="source">
          ${(["engine", "loop"] as const).map(
            (
              k,
            ) => html`<button class="btn mini" aria-pressed=${s.source.kind === k ? "true" : "false"} @click=${() => bench.setSource(k)}>
              ${k}
            </button>`,
          )}
        </span>
        ${
          s.source.kind === "engine"
            ? html`<span class="picker">
                <select
                  aria-label="source engine"
                  ?disabled=${!synths.length}
                  @change=${(e: Event) => bench.setSource("engine", (e.target as HTMLSelectElement).value)}
                >
                  ${synths.map((x) => html`<option value=${x.id} ?selected=${x.id === src?.id}>${x.name}</option>`)}
                </select>
                <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 3.5 L5 7 L8.5 3.5" /></svg>
              </span>
              <span class="label">on the lead track, played by the keys</span>`
            : ""
        }
      </div>
      ${s.source.kind === "loop" ? this.#loop() : ""}`;
  }
}

customElements.define("wb-source", WbSource);

declare global {
  interface HTMLElementTagNameMap {
    "wb-source": WbSource;
  }
}
