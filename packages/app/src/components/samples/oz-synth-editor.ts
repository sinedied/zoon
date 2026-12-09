import {
  baseFreqNote,
  baseFreqOf,
  OPZ_SAMPLE_RATE,
  SYNTH_MAX_FRAMES,
  type SynthSample,
  synthLoops,
  volumeDb,
  volumeFromDb,
} from "@zoon/core";
import { clampOctave, KEYBOARD, KEYS, keyNote, noteName } from "@zoon/core/play/keys.ts";
import { css, html, LitElement, nothing } from "lit";
import { audition } from "../../audio/sample-audition.ts";
import { pickFiles } from "../../services/files.ts";
import { samples } from "../../state/samples.ts";
import { StoreController } from "../../state/store.ts";
import { base } from "../../styles/shared.ts";
import { SOUND_FILES } from "./oz-drum-editor.ts";
import { type KeyTile, peaksOf } from "./oz-sample-keys.ts";
import type { WaveMarker } from "./oz-waveform.ts";
import "./oz-dial-field.ts";
import "./oz-sample-keys.ts";
import "./oz-waveform.ts";
import { editorStyles, holdToPlay, segmented } from "./editor-styles.ts";

const seconds = (frames: number) => frames / OPZ_SAMPLE_RATE;
const voice = (index: number | "root") => `synth:${index}`;
/** The note the OP-Z plays a synth sample unchanged at when its pitch is 0: C4. */
const ROOT = 60;

/** A root frequency as a note name and cents: "A3 +12c". */
export function rootName(freq: number): string {
  const note = baseFreqNote(freq);
  const n = Math.round(note);
  const cents = Math.round((note - n) * 100);
  return cents ? `${noteName(n)} ${cents > 0 ? "+" : ""}${cents}c` : noteName(n);
}

/**
 * Synth mode: the list of synth samples, the selected one's waveform with start and end (green, blue) and its loop
 * (dashed), the sampler's pages (start, end, pitch, gain; loop in, loop out, direction), and the 24 keys to play it
 * chromatically, an octave at a time (− and +, or Z and X).
 */
export class OzSynthEditor extends LitElement {
  static properties = {
    lit: { state: true },
    snap: { state: true },
    octave: { state: true },
    over: { state: true },
  };
  declare lit: ReadonlySet<number>;
  declare snap: boolean;
  declare octave: number;
  /** Files are dragged over the list. */
  declare over: boolean;

  #state = new StoreController(this, samples.store);
  #frame = 0;
  #outlines = new Map<string, number[]>();

  static styles = [
    base,
    editorStyles,
    css`
      .split {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: var(--s5);
        align-items: start;
      }
      @media (min-width: 900px) {
        .split {
          grid-template-columns: 260px minmax(0, 1fr);
          gap: var(--s6);
        }
      }
      .list {
        display: grid;
        gap: var(--s2);
        align-content: start;
      }
      .list ol {
        list-style: none;
        margin: 0;
        padding: 0;
        border-top: 1px solid var(--rule);
      }
      .list.over ol {
        outline: 2px dashed var(--blue-fill);
        outline-offset: 2px;
      }
      .list li button {
        display: grid;
        grid-template-columns: 44px minmax(0, 1fr) auto;
        align-items: center;
        gap: var(--s2);
        width: 100%;
        min-height: var(--tap);
        padding: 0 var(--s2);
        border: 0;
        border-bottom: 1px solid var(--rule);
        background: transparent;
        color: var(--ink);
        text-align: left;
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
      }
      .list li button:hover {
        background: var(--surface-2);
      }
      .list li button[aria-current="true"] {
        background: var(--key);
        color: var(--key-ink);
        border-bottom-color: var(--key);
      }
      .list svg {
        width: 44px;
        height: 22px;
      }
      .list svg path {
        fill: currentColor;
        opacity: 0.8;
      }
      .list .name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: var(--text-sm);
        font-weight: 600;
      }
      .list .len {
        font-size: var(--text-xs);
        opacity: 0.75;
      }
      .rename {
        min-height: 36px;
        width: min(100%, 28ch);
        padding: 0 var(--s2);
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink);
        font: inherit;
        font-weight: 700;
        font-stretch: 87.5%;
        font-size: var(--text-lg);
      }
      .play {
        display: grid;
        gap: var(--s3);
      }
      .play .hint {
        margin: 0;
      }
      .octave {
        display: flex;
        align-items: center;
        gap: var(--s2);
      }
      .octave .btn {
        width: 36px;
        padding: 0;
      }
    `,
  ];

