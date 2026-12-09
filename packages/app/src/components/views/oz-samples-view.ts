/*
 * THESIS: the OP-Z's own sampler on a screen: the kit is its 24 keys, a key's sound is the waveform under them with
 * the sampler's dials (start green, end blue, pitch yellow, gain red). Refuses the sample-bank grid of cards.
 * OWN-WORLD: zoon's aluminium and ink, hairlines, the keys in their physical colours, dial colours only on dials.
 * STORY: drop sounds on keys (or split one), shape each key, hear it as the OP-Z plays it, write the pack.
 * FIRST VIEWPORT: title with the drum ◯ synth switch, a toolbar (name, 12 s meter in step lights, open, save, write),
 * the keyboard, then the selected key's waveform and dials. The primary action, save .aif, ends the toolbar.
 * FORM: the user-pinned layout (a list of sounds over one editor, as Sympakt), kept: no concept roll.
 */

import { DRUM_MAX_FRAMES, kitFrames, OPZ_SAMPLE_RATE, SYNTH_MAX_FRAMES, synthFrames } from "@zoon/core";
import { css, html, LitElement, nothing } from "lit";
import { pickFiles } from "../../services/files.ts";
import { type PackOut, samples } from "../../state/samples.ts";
import { StoreController } from "../../state/store.ts";
import { base } from "../../styles/shared.ts";
import { SOUND_FILES } from "../samples/oz-drum-editor.ts";
import "../samples/oz-disk-sheet.ts";
import "../samples/oz-drum-editor.ts";
import "../samples/oz-synth-editor.ts";

/** Step lights of the length meter, as the OP-Z's 16 steps. */
const LIGHTS = 16;

/**
 * Samples (dev server only): make and edit OP-Z sample packs in the browser. Drum mode edits one kit of 24 keys,
 * synth mode a list of synth samples; either leaves as an .aif download or is written into a slot of the OP-Z's
 * content-mode disk. Files dropped anywhere on the page open where they belong.
 */
export class OzSamplesView extends LitElement {
  static properties = {
    diskOpen: { state: true },
    pack: { state: true },
    clearing: { state: true },
    dragging: { state: true },
  };
  declare diskOpen: boolean;
  declare pack: PackOut | null;
  /** "new kit" asks once before clearing. */
  declare clearing: boolean;
  declare dragging: boolean;

  #state = new StoreController(this, samples.store);

  static styles = [
    base,
    css`
      :host {
        display: grid;
        gap: var(--s5);
        max-width: 1000px;
      }
      .top {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s2) var(--s4);
      }
      h1 {
        font-size: var(--text-3xl);
      }
      .status {
        display: inline-flex;
        padding: 1px var(--s2);
        border-radius: var(--radius-round);
        background: var(--grey-fill);
        color: var(--on-grey);
        font-stretch: 75%;
        font-weight: 700;
        font-size: var(--text-xs);
      }
      .mode {
        margin-left: auto;
      }
      .mode span {
        color: var(--ink-3);
        transition: color var(--t-fast) var(--ease-out);
      }
      .mode span.on {
        color: var(--ink);
      }
      .lede {
        margin-top: calc(-1 * var(--s3));
        max-width: 62ch;
        color: var(--ink-2);
      }

      /* the toolbar: the pack's name and length, then what to do with it */
      .tools {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s3) var(--s4);
        padding: var(--s3) 0;
        border-top: 1px solid var(--rule-strong);
        border-bottom: 1px solid var(--rule);
      }
      .name {
        min-height: 40px;
        width: min(100%, 22ch);
        padding: 0 var(--s2);
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink);
        font: inherit;
        font-stretch: 87.5%;
        font-weight: 700;
        font-size: var(--text-lg);
      }
      .meter {
        display: grid;
        gap: 4px;
        min-width: 150px;
      }
      .meter ol {
        display: grid;
        grid-template-columns: repeat(${LIGHTS}, minmax(0, 1fr));
        gap: 2px;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .meter li {
        height: 8px;
        border-radius: 2px;
        background: var(--key-off);
      }
      .meter li.on {
        background: var(--ink-2);
      }
      .meter.over li.on {
        background: var(--red-fill);
      }
      .meter .label {
        color: var(--ink-2);
        text-transform: none;
      }
      .meter.over .label {
        color: var(--red);
      }
      .buttons {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s2);
        margin-left: auto;
      }
      .message {
        display: flex;
        align-items: start;
        gap: var(--s2);
      }
      .message .note {
        flex: 1;
      }
      .message .btn {
        width: 32px;
        min-height: 32px;
        padding: 0;
      }
      .busy {
        color: var(--ink-2);
      }
      .confirm {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s2);
      }
      :host(.dragging) .tools {
        outline: 2px dashed var(--blue-fill);
        outline-offset: 4px;
      }
      @media (max-width: 599px) {
        .buttons {
          margin-left: 0;
        }
        .mode {
          margin-left: 0;
        }
      }
    `,
  ];

