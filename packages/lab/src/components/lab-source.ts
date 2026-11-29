import { LOOP_GAIN_MAX, LOOP_GAIN_MIN } from "@zoon/app/audio/loop.ts";
import { StoreController } from "@zoon/app/state/store.ts";
import { base } from "@zoon/app/styles/shared.ts";
import { TRACK } from "@zoon/core/play/params.ts";
import { startBytes } from "@zoon/core/play/presets.ts";
import { css, html, LitElement } from "lit";
import { lab } from "../lab.ts";
import { effectiveLoop, GROOVE } from "../model/loops.ts";
import { store } from "../state.ts";
import "./lab-knob.ts";
import "./lab-rows.ts";

const CHEVRON = html`<svg class="chevron" viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 3.5 L5 7 L8.5 3.5" /></svg>`;
const PLAY = html`<svg class="glyph" viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 1.5 L8.5 5 L2.5 8.5 Z" /></svg>`;
const STOP = html`<svg class="glyph" viewBox="0 0 10 10" aria-hidden="true"><rect x="2" y="2" width="6" height="6" /></svg>`;

const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");

/**
 * What plays into an effect under test (the SYNTH section in FX-engine mode), in one line: a synth of engines/ on the
 * lead track, played from the OP-Z below (the dev server links it into the effect's module), or the loop, played and
 * stopped here: zoon's groove at the tempo, a file of packages/lab/loops/ (the first one by default) or a WAV/AIFF file
 * dropped on the line or chosen. Either way it plays in the lead's place, so the lead's sends feed the effect; with
 * the loop its gain trim (−24 to +6 dB: the level a mix has inside the OP-Z) and the lead's mix (sends, pan, level)
 * are knobs in the same line.
 */
export class LabSource extends LitElement {
  #state = new StoreController(this, store);

