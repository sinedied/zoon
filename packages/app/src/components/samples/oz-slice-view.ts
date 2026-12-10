import {
  DRUM_KEY_COUNT,
  type DrumKey,
  detectTransients,
  equalSlices,
  OPZ_SAMPLE_RATE,
  type SampleSource,
  VOLUME_UNITY,
} from "@zoon/core";
import { css, html, LitElement, nothing } from "lit";
import { audition } from "../../audio/sample-audition.ts";
import { samples } from "../../state/samples.ts";
import { base } from "../../styles/shared.ts";
import { dialStyles } from "./dial-styles.ts";
import "./oz-knob.ts";
import type { OzWaveform, WaveMarker } from "./oz-waveform.ts";
import "./oz-waveform.ts";
import { nearestZeroCrossing } from "./wave.ts";

type SliceMode = "equal" | "transients" | "manual";
const MODES: SliceMode[] = ["equal", "transients", "manual"];
const isBlack = (i: number) => [1, 3, 5, 8, 10].includes(i % 12);
/** Slices closer than this (5 ms) are one. */
const MIN_GAP = Math.round(0.005 * OPZ_SAMPLE_RATE);

/**
 * The slice view, in the editor's place: a key's whole sound with its slices numbered on it, cut in equal parts,
 * at its hits (transients, with a sensitivity) or by hand (click adds a slice, drag moves it, double-click removes
 * it: any of these on equal or transient slices goes on from them by hand). Under the wave a pad per slice, the key
 * it lands on, plays it. The knobs pick how many slices or how sensitive, and the first key. **slice onto n keys**
 * puts slice n on key from + n, all of them sharing the sound, and fires `sliced`.
 */
export class OzSliceView extends LitElement {
  static properties = {
    src: { attribute: false },
    from: { type: Number },
    keys: { attribute: false },
    mode: { state: true },
    count: { state: true },
    sensitivity: { state: true },
    manual: { state: true },
    first: { state: true },
  };
  declare src: SampleSource | null;
  /** The key the editor shows: where slicing starts by default. */
  declare from: number;
  declare keys: readonly (DrumKey | null)[];
  declare mode: SliceMode;
  declare count: number;
  declare sensitivity: number;
  /** Slices placed by hand, in the order they were made (their numbers come from where they are). */
  declare manual: number[];
  /** The first key slices land on, 0..23. */
  declare first: number;

  #transients: { pcm: Int16Array; sensitivity: number; points: number[] } | null = null;
  #frame = 0;
  #voice: string | null = null;

  static styles = [
    base,
    dialStyles,
    css`
      :host {
        display: grid;
        gap: var(--s5);
      }
      .pads {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s1);
        min-height: 30px;
      }
      .pad {
        flex: none;
        width: 30px;
        height: 30px;
        padding: 0;
        border: 0;
        border-radius: 50%;
        font: inherit;
        font-stretch: 75%;
        font-weight: 700;
        font-size: var(--text-xs);
        cursor: pointer;
        touch-action: manipulation;
      }
      .pad.w {
        background: #dcdddf;
        color: #111214;
        box-shadow: inset 0 0 0 1px var(--rule);
      }
      .pad.b {
        background: #3a3b3f;
        color: #f4f4f3;
      }
      .pad:active {
        transform: translateY(1px);
      }
      .hint.left {
        text-align: left;
      }
    `,
  ];

  constructor() {
    super();
    this.src = null;
    this.from = 0;
    this.keys = [];
    this.mode = "equal";
    this.count = 8;
    this.sensitivity = 50;
    this.manual = [];
    this.first = -1;
  }