  constructor() {
    super();
    this.lit = new Set();
    this.snap = true;
    this.octave = 0;
    this.over = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    addEventListener("keydown", this.#keydown);
    addEventListener("keyup", this.#keyup);
  }

  disconnectedCallback(): void {
    removeEventListener("keydown", this.#keydown);
    removeEventListener("keyup", this.#keyup);
    cancelAnimationFrame(this.#frame);
    audition.stopAll();
    super.disconnectedCallback();
  }

  #typing(e: KeyboardEvent): boolean {
    const el = e.composedPath()[0] as HTMLElement | undefined;
    return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
  }

  #keydown = (e: KeyboardEvent) => {
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || this.#typing(e)) return;
    if (e.code === "KeyZ" || e.code === "KeyX") {
      this.octave = clampOctave(this.octave + (e.code === "KeyZ" ? -1 : 1));
      e.preventDefault();
      return;
    }
    const k = KEYBOARD[e.code];
    if (k === undefined) return;
    e.preventDefault();
    this.#play(k);
  };

  #keyup = (e: KeyboardEvent) => {
    const k = KEYBOARD[e.code];
    if (k !== undefined) audition.release(voice(k));
  };

  /** Play a key at the octave shown, or the sample at its root ("root": the play button). */
  #play(index: number | "root"): void {
    const s = samples.selectedSynth;
    if (!s) return;
    audition.playSynth(voice(index), s, index === "root" ? ROOT : keyNote(index, this.octave));
    this.#watch(voice(index));
  }

  #watch(id: string): void {
    cancelAnimationFrame(this.#frame);
    let last = id;
    const tick = () => {
      const playing = audition.playing;
      const lit = new Set(playing.map((v) => Number(v.slice(6))).filter(Number.isInteger));
      if (lit.size !== this.lit.size || [...lit].some((i) => !this.lit.has(i))) this.lit = lit;
      if (playing.length && !playing.includes(last)) last = playing.at(-1)!;
      this.renderRoot.querySelector("oz-waveform")?.setPlayhead(audition.position(last));
      if (playing.length) this.#frame = requestAnimationFrame(tick);
    };
    this.#frame = requestAnimationFrame(tick);
  }

  #outline(s: SynthSample): number[] {
    const id = `${s.id}:${s.start}:${s.end}`;
    let p = this.#outlines.get(id);
    if (!p) {
      if (this.#outlines.size > 100) this.#outlines.clear();
      p = peaksOf(s.pcm, s.start, s.end, 16);
      this.#outlines.set(id, p);
    }
    return p;
  }

  #list(list: SynthSample[], selected: string | null) {
    return html`<section
      class="list ${this.over ? "over" : ""}"
      aria-label="synth samples"
      @dragover=${(e: DragEvent) => {
        if (!e.dataTransfer?.types.includes("Files")) return;
        e.preventDefault();
        e.stopPropagation();
        this.over = true;
      }}
      @dragleave=${() => (this.over = false)}
      @drop=${(e: DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        this.over = false;
        const files = [...(e.dataTransfer?.files ?? [])];
        if (files.length) void samples.addSynths(files);
      }}
    >
      <ol>
        ${list.map((s) => {
          const p = this.#outline(s);
          const top = p.map((v, i) => `${((i + 0.5) / p.length) * 44},${11 - Math.max(0.5, v * 10)}`);
          const bottom = p.map((v, i) => `${((i + 0.5) / p.length) * 44},${11 + Math.max(0.5, v * 10)}`).reverse();
          return html`<li>
            <button aria-current=${s.id === selected ? "true" : "false"} @click=${() => samples.selectSynth(s.id)}>
              <svg viewBox="0 0 44 22" aria-hidden="true"><path d="M${top.join("L")}L${bottom.join("L")}Z" /></svg>
              <span class="name">${s.name}</span>
              <span class="len">${seconds(s.end - s.start).toFixed(2)} s</span>
            </button>
          </li>`;
        })}
      </ol>
      <div class="actions">
        <button
          class="btn small"
          @click=${async () => {
            const files = await pickFiles(SOUND_FILES);
            if (files.length) await samples.addSynths(files);
          }}
        >add sounds</button>
      </div>
    </section>`;
  }