  constructor() {
    super();
    this.diskOpen = false;
    this.pack = null;
    this.clearing = false;
    this.dragging = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    void samples.init();
    this.addEventListener("dragover", this.#dragOver);
    this.addEventListener("dragleave", this.#dragLeave);
    this.addEventListener("drop", this.#drop);
  }

  disconnectedCallback(): void {
    this.removeEventListener("dragover", this.#dragOver);
    this.removeEventListener("dragleave", this.#dragLeave);
    this.removeEventListener("drop", this.#drop);
    void samples.flush().catch(() => undefined);
    super.disconnectedCallback();
  }

  #dragOver = (e: DragEvent) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    this.classList.add("dragging");
  };

  #dragLeave = (e: DragEvent) => {
    if (e.relatedTarget && this.contains(e.relatedTarget as Node)) return;
    this.classList.remove("dragging");
  };

  #drop = (e: DragEvent) => {
    this.classList.remove("dragging");
    if (e.defaultPrevented) return;
    const files = [...(e.dataTransfer?.files ?? [])];
    if (!files.length) return;
    e.preventDefault();
    void samples.open(files);
  };

  #meter() {
    const s = this.#state.value;
    const drum = s.mode === "drum";
    const synth = samples.selectedSynth;
    const frames = drum ? (s.kit.keys.some(Boolean) ? kitFrames(s.kit) : 0) : synth ? synthFrames(synth) : 0;
    const max = drum ? DRUM_MAX_FRAMES : SYNTH_MAX_FRAMES;
    const lit = Math.min(LIGHTS, Math.ceil((frames / max) * LIGHTS));
    const over = frames > max;
    const secs = (frames / OPZ_SAMPLE_RATE).toFixed(2);
    // the file: 2 bytes a frame and about 1.6 KB of headers
    const mb = ((frames * 2 + 1600) / (1024 * 1024)).toFixed(2);
    return html`<div class="meter ${over ? "over" : ""}">
      <ol aria-hidden="true">${Array.from({ length: LIGHTS }, (_, i) => html`<li class=${i < lit ? "on" : ""}></li>`)}</ol>
      <span class="label" role="status">
        ${secs} s of ${drum ? 12 : 6} s${over ? " · too long" : ""} · ${frames ? `${mb} MB` : "empty"}
      </span>
    </div>`;
  }

  #write() {
    const pack = samples.pack();
    if (!pack) return;
    this.pack = pack;
    this.diskOpen = true;
  }

  #tools() {
    const s = this.#state.value;
    const drum = s.mode === "drum";
    const empty = drum ? !s.kit.keys.some(Boolean) : !samples.selectedSynth;
    const busy = !!s.busy;
    return html`<div class="tools" role="toolbar" aria-label="pack">
      ${
        drum
          ? html`<input
            class="name"
            aria-label="kit name"
            maxlength="31"
            .value=${s.kit.name}
            @change=${(e: Event) => samples.renameKit((e.target as HTMLInputElement).value.trim() || "kit")}
          />`
          : nothing
      }
      ${this.#meter()}
      <div class="buttons">
        ${
          this.clearing
            ? html`<span class="confirm">
              <span class="note">Clear every key?</span>
              <button class="btn small danger primary" @click=${() => {
                samples.newKit();
                this.clearing = false;
              }}>clear the kit</button>
              <button class="btn small quiet" @click=${() => (this.clearing = false)}>keep it</button>
            </span>`
            : html`<button
                class="btn"
                ?disabled=${busy}
                @click=${async () => {
                  const files = await pickFiles(SOUND_FILES);
                  if (files.length) await samples.open(files);
                }}
              >open</button>
              ${drum ? html`<button class="btn" ?disabled=${busy || empty} @click=${() => (this.clearing = true)}>new kit</button>` : nothing}
              <button class="btn" ?disabled=${busy || empty} @click=${() => this.#write()}>write to op-z disk</button>
              <button class="btn primary" ?disabled=${busy || empty} @click=${() => samples.exportPack()}>save .aif</button>`
        }
      </div>
    </div>`;
  }

  #message() {
    const s = this.#state.value;
    if (s.busy) return html`<p class="note busy" role="status">${s.busy}…</p>`;
    if (s.pendingKit) {
      return html`<div class="confirm" role="alert">
        <p class="note warn">
          Open the kit "${s.pendingKit.name}" in place of "${s.kit.name}"? The keys of "${s.kit.name}" are lost unless
          it is saved first.
        </p>
        <button class="btn small danger primary" @click=${() => samples.acceptPendingKit()}>replace the kit</button>
        <button class="btn small quiet" @click=${() => samples.dismissPendingKit()}>keep mine</button>
      </div>`;
    }
    const m = s.message;
    if (!m) return nothing;
    const tone = m.tone === "error" ? "error" : m.tone === "warn" ? "warn" : "";
    return html`<div class="message" role=${m.tone === "error" ? "alert" : "status"}>
      <p class="note ${tone}">${m.text}</p>
      <button class="btn quiet" aria-label="dismiss" @click=${() => samples.dismissMessage()}>
        <svg width="14" height="14" viewBox="0 0 18 18" aria-hidden="true">
          <path d="M4 4l10 10M14 4L4 14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
        </svg>
      </button>
    </div>`;
  }

  render() {
    const s = this.#state.value;
    const drum = s.mode === "drum";
    return html`<div class="top">
        <h1>samples</h1>
        <span class="status">dev server</span>
        <label class="switch mode">
          <span class=${drum ? "on" : ""} aria-hidden="true">drum</span
          ><input
            type="checkbox"
            role="switch"
            aria-label="synth samples"
            .checked=${!drum}
            @change=${(e: Event) => samples.setMode((e.target as HTMLInputElement).checked ? "synth" : "drum")}
          /><span class=${drum ? "" : "on"} aria-hidden="true">synth</span>
        </label>
      </div>
      <p class="lede">
        ${
          drum
            ? "A drum kit for the kick, snare, perc or sample track: 24 sounds, one a key, 12 s in all."
            : "Synth samples for the bass, lead, arp or chord track: one sound each, up to 6 s, played over the keys."
        }
      </p>
      ${this.#tools()} ${this.#message()}
      ${s.loaded ? (drum ? html`<oz-drum-editor></oz-drum-editor>` : html`<oz-synth-editor></oz-synth-editor>`) : nothing}
      <oz-disk-sheet .open=${this.diskOpen} .pack=${this.pack} @close=${() => (this.diskOpen = false)}></oz-disk-sheet>`;
  }
}

customElements.define("oz-samples-view", OzSamplesView);