  connectedCallback(): void {
    super.connectedCallback();
    audition.addEventListener("play", this.#watch);
  }

  disconnectedCallback(): void {
    audition.removeEventListener("play", this.#watch);
    cancelAnimationFrame(this.#frame);
    super.disconnectedCallback();
  }

  willUpdate(changed: Map<string, unknown>): void {
    if (changed.has("from") || this.first < 0) this.first = this.from;
    if (changed.has("src")) this.manual = [];
  }

  get #length(): number {
    return this.src?.pcm.length ?? 0;
  }

  /** Every slice's start in the sound, in order. */
  #points(): number[] {
    const pcm = this.src?.pcm;
    if (!pcm?.length) return [];
    if (this.mode === "equal") return equalSlices(0, pcm.length, this.count);
    if (this.mode === "transients") {
      const t = this.#transients;
      if (t?.pcm === pcm && t.sensitivity === this.sensitivity) return t.points;
      const points = detectTransients(pcm, 0, pcm.length, this.sensitivity / 100);
      this.#transients = { pcm, sensitivity: this.sensitivity, points };
      return points;
    }
    return [...this.manual].sort((a, b) => a - b);
  }

  /** How many slices fit from the first key to the last. */
  #fits(points: number[]): number {
    return Math.min(points.length, DRUM_KEY_COUNT - this.first);
  }