  #marker = (e: CustomEvent<{ id: string; frame: number }>) => {
    const { id, frame } = e.detail;
    const key = id === "start" ? "start" : id === "end" ? "end" : id === "in" ? "loopIn" : "loopOut";
    samples.updateSynth({ [key]: frame });
  };

  #tiles(): KeyTile[] {
    return KEYS.map((k) => {
      const note = keyNote(k.index, this.octave);
      return { label: noteName(note), filled: true, peaks: null, marks: [], title: `play ${noteName(note)}` };
    });
  }

  #editor(s: SynthSample) {
    const loops = synthLoops(s);
    const markers: WaveMarker[] = [
      { id: "start", frame: s.start, colour: "green", flag: "right" },
      { id: "end", frame: s.end, colour: "blue", flag: "left" },
    ];
    if (loops) {
      markers.push(
        { id: "in", frame: s.loopIn, colour: "green", flag: "right", dashed: true },
        { id: "out", frame: s.loopOut, colour: "blue", flag: "left", dashed: true },
      );
    }
    const length = seconds(s.pcm.length);
    const sec = (v: number) => Math.round(v * OPZ_SAMPLE_RATE);
    const hold = holdToPlay(
      () => this.#play("root"),
      () => audition.release(voice("root")),
    );
    return html`<section class="editor" aria-label="synth sample">
      <header class="head">
        <div class="title">
          <input
            class="rename"
            aria-label="sample name"
            maxlength="40"
            .value=${s.name}
            @change=${(e: Event) => samples.updateSynth({ name: (e.target as HTMLInputElement).value.trim() || "sample" })}
          />
          <p class="source">
            <span class="label">plays ${seconds(s.end - s.start).toFixed(3)} s of ${length.toFixed(2)} s</span>
          </p>
        </div>
        <div class="actions">
          <button
            class="btn small primary"
            @pointerdown=${hold.down}
            @pointerup=${hold.up}
            @pointercancel=${hold.up}
            @keydown=${hold.key}
            @keyup=${hold.key}
          >play</button>
          <button class="btn small danger" @click=${() => samples.removeSynth(s.id)}>remove</button>
        </div>
      </header>
      <oz-waveform
        .pcm=${s.pcm}
        .markers=${markers}
        .region=${[s.start, s.end] as [number, number]}
        .loop=${loops ? ([s.loopIn, s.loopOut] as [number, number]) : null}
        .snap=${this.snap}
        fitKey=${s.id}
        label="${s.name}: plays ${seconds(s.start).toFixed(3)} to ${seconds(s.end).toFixed(3)} s${loops ? ", looping" : ""}"
        @marker-move=${this.#marker}
      ></oz-waveform>
      <label class="switch snap">
        <input type="checkbox" role="switch" .checked=${this.snap} @change=${(e: Event) => (this.snap = (e.target as HTMLInputElement).checked)} />
        snap to zero crossings (hold alt to skip)
      </label>
      <div class="pages">
        <section class="page" aria-label="sampler dials">
          <h3 class="label">dials</h3>
          <oz-dial-field colour="green" label="start" unit="s" .value=${seconds(s.start)} .min=${0} .max=${length} .step=${0.01} .fine=${0.001} .digits=${3}
            @change=${(e: CustomEvent<number>) => samples.updateSynth({ start: sec(e.detail) })}></oz-dial-field>
          <oz-dial-field colour="blue" label="end" unit="s" .value=${seconds(s.end)} .min=${0} .max=${Math.min(length, seconds(s.start + SYNTH_MAX_FRAMES))} .step=${0.01} .fine=${0.001} .digits=${3}
            @change=${(e: CustomEvent<number>) => samples.updateSynth({ end: sec(e.detail) })}></oz-dial-field>
          <oz-dial-field colour="yellow" label="pitch" unit="st" signed hint="root ${rootName(s.baseFreq)}" .value=${ROOT - baseFreqNote(s.baseFreq)} .min=${-48} .max=${48} .step=${1} .fine=${0.01} .digits=${2}
            @change=${(e: CustomEvent<number>) => samples.updateSynth({ baseFreq: baseFreqOf(ROOT - Math.round(e.detail * 100) / 100) })}></oz-dial-field>
          <oz-dial-field colour="red" label="gain" unit="dB" signed .value=${volumeDb(s.volume)} .min=${-60} .max=${24} .step=${1} .fine=${0.1} .digits=${1}
            @change=${(e: CustomEvent<number>) => samples.updateSynth({ volume: e.detail <= -60 ? 0 : volumeFromDb(e.detail) })}></oz-dial-field>
        </section>
        <section class="page" aria-label="with shift">
          <h3 class="label">with shift</h3>
          <label class="switch">
            <input type="checkbox" role="switch" .checked=${loops} @change=${(e: Event) => samples.setSynthLoop((e.target as HTMLInputElement).checked)} />
            loop while the key is held
          </label>
          <oz-dial-field colour="green" label="loop in" unit="s" ?disabled=${!loops} .value=${seconds(s.loopIn)} .min=${seconds(s.start)} .max=${seconds(s.end)} .step=${0.01} .fine=${0.001} .digits=${3}
            @change=${(e: CustomEvent<number>) => samples.updateSynth({ loopIn: sec(e.detail) })}></oz-dial-field>
          <oz-dial-field colour="blue" label="loop out" unit="s" ?disabled=${!loops} .value=${seconds(s.loopOut)} .min=${seconds(s.start)} .max=${seconds(s.end)} .step=${0.01} .fine=${0.001} .digits=${3}
            @change=${(e: CustomEvent<number>) => samples.updateSynth({ loopOut: sec(e.detail) })}></oz-dial-field>
          <div class="choice">
            <span class="name"><b>direction</b></span>
            ${segmented(
              "direction",
              [
                ["forward", "forward"],
                ["reverse", "reverse"],
              ],
              s.reverse ? "reverse" : "forward",
              (v) => samples.updateSynth({ reverse: v === "reverse" }),
            )}
          </div>
          <p class="note">The OP-Z loops only while loop out sits before the end, and lets go of the loop when the key is released.</p>
        </section>
      </div>
      <div class="play">
        <div class="head">
          <h3 class="label">play it</h3>
          <div class="octave">
            <button class="btn quiet small" aria-label="octave down" ?disabled=${this.octave <= -4} @click=${() => (this.octave = clampOctave(this.octave - 1))}>−</button>
            <span class="label">octave ${this.octave > 0 ? "+" : ""}${this.octave}</span>
            <button class="btn quiet small" aria-label="octave up" ?disabled=${this.octave >= 4} @click=${() => (this.octave = clampOctave(this.octave + 1))}>+</button>
          </div>
        </div>
        <oz-sample-keys
          .tiles=${this.#tiles()}
          .selected=${-1}
          .lit=${this.lit}
          label="keys to play the sample"
          @key-press=${(e: CustomEvent<{ index: number }>) => this.#play(e.detail.index)}
          @key-release=${(e: CustomEvent<{ index: number }>) => audition.release(voice(e.detail.index))}
        ></oz-sample-keys>
        <p class="hint label">computer keys a w s e d… play · z and x change the octave</p>
      </div>
    </section>`;
  }

  render() {
    const st = this.#state.value;
    const s = samples.selectedSynth;
    if (!st.synths.length) {
      return html`<div class="empty">
        <p>Add sounds to make OP-Z synth samples: each one plays up to 6 s, pitched over the keyboard, with an optional loop.</p>
        <button
          class="btn primary"
          @click=${async () => {
            const files = await pickFiles(SOUND_FILES);
            if (files.length) await samples.addSynths(files);
          }}
        >add sounds</button>
      </div>`;
    }
    return html`<div class="split">${this.#list(st.synths, st.synth)} ${s ? this.#editor(s) : nothing}</div>`;
  }
}

customElements.define("oz-synth-editor", OzSynthEditor);
