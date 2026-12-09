import { KEYS } from "@zoon/core/play/keys.ts";
import { css, html, LitElement, nothing, svg } from "lit";
import { base } from "../../styles/shared.ts";

/** What one key shows. */
export interface KeyTile {
  /** Printed on it: the key's number, or a note name. */
  label: string;
  /** It holds a sound (a drum key), else drawn empty. */
  filled: boolean;
  /** Its sound's outline: amplitudes 0..1, left to right. */
  peaks: number[] | null;
  /** Short legends under the label: "rev", "gate", "+2". */
  marks: string[];
  /** Its accessible name. */
  title: string;
}

/** A sound's outline in `columns` amplitudes (0..1), from a stretch of 16-bit audio. */
export function peaksOf(pcm: Int16Array, start: number, end: number, columns = 28): number[] {
  const n = Math.max(1, end - start);
  const out: number[] = [];
  for (let c = 0; c < columns; c++) {
    const a = start + Math.floor((c * n) / columns);
    const b = Math.max(a + 1, start + Math.floor(((c + 1) * n) / columns));
    let peak = 0;
    // every frame on short stretches, a stride on long ones: an outline, not a measure
    const stride = Math.max(1, Math.floor((b - a) / 256));
    for (let f = a; f < b && f < pcm.length; f += stride) peak = Math.max(peak, Math.abs(pcm[f]!));
    out.push(peak / 32768);
  }
  return out;
}

/**
 * The OP-Z's 24 keys, as on the device: two octaves of white keys with the black keys between them, a half key up.
 * Wide, the octaves sit side by side; narrow, one over the other. A key shows its sound's outline and marks; the
 * selected key wears the blue ring, keys that sound are lit. Pressing a key sends `key-press` (index, shift) and
 * letting it go `key-release`; files dropped on a key `key-drop` (index, files).
 */
export class OzSampleKeys extends LitElement {
  static properties = {
    tiles: { attribute: false },
    selected: { type: Number },
    lit: { attribute: false },
    droppable: { type: Boolean },
    label: { type: String },
    over: { state: true },
  };
  declare tiles: KeyTile[];
  /** The selected key, -1 for none. */
  declare selected: number;
  /** Keys sounding now. */
  declare lit: ReadonlySet<number>;
  declare droppable: boolean;
  declare label: string;
  /** The key a drag of files is over. */
  declare over: number;

  #held = new Set<number>();

  static styles = [
    base,
    css`
      :host {
        display: block;
        container-type: inline-size;
        /* the OP-Z's keys: physical, the same in both themes */
        --white-key: #dcdddf;
        --white-key-lit: #f6f6f5;
        --white-ink: #111214;
        --black-key: #3a3b3f;
        --black-key-lit: #5a5c62;
        --black-ink: #f4f4f3;
      }
      ol {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        grid-template-columns: repeat(28, minmax(0, 1fr));
        gap: 6px 4px;
      }
      li {
        grid-area: var(--wide);
        display: flex;
        min-width: 0;
      }
      @container (width < 560px) {
        ol {
          grid-template-columns: repeat(14, minmax(0, 1fr));
        }
        li {
          grid-area: var(--narrow);
        }
        li.second.black {
          margin-top: var(--s2);
        }
      }
      button {
        position: relative;
        flex: 1;
        min-width: 0;
        height: 60px;
        padding: 4px 5px;
        border: 0;
        border-radius: var(--radius-key);
        background: var(--white-key);
        color: var(--white-ink);
        box-shadow: inset 0 -2px 0 rgb(0 0 0 / 0.16);
        display: grid;
        grid-template-rows: auto 1fr auto;
        align-items: start;
        text-align: left;
        cursor: pointer;
        touch-action: manipulation;
        user-select: none;
        -webkit-user-select: none;
        -webkit-tap-highlight-color: transparent;
        transition:
          background var(--t-fast) var(--ease-out),
          transform var(--t-fast) var(--ease-out);
      }
      .black button {
        background: var(--black-key);
        color: var(--black-ink);
        box-shadow: inset 0 -2px 0 rgb(0 0 0 / 0.4);
      }
      button:active,
      button.lit {
        transform: translateY(1px);
        box-shadow: none;
      }
      button.lit {
        background: var(--white-key-lit);
      }
      .black button.lit {
        background: var(--black-key-lit);
      }
      button.empty {
        background: transparent;
        box-shadow: inset 0 0 0 1px var(--rule);
        color: var(--ink-3);
      }
      .black button.empty {
        box-shadow: inset 0 0 0 1px var(--ink-3);
        background: color-mix(in srgb, var(--black-key) 12%, transparent);
      }
      button[aria-pressed="true"] {
        outline: 3px solid var(--blue-fill);
        outline-offset: 1px;
      }
      button.over {
        outline: 2px dashed var(--blue-fill);
        outline-offset: 1px;
      }
      button:focus-visible {
        outline: 2px solid var(--focus);
        outline-offset: 2px;
      }
      .n {
        font-stretch: 75%;
        font-weight: 700;
        font-size: 0.6875rem;
        line-height: 1;
      }
      svg {
        width: 100%;
        height: 100%;
        min-height: 0;
        align-self: center;
      }
      svg path {
        fill: currentColor;
        opacity: 0.85;
      }
      .marks {
        display: flex;
        gap: 3px;
        overflow: hidden;
        font-stretch: 75%;
        font-weight: 600;
        font-size: 0.625rem;
        line-height: 1;
        white-space: nowrap;
        opacity: 0.8;
      }
      @container (width < 420px) {
        button {
          height: 52px;
          padding: 3px;
        }
        .marks {
          display: none;
        }
      }
    `,
  ];