  /** Go on by hand from the slices shown. */
  #toManual(): void {
    if (this.mode === "manual") return;
    this.manual = this.#points().slice();
    this.mode = "manual";
  }

  #snap(frame: number): number {
    const pcm = this.src?.pcm;
    return pcm ? nearestZeroCrossing(pcm, Math.round(Math.max(0, Math.min(this.#length - 1, frame)))) : frame;
  }

  #move = (e: CustomEvent<{ id: string; frame: number }>) => {
    const i = Number(e.detail.id.slice(1));
    this.#toManual();
    if (!(i in this.manual)) return;
    const next = this.manual.slice();
    next[i] = Math.min(this.#length - 1, e.detail.frame);
    this.manual = next;
  };

  #add = (e: CustomEvent<{ frame: number }>) => {
    this.#toManual();
    const at = this.#snap(e.detail.frame);
    if (this.manual.some((p) => Math.abs(p - at) < MIN_GAP)) return;
    this.manual = [...this.manual, at];
  };

  #remove = (e: CustomEvent<{ id: string }>) => {
    const i = Number(e.detail.id.slice(1));
    this.#toManual();
    this.manual = this.manual.filter((_, j) => j !== i);
  };

  #play(e: PointerEvent | KeyboardEvent, start: number, end: number, id: string): void {
    if ("button" in e && e.button > 0) return;
    if (e instanceof KeyboardEvent && ((e.key !== "Enter" && e.key !== " ") || e.repeat)) return;
    e.preventDefault();
    if (!this.src) return;
    this.#voice = id;
    audition.playDrum(id, {
      pcm: this.src.pcm,
      start,
      end,
      pitch: 0,
      volume: VOLUME_UNITY,
      playmode: "trigger",
      reverse: false,
    });
  }

  /** While a slice sounds, its playhead on the wave. */
  #watch = (): void => {
    cancelAnimationFrame(this.#frame);
    const tick = () => {
      const wave = this.renderRoot.querySelector<OzWaveform>("oz-waveform");
      wave?.setPlayhead(this.#voice ? audition.positionOf(this.#voice) : null);
      if (audition.playing.length) this.#frame = requestAnimationFrame(tick);
    };
    this.#frame = requestAnimationFrame(tick);
  };

  #slice(points: number[]): void {
    if (!this.src || !points.length) return;
    samples.slice(this.src, this.first, points.slice(0, this.#fits(points)));
    this.dispatchEvent(new CustomEvent("sliced", { bubbles: true, composed: true }));
  }

  #knob(points: number[]) {
    if (this.mode === "equal")
      return html`<div class="dial"><oz-knob
        colour="green"
        label="slices"
        .value=${this.count}
        .min=${2}
        .max=${DRUM_KEY_COUNT}
        .step=${1}
        .fine=${1}
        .reset=${8}
        @value=${(e: CustomEvent<number>) => (this.count = Math.round(e.detail))}
      ></oz-knob></div>`;
    if (this.mode === "transients")
      return html`<div class="dial">
        <oz-knob
          colour="green"
          label="sensitivity"
          .value=${this.sensitivity}
          .min=${0}
          .max=${100}
          .step=${1}
          .fine=${1}
          .reset=${50}
          .format=${(v: number) => `${Math.round(v)} %`}
          @value=${(e: CustomEvent<number>) => (this.sensitivity = Math.round(e.detail))}
        ></oz-knob>
        <span class="hint">${points.length} found</span>
      </div>`;
    return html`<div class="dial" aria-hidden="true">
      <svg class="unused" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" /></svg>
    </div>`;
  }

  render() {
    const src = this.src;
    if (!src) return nothing;
    const points = this.#points();
    const n = this.#fits(points);
    const length = this.#length;
    const ends = points.map((_, i) => points[i + 1] ?? length);
    const order = this.mode === "manual" ? this.manual : points;
    const sorted = [...order].sort((a, b) => a - b);
    const markers: WaveMarker[] = order.map((frame, i) => {
      const rank = sorted.indexOf(frame);
      return {
        id: `s${i}`,
        frame,
        colour: "ink",
        flag: "none",
        label: rank < n ? String(rank + 1) : undefined,
        dashed: rank >= n,
      };
    });
    const last = this.first + n;
    const replaced = this.keys.slice(this.first, last).filter(Boolean).length;
    const unused = html`<div class="dial" aria-hidden="true">
      <svg class="unused" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" /></svg>
    </div>`;
    return html`<oz-waveform
        .pcm=${src.pcm}
        .markers=${markers}
        fitKey=${`slice:${src.id}`}
        label="${src.name}: ${n} slices"
        @marker-move=${this.#move}
        @marker-dblclick=${this.#remove}
        @wave-press=${this.#add}
        ><span class="pages" slot="bar" role="tablist" aria-label="slicing">
          ${MODES.map(
            (m) =>
              html`<button
                role="tab"
                aria-selected=${this.mode === m ? "true" : "false"}
                @click=${() => {
                  if (m === "manual") this.#toManual();
                  else this.mode = m;
                }}
              >
                ${m}
              </button>`,
          )}
        </span></oz-waveform
      >
      <div class="pads" role="group" aria-label="slices: press one to hear it">
        ${points.slice(0, n).map((p, i) => {
          const key = this.first + i;
          const id = `slice:${i}`;
          return html`<button
            class="pad ${isBlack(key) ? "b" : "w"}"
            title="slice ${i + 1}, onto key ${key + 1}"
            @pointerdown=${(e: PointerEvent) => this.#play(e, p, ends[i]!, id)}
            @keydown=${(e: KeyboardEvent) => this.#play(e, p, ends[i]!, id)}
            @pointerup=${() => audition.release(id)}
          >
            ${String(key + 1).padStart(2, "0")}
          </button>`;
        })}
      </div>
      ${
        this.mode === "manual"
          ? html`<span class="hint left">click the wave to add a slice, drag one to move it, double-click it to remove it</span>`
          : nothing
      }
      <div class="dials">
        ${this.#knob(points)}
        <div class="dial">
          <oz-knob
            colour="blue"
            label="onto key"
            .value=${this.first + 1}
            .min=${1}
            .max=${DRUM_KEY_COUNT}
            .step=${1}
            .fine=${1}
            .reset=${this.from + 1}
            @value=${(e: CustomEvent<number>) => (this.first = Math.round(e.detail) - 1)}
          ></oz-knob>
          <span class="hint">${n > 1 ? `keys ${this.first + 1}–${last}` : n ? `key ${this.first + 1}` : "no slices"}</span>
        </div>
        ${unused} ${unused}
        <div class="side">
          <button class="btn primary" ?disabled=${!n} @click=${() => this.#slice(points)}>
            slice onto ${n} ${n === 1 ? "key" : "keys"}
          </button>
          ${replaced ? html`<span class="hint">replaces ${replaced} ${replaced === 1 ? "sound" : "sounds"}</span>` : nothing}
        </div>
      </div>`;
  }
}

customElements.define("oz-slice-view", OzSliceView);

declare global {
  interface HTMLElementTagNameMap {
    "oz-slice-view": OzSliceView;
  }
}
