import { DRUM_MAX_FRAMES, kitFrames, OPZ_SAMPLE_RATE, synthFrames } from "@zoon/core";
import { css, html, LitElement, nothing } from "lit";
import { retune } from "../../audio/sample-heard.ts";
import { pickFiles } from "../../services/files.ts";
import { app, type Toast } from "../../state/app.ts";
import { type PackOut, type SamplesMessage, samples } from "../../state/samples.ts";
import { StoreController } from "../../state/store.ts";
import { base } from "../../styles/shared.ts";
import { SOUND_FILES } from "../samples/oz-sample-list.ts";
import "../samples/oz-kit-menu.ts";
import "../samples/oz-sample-list.ts";
import "../samples/oz-sample-sheet.ts";
import "../samples/oz-write-sheet.ts";

/** Step lights of the length meter, as the OP-Z's 16 steps. */
const LIGHTS = 16;
/** The OP-Z's space for your own samples. */
const USER_BYTES = 24 * 1024 * 1024;
/** A pack's headers and metadata, about. */
const PACK_OVERHEAD = 1600;
/** A message's tone as a toast's: what went well is "ok" (a green dot). */
const TONES: Record<SamplesMessage["tone"], Toast["tone"]> = { info: "ok", warn: "warn", error: "error" };
/** Writing packs to the OP-Z's disk is hidden until its flow is reworked. */
const WRITE_TO_OPZ = false;

/**
 * Samples (dev server only): OP-Z sample packs made in the browser. Drum mode is a kit of 24 keys (the kits this
 * browser keeps under its name), synth mode up to 40 synth samples, as rows with every setting on them and the editor
 * sheet for precise edits. The pack line: the kit's name, how full it is (or what is being read), import, save. Files
 * dropped anywhere on the page open there. What the page has to say shows as the app's toasts.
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
      }
      .top {
        margin-bottom: var(--s4);
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s2) var(--s4);
      }
      h1 {
        font-size: var(--text-3xl);
      }
      /* its 44px tap height reaches past the title's line, not into the row: the title sits as on the other pages */
      .mode {
        margin-left: auto;
        margin-block: calc((var(--text-3xl) * 1.15 - var(--tap)) / 2);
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
        margin-bottom: var(--s1);
        padding-bottom: var(--s3);
        border-bottom: 1px solid var(--rule-strong);
      }
      .name {
        font-stretch: 87.5%;
        font-weight: 700;
        font-size: var(--text-xl);
      }
      oz-kit-menu {
        max-width: 24ch;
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
          justify-content: flex-end;
          margin-left: 0;
          width: 100%;
        }
      }
      /* files over the page (not a row): the pack line they open into, tinted as the keys a drop fills */
      :host(.dragging) .pack {
        --tint: color-mix(in srgb, var(--yellow-fill) 14%, transparent);
        border-radius: var(--radius-key) var(--radius-key) 0 0;
        background: var(--tint);
        box-shadow: 0 0 0 6px var(--tint);
        /* the ink rule stays its bottom edge */
        clip-path: inset(-6px -6px 0 -6px round var(--radius-key) var(--radius-key) 0 0);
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
    // a row stops the drop it takes: the capture phase sees every one
    this.addEventListener("drop", this.#dragDone, true);
    this.addEventListener("drop", this.#drop);
    addEventListener("dragend", this.#dragDone);
    addEventListener("drop", this.#dragDone);
  }

  disconnectedCallback(): void {
    this.removeEventListener("dragover", this.#dragOver);
    this.removeEventListener("dragleave", this.#dragLeave);
    this.removeEventListener("drop", this.#dragDone, true);
    this.removeEventListener("drop", this.#drop);
    removeEventListener("dragend", this.#dragDone);
    removeEventListener("drop", this.#dragDone);
    cancelAnimationFrame(this.#retune);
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

  #dragDone = () => {
    this.classList.remove("dragging");
  };

  #drop = (e: DragEvent) => {
    if (e.defaultPrevented) return;
    const files = [...(e.dataTransfer?.files ?? [])];
    if (!files.length) return;
    e.preventDefault();
    void samples.open(files);
  };

  #retune = 0;

  /**
   * The page's messages as the app's toasts: a deleted kit's and a slicing's with "undo". And whatever sounds goes on
   * with its changed sound, once a frame.
   */
  updated(): void {
    cancelAnimationFrame(this.#retune);
    this.#retune = requestAnimationFrame(() => retune(samples.state.kit, samples.state.synths));
    const m = this.#state.value.message;
    if (!m) return;
    samples.dismissMessage();
    if (m.undo === "slice") app.toast(m.text, "info", { label: "undo", run: () => samples.undoSlice() });
    else if (m.undo) app.toast(m.text, "info", { label: "undo", run: () => void samples.undoDelete() });
    else app.toast(m.text, TONES[m.tone]);
  }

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
      // as packed: lo-fi samples take a half, a quarter or an eighth
      const bytes = s.synths.reduce((sum, x) => sum + synthFrames(x) * 2 + PACK_OVERHEAD, 0);
      over = bytes > USER_BYTES;
      lit = Math.min(LIGHTS, Math.ceil((bytes / USER_BYTES) * LIGHTS));
      text = `${(bytes / (1024 * 1024)).toFixed(1)} MB of 24 MB${over ? ": too much" : ""}`;
    }
    return html`<span class="meter ${over ? "over" : ""}">
      <ol aria-hidden="true">${Array.from({ length: LIGHTS }, (_, i) => html`<li class=${i < lit ? "on" : ""}></li>`)}</ol>
      <span class="label" role="status">${s.busy ? `${s.busy}…` : text}</span>
    </span>`;
  }

  #write() {
    const packs = samples.packs();
    if (!packs) return;
    this.packs = packs;
    this.writing = true;
  }

  render() {
    const s = this.#state.value;
    const drum = s.mode === "drum";
    const empty = drum ? !s.kit.keys.some(Boolean) : !s.synths.length;
    const busy = !!s.busy;
    return html`<div class="top">
        <h1>samples</h1>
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
            ? html`<oz-kit-menu></oz-kit-menu>`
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
          ${
            WRITE_TO_OPZ
              ? html`<button class="btn" ?disabled=${busy || empty} @click=${() => this.#write()}>write to op-z</button>`
              : nothing
          }
          <button class="btn primary" ?disabled=${busy || empty} @click=${() => samples.exportPack()}>
            ${drum ? "save .aif" : "save .zip"}
          </button>
        </span>
      </div>
      ${s.loaded ? html`<oz-sample-list></oz-sample-list><oz-sample-sheet></oz-sample-sheet>` : nothing}
      ${
        WRITE_TO_OPZ
          ? html`<oz-write-sheet
            .open=${this.writing}
            .packs=${this.packs}
            @close=${() => (this.writing = false)}
          ></oz-write-sheet>`
          : nothing
      }`;
  }
}

customElements.define("oz-samples-view", OzSamplesView);