  constructor() {
    super();
    this.tiles = [];
    this.selected = -1;
    this.lit = new Set();
    this.droppable = false;
    this.label = "keys";
    this.over = -1;
  }

  #emit(name: string, detail: unknown) {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  #down(i: number, e: PointerEvent) {
    if (e.button > 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    this.#held.add(i);
    this.#emit("key-press", { index: i, shift: e.shiftKey });
  }

  #up(i: number) {
    if (!this.#held.delete(i)) return;
    this.#emit("key-release", { index: i });
  }

  #keydown(i: number, e: KeyboardEvent) {
    if ((e.key !== "Enter" && e.key !== " ") || e.repeat) return;
    e.preventDefault();
    this.#held.add(i);
    this.#emit("key-press", { index: i, shift: e.shiftKey });
  }

  #dragOver(i: number, e: DragEvent) {
    if (!this.droppable || !e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    this.over = i;
  }

  #drop(i: number, e: DragEvent) {
    if (!this.droppable) return;
    e.preventDefault();
    this.over = -1;
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length) this.#emit("key-drop", { index: i, files });
  }

  #outline(peaks: number[]) {
    // a mirrored outline on a 100 × 40 box
    const n = peaks.length;
    const top = peaks.map((p, i) => `${((i + 0.5) / n) * 100},${20 - Math.max(0.6, p * 19)}`);
    const bottom = peaks.map((p, i) => `${((i + 0.5) / n) * 100},${20 + Math.max(0.6, p * 19)}`).reverse();
    return svg`<path d=${`M${top.join("L")}L${bottom.join("L")}Z`} />`;
  }

  render() {
    // An octave on 14 half columns: white key w spans 2w+1..2w+2, the black key after it straddles 2w+2..2w+3
    // (`white` counts the white keys already placed)
    let white = 0;
    const keys = KEYS.map((k) => {
      const octave = k.index < 12 ? 0 : 1;
      if (k.index === 12) white = 0;
      const col = k.black ? 2 * white : 2 * white + 1;
      if (!k.black) white++;
      const row = k.black ? 1 : 2;
      const place = `--wide: ${row} / ${col + 14 * octave} / auto / span 2; --narrow: ${row + 2 * octave} / ${col} / auto / span 2`;
      const t = this.tiles[k.index];
      if (!t) return nothing;
      const classes = [
        !t.filled ? "empty" : "",
        this.lit.has(k.index) ? "lit" : "",
        this.over === k.index ? "over" : "",
      ];
      return html`<li class="${k.black ? "black" : "white"} ${octave ? "second" : ""}" style=${place}>
        <button
          class=${classes.join(" ")}
          aria-label=${t.title}
          aria-pressed=${this.selected === k.index ? "true" : "false"}
          @pointerdown=${(e: PointerEvent) => this.#down(k.index, e)}
          @pointerup=${() => this.#up(k.index)}
          @pointercancel=${() => this.#up(k.index)}
          @lostpointercapture=${() => this.#up(k.index)}
          @keydown=${(e: KeyboardEvent) => this.#keydown(k.index, e)}
          @keyup=${() => this.#up(k.index)}
          @dragover=${(e: DragEvent) => this.#dragOver(k.index, e)}
          @dragleave=${() => {
            if (this.over === k.index) this.over = -1;
          }}
          @drop=${(e: DragEvent) => this.#drop(k.index, e)}
        >
          <span class="n" aria-hidden="true">${t.label}</span>
          ${
            t.peaks
              ? html`<svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">${this.#outline(t.peaks)}</svg>`
              : html`<span></span>`
          }
          <span class="marks" aria-hidden="true">${t.marks.join(" ")}</span>
        </button>
      </li>`;
    });
    return html`<ol aria-label=${this.label}>${keys}</ol>`;
  }
}

customElements.define("oz-sample-keys", OzSampleKeys);

declare global {
  interface HTMLElementTagNameMap {
    "oz-sample-keys": OzSampleKeys;
  }
}