  static styles = [
    base,
    css`
      :host {
        position: relative;
        display: block;
        container-type: inline-size;
      }
      .strip {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s2) var(--s5);
        min-height: 30px;
      }
      .controls,
      .knobs {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s2);
      }
      .knobs {
        gap: 0;
      }
      .rule {
        width: 1px;
        height: 44px;
        margin: 0 var(--s3);
        background: var(--rule);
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
      /* two joined buttons, the one in use filled */
      .seg {
        display: inline-flex;
      }
      .seg .btn {
        border-radius: 0;
      }
      .seg .btn:first-child {
        border-radius: var(--radius-key) 0 0 var(--radius-key);
      }
      .seg .btn:last-child {
        border-radius: 0 var(--radius-key) var(--radius-key) 0;
        margin-left: -1px;
      }
      .seg .btn[aria-pressed="true"],
      .play[aria-pressed="true"] {
        background: var(--ink);
        border-color: var(--ink);
        color: var(--bg);
      }
      .play {
        gap: var(--s1);
        min-width: 64px;
      }
      .glyph {
        width: 9px;
        height: 9px;
        fill: currentColor;
      }
      .picker {
        position: relative;
        display: inline-flex;
        align-items: center;
        min-width: 0;
      }
      .picker select {
        appearance: none;
        -webkit-appearance: none;
        box-sizing: border-box;
        font: inherit;
        font-size: var(--text-sm);
        height: 28px;
        min-width: 0;
        max-width: 18em;
        text-overflow: ellipsis;
        border: 1px solid var(--rule-strong);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink);
        padding: 0 28px 0 var(--s2);
        cursor: pointer;
      }
      .chevron {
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
      /* a file dragged over the line: it drops in as the loop */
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
      /* the knobs wrap under the gain: no rule left alone at a line's end */
      @container (max-width: 520px) {
        .rule {
          display: none;
        }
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
    this.addEventListener("drop", this.#drop);
  }

  #drop = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    this.#depth = 0;
    this.over = false;
    const file = e.dataTransfer?.files[0];
    if (file) this.#useFile(file);
  };

  #useFile(file: File): void {
    if (this.#state.value.source.kind !== "loop") lab.setSource("loop");
    void lab.setLoopFile(file);
  }

  /** The synth playing into the effect, on the lead track (drawn on the OP-Z under the line). */
  #synth() {
    const src = lab.sourceEngine;
    const synths = lab.synths;
    return html`<span class="picker">
        <select
          aria-label="source engine"
          ?disabled=${!synths.length}
          @change=${(e: Event) => lab.setSource("engine", (e.target as HTMLSelectElement).value)}
        >
          ${synths.map((x) => html`<option value=${x.id} .selected=${x.id === src?.id}>${x.name}</option>`)}
        </select>
        ${CHEVRON}
      </span>
      <span class="label">on the lead track</span>`;
  }

  /** Play or stop, what the loop plays (the groove, the folder's files, the file dropped) and a file to choose. */
  #loop() {
    const s = this.#state.value;
    const playing = s.loop.playing;
    const current =
      s.loop.playsDropped && s.loop.dropped ? "dropped" : (effectiveLoop(s.source.loop, s.loops) ?? GROOVE);
    return html`<button
        class="btn mini play"
        aria-pressed=${playing ? "true" : "false"}
        title=${playing ? "stop the loop (Space)" : "play the loop (Space)"}
        @click=${() => lab.setLoop(!playing)}
      >
        ${playing ? STOP : PLAY}${playing ? "stop" : "play"}
      </button>
      <span class="picker">
        <select
          aria-label="loop"
          title="what the loop plays: zoon's groove at the tempo, a file of packages/lab/loops/, or one dropped here"
          @change=${(e: Event) => lab.pickLoop((e.target as HTMLSelectElement).value)}
        >
          <option value=${GROOVE} .selected=${current === GROOVE}>groove · ${s.chain.tempo} bpm</option>
          ${
            s.loops.length
              ? html`<optgroup label="packages/lab/loops">
                  ${s.loops.map((n) => html`<option value=${n} .selected=${current === n}>${n}</option>`)}
                </optgroup>`
              : ""
          }
          ${
            s.loop.dropped
              ? html`<optgroup label="dropped">
                  <option value="dropped" .selected=${current === "dropped"}>${s.loop.dropped}</option>
                </optgroup>`
              : ""
          }
        </select>
        ${CHEVRON}
      </span>
      <button
        class="btn mini quiet"
        title="loop a WAV or AIFF file (or drop one on this line)"
        @click=${() => this.renderRoot.querySelector<HTMLInputElement>("input[type=file]")?.click()}
      >
        file…
      </button>`;
  }

  /** The loop's gain and the lead's mix (sends, pan, level). */
  #knobs() {
    const s = this.#state.value;
    return html`<div class="knobs">
      <lab-knob
        title="the loop's level into the chain, in dB (double-click: 0)"
        .min=${LOOP_GAIN_MIN}
        .max=${LOOP_GAIN_MAX}
        .step=${1}
        .value=${s.source.loopGain}
        .reset=${0}
        .label=${"gain"}
        .display=${`${s.source.loopGain > 0 ? "+" : ""}${s.source.loopGain} dB`}
        .changed=${s.source.loopGain !== 0}
        @change=${(e: CustomEvent<number>) => lab.setLoopGain(e.detail)}
      ></lab-knob>
      <span class="rule" aria-hidden="true"></span>
      <lab-rows
        compact
        .only=${["mix"]}
        .bytes=${lab.bytesOf(TRACK.lead)}
        .defaults=${startBytes([], "synth", TRACK.lead)}
        @param=${(ev: CustomEvent<{ index: number; value: number }>) => lab.setParam(TRACK.lead, ev.detail.index, ev.detail.value)}
      ></lab-rows>
    </div>`;
  }

  render() {
    const loop = this.#state.value.source.kind === "loop";
    return html`<div class="strip">
        <div class="controls">
          <span class="label">source</span>
          <span class="seg" role="group" aria-label="source">
            ${(
              [
                ["engine", "synth"],
                ["loop", "loop"],
              ] as const
            ).map(
              ([k, name]) => html`<button
                class="btn mini"
                aria-pressed=${this.#state.value.source.kind === k ? "true" : "false"}
                @click=${() => lab.setSource(k)}
              >
                ${name}
              </button>`,
            )}
          </span>
          ${loop ? this.#loop() : this.#synth()}
        </div>
        ${loop ? this.#knobs() : ""}
      </div>
      ${this.over ? html`<div class="drop" aria-hidden="true">drop a WAV or AIFF file to loop it</div>` : ""}
      <input
        type="file"
        accept=".wav,.wave,.aif,.aiff,.aifc,audio/wav,audio/aiff"
        @change=${(e: Event) => {
          const input = e.target as HTMLInputElement;
          const file = input.files?.[0];
          if (file) this.#useFile(file);
          input.value = "";
        }}
      />`;
  }
}

customElements.define("lab-source", LabSource);

declare global {
  interface HTMLElementTagNameMap {
    "lab-source": LabSource;
  }
}
