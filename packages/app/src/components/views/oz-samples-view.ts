import { DRUM_MAX_FRAMES, kitFrames, OPZ_SAMPLE_RATE } from "@zoon/core";
import { css, html, LitElement, nothing } from "lit";
import { pickFiles } from "../../services/files.ts";
import { type PackOut, samples } from "../../state/samples.ts";
import { StoreController } from "../../state/store.ts";
import { base } from "../../styles/shared.ts";
import { SOUND_FILES } from "../samples/oz-sample-list.ts";
import "../samples/oz-sample-list.ts";
import "../samples/oz-sample-sheet.ts";
import "../samples/oz-write-sheet.ts";

/** Step lights of the length meter, as the OP-Z's 16 steps. */
const LIGHTS = 16;
/** The OP-Z's space for your own samples. */
const USER_BYTES = 24 * 1024 * 1024;
/** A pack's headers and metadata, about. */
const PACK_OVERHEAD = 1600;

/**
 * Samples (dev server only): OP-Z sample packs made in the browser. Drum mode is one kit of 24 keys, synth mode up to
 * 40 synth samples, as rows with every setting on them and the editor sheet for precise edits. The pack line: the
 * kit's name, how full it is, import, write to the OP-Z's disk, save. Files dropped anywhere on the page open there.
 */
export class OzSamplesView extends LitElement {
  static properties = {
    writing: { state: true },
    packs: { state: true },
  };
  declare writing: boolean;
  declare packs: PackOut[];

  #state = new StoreController(this, samples.store);

  static styles = [
    base,
    css`
      :host {
        display: grid;
        gap: var(--s4);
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

      /* the pack line: name and length, then what to do with it, over the ink rule */
      .pack {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s3) var(--s4);
        padding-bottom: var(--s3);
        border-bottom: 1px solid var(--rule-strong);
      }
      .name {
        min-width: 0;
        width: 16ch;
        padding: 2px 0;
        border: 0;
        border-bottom: 1px solid transparent;
        background: transparent;
        color: var(--ink);
        font: inherit;
        font-stretch: 87.5%;
        font-weight: 700;
        font-size: var(--text-xl);
      }
      .name:hover {
        border-bottom-color: var(--rule);
      }
      .name:focus {
        outline: none;
        border-bottom-color: var(--rule-strong);
      }
      span.name {
        width: auto;
      }
      .meter {
        display: flex;
        align-items: center;
        gap: var(--s3);
      }
      .meter ol {
        display: grid;
        grid-template-columns: repeat(${LIGHTS}, 6px);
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
      .actions {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s2);
        margin-left: auto;
      }
      .actions .btn {
        min-height: 36px;
      }
      @media (max-width: 599px) {
        .actions {
          margin-left: 0;
          width: 100%;
        }
      }
      .message {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s2) var(--s3);
      }
      .message .note {
        flex: 1 1 40ch;
      }
      .message .x {
        width: 32px;
        min-height: 32px;
        padding: 0;
      }
      :host(.dragging) .pack {
        outline: 2px dashed var(--blue-fill);
        outline-offset: 6px;
      }
    `,
  ];

  constructor() {
    super();
    this.writing = false;
    this.packs = [];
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
    let lit: number;
    let over: boolean;
    let text: string;
    if (drum) {
      const frames = s.kit.keys.some(Boolean) ? kitFrames(s.kit) : 0;
      over = frames > DRUM_MAX_FRAMES;
      lit = Math.min(LIGHTS, Math.ceil((frames / DRUM_MAX_FRAMES) * LIGHTS));
      text = `${(frames / OPZ_SAMPLE_RATE).toFixed(1)} s of 12 s${over ? ": too long" : ""}`;
    } else {
      const bytes = s.synths.reduce((sum, x) => sum + (x.end - x.start) * 2 + PACK_OVERHEAD, 0);
      over = bytes > USER_BYTES;
      lit = Math.min(LIGHTS, Math.ceil((bytes / USER_BYTES) * LIGHTS));
      text = `${(bytes / (1024 * 1024)).toFixed(1)} MB of 24 MB${over ? ": too much" : ""}`;
    }
    return html`<span class="meter ${over ? "over" : ""}">
      <ol aria-hidden="true">${Array.from({ length: LIGHTS }, (_, i) => html`<li class=${i < lit ? "on" : ""}></li>`)}</ol>
      <span class="label" role="status">${text}</span>
    </span>`;
  }

  #write() {
    const packs = samples.packs();
    if (!packs) return;
    this.packs = packs;
    this.writing = true;
  }

  #message() {
    const s = this.#state.value;
    if (s.busy) return html`<p class="note" role="status">${s.busy}…</p>`;
    if (s.pendingKit) {
      return html`<div class="message" role="alert">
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
    return html`<div class="message" role=${m.tone === "error" ? "alert" : "status"}>
      <p class="note ${m.tone === "error" ? "error" : m.tone === "warn" ? "warn" : ""}">${m.text}</p>
      <button class="btn quiet x" aria-label="dismiss" @click=${() => samples.dismissMessage()}>
        <svg width="14" height="14" viewBox="0 0 18 18" aria-hidden="true">
          <path d="M4 4l10 10M14 4L4 14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
        </svg>
      </button>
    </div>`;
  }

  render() {
    const s = this.#state.value;
    const drum = s.mode === "drum";
    const empty = drum ? !s.kit.keys.some(Boolean) : !s.synths.length;
    const busy = !!s.busy;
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
      <div class="pack" role="toolbar" aria-label=${drum ? "the kit" : "synth samples"}>
        ${
          drum
            ? html`<input
              class="name"
              aria-label="kit name"
              maxlength="31"
              .value=${s.kit.name}
              @keydown=${(e: KeyboardEvent) => {
                e.stopPropagation();
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
              @change=${(e: Event) => samples.renameKit((e.target as HTMLInputElement).value.trim() || "kit")}
            />`
            : html`<span class="name">${s.synths.length === 1 ? "1 sample" : `${s.synths.length} samples`}</span>`
        }
        ${this.#meter()}
        <span class="actions">
          <button
            class="btn quiet"
            ?disabled=${busy}
            @click=${async () => {
              const files = await pickFiles(SOUND_FILES);
              if (files.length) await samples.open(files);
            }}
          >
            import
          </button>
          <button class="btn" ?disabled=${busy || empty} @click=${() => this.#write()}>write to op-z</button>
          <button class="btn primary" ?disabled=${busy || empty} @click=${() => samples.exportPack()}>
            ${drum ? "save .aif" : "save .zip"}
          </button>
        </span>
      </div>
      ${this.#message()}
      ${s.loaded ? html`<oz-sample-list></oz-sample-list><oz-sample-sheet></oz-sample-sheet>` : nothing}
      <oz-write-sheet .open=${this.writing} .packs=${this.packs} @close=${() => (this.writing = false)}></oz-write-sheet>`;
  }
}

customElements.define("oz-samples-view", OzSamplesView);
