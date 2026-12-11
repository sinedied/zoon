import {
  BITS_MIN,
  baseFreqNote,
  baseFreqOf,
  CROSSFADE_MAX,
  crossfadeFrames,
  keyName,
  keyPitchMin,
  type LoFi,
  lofiFactor,
  lofiFitsRoot,
  lofiSemitones,
  OPZ_SAMPLE_RATE,
  type PlayMode,
  type ProcessSettings,
  pitchCents,
  pitchFromCents,
  processOf,
  RATE_MIN,
  SYNTH_MAX_FRAMES,
  synthLoops,
  volumeDb,
  volumeFromDb,
} from "@zoon/core";
import { noteName } from "@zoon/core/play/keys.ts";
import { css, html, LitElement, nothing } from "lit";
import { audition } from "../../audio/sample-audition.ts";
import { heardKey, heardSynth, previewKey, previewSynth } from "../../audio/sample-heard.ts";
import { samples } from "../../state/samples.ts";
import { StoreController } from "../../state/store.ts";
import { base } from "../../styles/shared.ts";
import { sampleIcons } from "../icons.ts";
import { dialStyles } from "./dial-styles.ts";
import { lofiMark, lofiMarkStyles } from "./lofi-mark.ts";
import "../oz-sheet.ts";
import "./oz-knob.ts";
import { formatDb, formatRoot, formatSemitones, parseRoot, ROOT_NOTE } from "./oz-sample-list.ts";
import "./oz-slice-view.ts";
import type { WaveCrossfade, WaveMarker } from "./oz-waveform.ts";
import "./oz-waveform.ts";

const RATE = OPZ_SAMPLE_RATE;
const secs = (frames: number) => frames / RATE;
const formatSecs = (v: number) => `${v.toFixed(3)} s`;
const isBlack = (i: number) => [1, 3, 5, 8, 10].includes(i % 12);
const ms = (frames: number) => (frames * 1000) / RATE;
const formatMs = (v: number) => (v <= 0 ? "off" : v < 10 ? `${v.toFixed(1)} ms` : `${Math.round(v)} ms`);
const formatPercent = (v: number) => (v <= 0 ? "off" : `${Math.round(v)} %`);
const LOFI: LoFi[] = ["off", "x2", "x4", "x8"];
/** Lo-fi's mode and what the OP-Z must do to play it at pitch: a drum key's pitch down, a synth sample's root up. */
const lofiFormat = (drum: boolean) => (v: number) => {
  const lofi = LOFI[Math.round(v)] ?? "off";
  if (lofi === "off") return "off";
  const semis = lofiSemitones(lofi);
  return `${lofi.toUpperCase()} (${drum ? `−${semis} st` : `root +${semis}`})`;
};
const parseLofi = (text: string) => {
  const t = text.trim().toLowerCase();
  const i = LOFI.findIndex((l) => t.startsWith(l));
  return i < 0 ? null : i;
};
/** The highest root a lo-fi mode can take (C8 played that much lower): C7, C6, C5. */
const lofiRootMax = (lofi: LoFi) => noteName(108 - lofiSemitones(lofi));
/** The bit reducer turns up the effect: 0 is off (16 bits), its end 2 bits. */
const BITS_DOWN = 16 - BITS_MIN;
const formatBits = (v: number) => (v <= 0 ? "off" : `${16 - Math.round(v)} bits`);
const parseBits = (t: string) => {
  if (/^\s*off/i.test(t)) return 0;
  const n = Number.parseFloat(t);
  return Number.isFinite(n) ? 16 - Math.max(BITS_MIN, Math.min(16, Math.round(n))) : null;
};
/** The rate reducer turns up the effect, in octaves down from 44.1 kHz to 1 kHz, so the crunchy low rates get room. */
const RATE_OCTAVES = Math.log2(RATE / RATE_MIN);
const rateOf = (v: number) => Math.round(RATE / 2 ** v);
const rateKnob = (rate: number) => Math.log2(RATE / rate);
const formatRate = (v: number) => {
  const hz = rateOf(v);
  return hz >= RATE ? "off" : hz >= 10000 ? `${Math.round(hz / 1000)}k` : `${(hz / 1000).toFixed(1)}k`;
};
const parseRate = (t: string) => {
  if (/^\s*off/i.test(t)) return 0;
  const m = /^\s*([\d.,]+)\s*(k)?/i.exec(t);
  if (!m) return null;
  const hz = Number.parseFloat(m[1]!.replace(",", ".")) * (m[2] || Number.parseFloat(m[1]!) < 100 ? 1000 : 1);
  return Number.isFinite(hz) ? rateKnob(Math.max(RATE_MIN, Math.min(RATE, hz))) : null;
};
/** A frequency as its nearest note: 440 → A4. */
const noteOf = (freq: number) => noteName(Math.round(69 + 12 * Math.log2(freq / 440)));

/** The editor's pages, as the OP-Z's knobs: what a sound plays, its shape (fades, crossfade), its color. */
type Page = "play" | "shape" | "color";
const PAGES: Page[] = ["play", "shape", "color"];
/** The page kept from key to key and from one opening to the next. */
let lastPage: Page = "play";

/** What the sheet shows: one drum key or one synth sample, as the same few numbers. */
interface Target {
  id: string;
  label: string;
  name: string;
  keyClass: string;
  pcm: Int16Array;
  start: number;
  end: number;
  maxEnd: number;
  loop: [number, number] | null;
  reverse: boolean;
  volume: number;
  proc: ProcessSettings;
}

/**
 * The editor: one row at full size, in a sheet. Its play key, name (double-click to rename) and length, ‹ › to the
 * previous or next row. The waveform as the editor draws it (zoom, the whole sound under it), its pages under it, then
 * the page's four knobs in the OP-Z's colours and its switches beside them:
 * - play: start, end, pitch or root (the key it sounds under it), gain, the play mode (or loop) and the direction
 * - shape: fade in, fade out, the loop's crossfade (synths), normalize, trim silence
 * - color: compress, the bit reducer, the rate reducer, lo-fi
 * Every change is live and kept as a setting: the sound itself is never changed. A drum key's **slice** opens the
 * slice view in its place.
 */
export class OzSampleSheet extends LitElement {
  static properties = { renaming: { state: true }, page: { state: true }, slicing: { state: true } };
  declare renaming: boolean;
  declare page: Page;
  declare slicing: boolean;

  #state = new StoreController(this, samples.store);
  #frame = 0;
  #voice: string | null = null;
  /** The key the shown stretch sounds, found a moment after it stops changing (it takes a few ms). */
  #pitch: { at: string; pcm: Int16Array; freq: number | null } | null = null;
  #pitchTimer = 0;

  static styles = [
    base,
    dialStyles,
    lofiMarkStyles,
    css`
      .head {
        display: flex;
        align-items: center;
        gap: var(--s3);
        min-width: 0;
      }
      .head h2 {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: var(--text-xl);
        cursor: text;
      }
      .head h2.fixed {
        cursor: default;
      }
      .head .len {
        flex: none;
      }
      .rename {
        min-width: 0;
        width: min(100%, 24ch);
        padding: 0 2px;
        border: 0;
        border-bottom: 1px solid var(--rule-strong);
        background: transparent;
        color: var(--ink);
        font: inherit;
        font-stretch: 87.5%;
        font-weight: 700;
        font-size: var(--text-xl);
      }
      .rename:focus {
        outline: none;
      }
      .key {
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
      .key.w {
        background: #dcdddf;
        color: #111214;
        box-shadow: inset 0 0 0 1px var(--rule);
      }
      .key.b {
        background: #3a3b3f;
        color: #f4f4f3;
      }
      .key.n {
        background: transparent;
        color: var(--ink-3);
        box-shadow: inset 0 0 0 1px var(--rule);
      }
      .key:active {
        transform: translateY(1px);
      }
      .tools {
        display: flex;
        align-items: center;
        gap: 2px;
      }
      .save {
        margin-right: var(--s2);
      }
      .ico {
        display: grid;
        place-items: center;
        width: 36px;
        height: 36px;
        padding: 0;
        border: 0;
        border-radius: var(--radius-key);
        background: transparent;
        color: var(--ink-3);
        cursor: pointer;
        transition:
          background var(--t-fast) var(--ease-out),
          color var(--t-fast) var(--ease-out);
      }
      .ico:disabled {
        color: var(--ink-3);
        opacity: 0.35;
        cursor: default;
      }
      .ico:hover:not(:disabled) {
        background: var(--surface-2);
        color: var(--ink);
      }
      .ico[aria-checked="true"],
      .ico[aria-pressed="true"] {
        background: var(--key);
        color: var(--key-ink);
      }
      .ico svg {
        width: 18px;
        height: 18px;
      }
      .body {
        display: grid;
        gap: var(--s5);
      }
      .stack {
        display: grid;
        gap: var(--s3);
      }
      .choice {
        display: grid;
        grid-template-columns: 64px auto;
        align-items: center;
        gap: var(--s2);
      }
      .choice span:last-child {
        display: flex;
        gap: var(--s1);
      }
      @media (max-width: 719px) {
        .stack {
          grid-column: 1 / -1;
          justify-self: center;
        }
      }
      /* a phone: the length under the name, so the name keeps some room beside the tools */
      @media (max-width: 599px) {
        .head {
          display: grid;
          grid-template-columns: auto minmax(0, 1fr);
          column-gap: var(--s2);
        }
        .head .key {
          grid-row: span 2;
        }
        .head h2,
        .rename {
          font-size: var(--text-lg);
        }
        .head .len {
          justify-self: start;
        }
      }
    `,
  ];

  constructor() {
    super();
    this.renaming = false;
    this.page = lastPage;
    this.slicing = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    addEventListener("keydown", this.#space);
    addEventListener("keyup", this.#spaceUp);
    audition.addEventListener("play", this.#watch);
  }

  disconnectedCallback(): void {
    audition.removeEventListener("play", this.#watch);
    cancelAnimationFrame(this.#frame);
    clearTimeout(this.#pitchTimer);
    removeEventListener("keydown", this.#space);
    removeEventListener("keyup", this.#spaceUp);
    super.disconnectedCallback();
  }

  willUpdate(): void {
    const s = this.#state.value;
    if (this.slicing && (!s.sheet || s.mode !== "drum" || !samples.selectedKey)) this.slicing = false;
  }

  #setPage(page: Page): void {
    this.page = page;
    lastPage = page;
  }

  #target(): Target | null {
    const s = this.#state.value;
    if (s.mode === "drum") {
      const key = s.kit.keys[s.key];
      const src = samples.sourceOf(key ?? null);
      if (!key || !src) return null;
      return {
        id: `drum:${s.key}`,
        label: `key ${s.key + 1}`,
        name: keyName(s.kit, key),
        keyClass: isBlack(s.key) ? "b" : "w",
        pcm: src.pcm,
        start: key.start,
        end: key.end,
        maxEnd: src.pcm.length,
        loop: null,
        reverse: key.reverse,
        volume: key.volume,
        proc: processOf(key),
      };
    }
    const x = samples.selectedSynth;
    if (!x) return null;
    const proc = processOf(x);
    return {
      id: `synth:${x.id}`,
      label: x.name,
      name: x.name,
      keyClass: "n",
      pcm: x.pcm,
      start: x.start,
      end: x.end,
      maxEnd: Math.min(x.pcm.length, x.start + SYNTH_MAX_FRAMES * lofiFactor(proc.lofi)),
      loop: synthLoops(x) ? [x.loopIn, x.loopOut] : null,
      reverse: x.reverse,
      volume: x.volume,
      proc,
    };
  }

  /** The sound as the waveform draws it: its stretch as it plays. */
  #preview(): Int16Array | null {
    const s = this.#state.value;
    if (s.mode === "drum") {
      const key = samples.selectedKey;
      const src = samples.sourceOf(key);
      return key && src ? previewKey(src.pcm, key) : null;
    }
    const x = samples.selectedSynth;
    return x ? previewSynth(x) : null;
  }

  #update(patch: Record<string, unknown>): void {
    const s = this.#state.value;
    if (s.mode === "drum") samples.updateKey(s.key, patch);
    else if (s.synth) samples.updateSynth(s.synth, patch);
  }

  #proc(patch: Partial<ProcessSettings>): void {
    this.#update({ proc: patch });
  }

  /** The frequency the shown stretch sounds, null while unknown or unpitched. Found 200 ms after it last changed. */
  #pitchOf(t: Target): number | null {
    const at = `${t.id}:${t.start}:${t.end}`;
    const known = this.#pitch;
    if (known?.at === at && known.pcm === t.pcm) return known.freq;
    clearTimeout(this.#pitchTimer);
    this.#pitchTimer = window.setTimeout(() => {
      const now = this.#target();
      if (!now || `${now.id}:${now.start}:${now.end}` !== at) return;
      this.#pitch = { at, pcm: now.pcm, freq: samples.detectKey() };
      this.requestUpdate();
    }, 200);
    // while it's found again, the last one stands for the same key or sample
    return known?.at.startsWith(`${t.id}:`) && known.pcm === t.pcm ? known.freq : null;
  }

  #play = (e: PointerEvent | KeyboardEvent) => {
    if ("button" in e && e.button > 0) return;
    if (e instanceof KeyboardEvent && ((e.key !== "Enter" && e.key !== " ") || e.repeat)) return;
    e.preventDefault();
    const s = this.#state.value;
    if (s.mode === "drum") {
      const key = s.kit.keys[s.key];
      const src = samples.sourceOf(key ?? null);
      if (!key || !src) return;
      this.#voice = `drum:${s.key}`;
      audition.playDrum(this.#voice, heardKey(src.pcm, key));
    } else {
      const x = samples.selectedSynth;
      if (!x) return;
      this.#voice = `synth:${x.id}:${ROOT_NOTE}`;
      audition.playSynth(this.#voice, heardSynth(x), ROOT_NOTE);
    }
  };

  /**
   * Space plays the key or sample shown (a synth sample at its default note), and stops it when it sounds. Not while
   * a name or a value is typed, and a focused button isn't pressed as well.
   */
  #space = (e: KeyboardEvent) => {
    if (e.code !== "Space" || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    const s = this.#state.value;
    const t = s.sheet && !this.slicing ? this.#target() : null;
    const el = e.composedPath()[0] as HTMLElement | undefined;
    if (!t || !el || el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable) return;
    e.preventDefault();
    const voices = audition.playing.filter((id) => id === t.id || id.startsWith(`${t.id}:`));
    if (voices.some((id) => audition.position(id) !== null)) {
      for (const id of voices) audition.end(id);
      return;
    }
    if (s.mode === "drum") {
      const key = samples.selectedKey;
      const src = samples.sourceOf(key);
      if (key && src) audition.playDrum(t.id, heardKey(src.pcm, key));
    } else {
      const x = samples.selectedSynth;
      if (x) audition.playSynth(`${t.id}:${ROOT_NOTE}`, heardSynth(x), ROOT_NOTE);
    }
  };

  #spaceUp = (e: KeyboardEvent) => {
    const el = e.composedPath()[0] as HTMLElement | undefined;
    if (e.code !== "Space" || !this.#state.value.sheet || this.slicing || el?.tagName === "INPUT") return;
    e.preventDefault();
  };

  #release = (e: Event) => {
    if (e instanceof KeyboardEvent && e.key !== "Enter" && e.key !== " ") return;
    if (this.#voice) audition.release(this.#voice);
  };

  /** While anything sounds: the playhead of the key or sample shown, wherever it was played from. */
  #watch = (): void => {
    cancelAnimationFrame(this.#frame);
    const tick = () => {
      const t = this.#target();
      this.renderRoot.querySelector("oz-waveform")?.setPlayhead(t ? audition.positionOf(t.id) : null);
      if (audition.playing.length) this.#frame = requestAnimationFrame(tick);
    };
    this.#frame = requestAnimationFrame(tick);
  };

  #marker = (e: CustomEvent<{ id: string; frame: number }>) => {
    const { id, frame } = e.detail;
    const t = this.#target();
    if (t && (id === "fadein" || id === "fadeout")) {
      const half = Math.floor((t.end - t.start) / 2);
      const v = id === "fadein" ? frame - t.start : t.end - frame;
      this.#proc({ [id === "fadein" ? "fadeIn" : "fadeOut"]: Math.max(0, Math.min(half, v)) });
      return;
    }
    const key = { start: "start", end: "end", in: "loopIn", out: "loopOut" }[id];
    if (key) this.#update({ [key]: frame });
  };

  #pages() {
    return html`<span class="pages" slot="bar" role="tablist" aria-label="pages">
      ${PAGES.map(
        (p) =>
          html`<button role="tab" aria-selected=${this.page === p ? "true" : "false"} @click=${() => this.#setPage(p)}>
            ${p}
          </button>`,
      )}
    </span>`;
  }

  #head(t: Target) {
    const s = this.#state.value;
    const index = s.mode === "drum" ? s.key + 1 : s.synths.findIndex((x) => x.id === s.synth) + 1;
    const name = this.renaming
      ? html`<input
          class="rename"
          aria-label="name"
          maxlength="40"
          .value=${t.name}
          @keydown=${(e: KeyboardEvent) => {
            e.stopPropagation();
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "Escape") {
              // leaves the typing, not the sheet around it
              e.preventDefault();
              this.renaming = false;
            }
          }}
          @blur=${(e: FocusEvent) => {
            if (!this.renaming) return;
            this.renaming = false;
            const v = (e.target as HTMLInputElement).value.trim();
            if (v && v !== t.name) this.#update({ name: v });
          }}
        />`
      : html`<h2
          title="double-click to rename"
          @dblclick=${async () => {
            this.renaming = true;
            await this.updateComplete;
            const input = this.renderRoot.querySelector<HTMLInputElement>("input.rename");
            input?.focus();
            input?.select();
          }}
        >
          ${t.name}
        </h2>`;
    return html`<div class="head" slot="head">
      <button
        class="key ${t.keyClass}"
        aria-label="play ${t.label}"
        @pointerdown=${this.#play}
        @pointerup=${this.#release}
        @pointercancel=${this.#release}
        @keydown=${this.#play}
        @keyup=${this.#release}
      >
        ${String(index).padStart(2, "0")}
      </button>
      ${name}
      <span class="label len ${lofiMark(t.proc.lofi)}">${secs(t.end - t.start).toFixed(2)} s</span>
    </div>`;
  }

  #choices(t: Target) {
    const s = this.#state.value;
    const direction = html`<div class="choice" role="radiogroup" aria-label="direction">
      <span class="label">direction</span>
      <span>
        <button class="ico" role="radio" aria-checked=${t.reverse ? "false" : "true"} title="forward" @click=${() => this.#update({ reverse: false })}>
          ${sampleIcons.fwd}
        </button>
        <button class="ico" role="radio" aria-checked=${t.reverse ? "true" : "false"} title="reversed" @click=${() => this.#update({ reverse: true })}>
          ${sampleIcons.rev}
        </button>
      </span>
    </div>`;
    if (s.mode === "drum") {
      const mode = s.kit.keys[s.key]?.playmode ?? "trigger";
      const pick = (m: PlayMode, icon: keyof typeof sampleIcons) =>
        html`<button class="ico" role="radio" aria-checked=${mode === m ? "true" : "false"} title=${m} @click=${() => this.#update({ playmode: m })}>
          ${sampleIcons[icon]}
        </button>`;
      return html`<div class="stack">
        <div class="choice" role="radiogroup" aria-label="play mode">
          <span class="label">mode</span>
          <span>${pick("trigger", "trig")} ${pick("gate", "gate")} ${pick("loop", "loop")}</span>
        </div>
        ${direction}
      </div>`;
    }
    const loops = t.loop !== null;
    return html`<div class="stack">
      <div class="choice">
        <span class="label">loop</span>
        <span>
          <button
            class="ico"
            aria-pressed=${loops ? "true" : "false"}
            title=${loops ? "loops while held" : "no loop"}
            @click=${() => s.synth && samples.setSynthLoop(s.synth, !loops)}
          >
            ${sampleIcons.loop}
          </button>
        </span>
      </div>
      ${direction}
    </div>`;
  }

  #pitchKnob(t: Target) {
    const s = this.#state.value;
    const found = this.#pitchOf(t);
    if (s.mode === "drum") {
      const st = pitchCents(s.kit.keys[s.key]?.pitch ?? 0) / 100;
      return html`<div class="dial">
        <oz-knob
          colour="yellow"
          label="pitch"
          .value=${st}
          .min=${pitchCents(keyPitchMin(t.proc.lofi)) / 100}
          .max=${48}
          .step=${1}
          .fine=${0.01}
          .reset=${0}
          .format=${formatSemitones}
          ?dim=${st === 0}
          mark=${lofiMark(t.proc.lofi)}
          @value=${(e: CustomEvent<number>) => this.#update({ pitch: pitchFromCents(Math.round(e.detail * 100)) })}
        ></oz-knob>
        ${found ? html`<span class="hint">sounds ≈ ${noteOf(found * 2 ** (st / 12))}</span>` : nothing}
      </div>`;
    }
    const baseFreq = samples.selectedSynth?.baseFreq ?? 261.62558;
    const root = baseFreqNote(baseFreq);
    const exact = found !== null && Math.abs(baseFreqNote(found) - root) < 0.005;
    return html`<div class="dial">
      <oz-knob
        colour="yellow"
        label="root"
        .value=${root}
        .min=${12}
        .max=${108 - lofiSemitones(t.proc.lofi)}
        .step=${1}
        .fine=${0.01}
        .reset=${ROOT_NOTE}
        .format=${formatRoot}
        .parse=${parseRoot}
        ?dim=${Math.abs(root - ROOT_NOTE) < 0.005}
        mark=${lofiMark(t.proc.lofi)}
        @value=${(e: CustomEvent<number>) => this.#update({ baseFreq: baseFreqOf(e.detail) })}
      ></oz-knob>
      ${
        found
          ? html`<span class="hint"
              >≈ ${noteOf(found)}${
                exact
                  ? nothing
                  : html` ·
                      <button class="use" title="the root to the pitch found, exactly" @click=${() => this.#update({ baseFreq: found })}>
                        use
                      </button>`
              }</span
            >`
          : nothing
      }
    </div>`;
  }

  /** A knob the page doesn't use: its ring, dashed, as the device leaves an unused dial. */
  #unused() {
    return html`<div class="dial" aria-hidden="true">
      <svg class="unused" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" /></svg>
    </div>`;
  }

  #shape(t: Target) {
    const s = this.#state.value;
    const p = t.proc;
    const half = ms(Math.floor((t.end - t.start) / 2));
    const fade = (id: "fadeIn" | "fadeOut", colour: "green" | "blue", label: string) =>
      html`<div class="dial"><oz-knob
        colour=${colour}
        label=${label}
        .value=${ms(Math.min(p[id], Math.floor((t.end - t.start) / 2)))}
        .min=${0}
        .max=${half}
        .step=${1}
        .fine=${0.1}
        .reset=${0}
        .format=${formatMs}
        ?dim=${p[id] === 0}
        @value=${(e: CustomEvent<number>) => this.#proc({ [id]: Math.round((e.detail * RATE) / 1000) })}
      ></oz-knob></div>`;
    const crossfade =
      s.mode === "synth"
        ? html`<div class="dial">
            <oz-knob
              colour="yellow"
              label="crossfade"
              .value=${p.crossfade * 100}
              .min=${0}
              .max=${CROSSFADE_MAX * 100}
              .step=${1}
              .fine=${0.1}
              .reset=${0}
              .format=${formatPercent}
              ?dim=${p.crossfade === 0 || !t.loop}
              @value=${(e: CustomEvent<number>) => this.#proc({ crossfade: e.detail / 100 })}
            ></oz-knob>
            ${
              t.loop
                ? html`<span class="hint" role="radiogroup" aria-label="crossfade from">
                    <button
                      role="radio"
                      aria-pressed=${p.crossfadeAfter ? "false" : "true"}
                      title="mixes what comes before loop in into the loop's end"
                      @click=${() => this.#proc({ crossfadeAfter: false })}
                    >
                      before</button
                    >/<button
                      role="radio"
                      aria-pressed=${p.crossfadeAfter ? "true" : "false"}
                      title="mixes what comes after loop out into the loop's start"
                      @click=${() => this.#proc({ crossfadeAfter: true })}
                    >
                      after
                    </button>
                  </span>`
                : html`<span class="hint">needs a loop</span>`
            }
          </div>`
        : this.#unused();
    return html`<div class="dials">
      ${fade("fadeIn", "green", "fade in")} ${fade("fadeOut", "blue", "fade out")} ${crossfade} ${this.#unused()}
      <div class="side">
        <label class="switch">
          <input type="checkbox" role="switch" .checked=${p.normalize} @change=${(e: Event) => this.#proc({ normalize: (e.target as HTMLInputElement).checked })} />
          normalize
        </label>
        <button class="btn small" title="start and end to where the sound is" @click=${() => samples.trimSilence()}>trim silence</button>
      </div>
    </div>`;
  }

  #color(t: Target) {
    const s = this.#state.value;
    const p = t.proc;
    const level = LOFI.indexOf(p.lofi);
    const baseFreq = samples.selectedSynth?.baseFreq ?? 261.62558;
    // the first mode a synth sample's root can't take, and why
    const refused = s.mode === "synth" ? LOFI.find((l) => !lofiFitsRoot(baseFreq, l)) : undefined;
    const lofiHint = refused ? `${refused.toUpperCase()}: root over ${lofiRootMax(refused)}` : "";
    return html`<div class="dials">
      <div class="dial"><oz-knob
        colour="green"
        label="compress"
        .value=${p.compress * 100}
        .min=${0}
        .max=${100}
        .step=${1}
        .fine=${0.1}
        .reset=${0}
        .format=${formatPercent}
        ?dim=${p.compress === 0}
        @value=${(e: CustomEvent<number>) => this.#proc({ compress: e.detail / 100 })}
      ></oz-knob></div>
      <div class="dial"><oz-knob
        colour="blue"
        label="bit reducer"
        .value=${16 - p.bits}
        .min=${0}
        .max=${BITS_DOWN}
        .step=${1}
        .fine=${1}
        .reset=${0}
        .format=${formatBits}
        .parse=${parseBits}
        ?dim=${p.bits >= 16}
        @value=${(e: CustomEvent<number>) => this.#proc({ bits: 16 - Math.round(e.detail) })}
      ></oz-knob></div>
      <div class="dial"><oz-knob
        colour="yellow"
        label="rate reducer"
        .value=${rateKnob(p.rate)}
        .min=${0}
        .max=${RATE_OCTAVES}
        .step=${RATE_OCTAVES / 100}
        .fine=${RATE_OCTAVES / 1000}
        .reset=${0}
        .format=${formatRate}
        .parse=${parseRate}
        ?dim=${p.rate >= RATE}
        @value=${(e: CustomEvent<number>) => this.#proc({ rate: rateOf(e.detail) })}
      ></oz-knob></div>
      <div class="dial">
        <oz-knob
          colour="red"
          label="lo-fi"
          .value=${level}
          .min=${0}
          .max=${LOFI.length - 1}
          .step=${1}
          .fine=${1}
          .reset=${0}
          .format=${lofiFormat(s.mode === "drum")}
          .parse=${parseLofi}
          ?dim=${level === 0}
          @value=${(e: CustomEvent<number>) => this.#proc({ lofi: LOFI[Math.round(e.detail)] ?? "off" })}
        ></oz-knob>
        ${lofiHint ? html`<span class="hint">${lofiHint}</span>` : nothing}
      </div>
      <div class="side"></div>
    </div>`;
  }

  #knobs(t: Target) {
    if (this.page === "shape") return this.#shape(t);
    if (this.page === "color") return this.#color(t);
    const length = secs(t.pcm.length);
    const db = volumeDb(t.volume);
    const pitch = this.#pitchKnob(t);
    return html`<div class="dials">
      <div class="dial"><oz-knob
        colour="green"
        label="start"
        .value=${secs(t.start)}
        .min=${0}
        .max=${length}
        .step=${0.001}
        .fine=${0.001}
        .reset=${0}
        .format=${formatSecs}
        @value=${(e: CustomEvent<number>) => this.#update({ start: Math.round(e.detail * RATE) })}
      ></oz-knob></div>
      <div class="dial"><oz-knob
        colour="blue"
        label="end"
        .value=${secs(t.end)}
        .min=${0}
        .max=${secs(t.maxEnd)}
        .step=${0.001}
        .fine=${0.001}
        .reset=${secs(t.maxEnd)}
        .format=${formatSecs}
        @value=${(e: CustomEvent<number>) => this.#update({ end: Math.round(e.detail * RATE) })}
      ></oz-knob></div>
      ${pitch}
      <div class="dial"><oz-knob
        colour="red"
        label="gain"
        .value=${db}
        .min=${-60}
        .max=${24}
        .step=${0.5}
        .fine=${0.1}
        .reset=${0}
        .format=${formatDb}
        ?dim=${db === 0}
        @value=${(e: CustomEvent<number>) => this.#update({ volume: e.detail <= -60 ? 0 : volumeFromDb(e.detail) })}
      ></oz-knob></div>
      ${this.#choices(t)}
    </div>`;
  }

  /** The shape page draws its fades (with a grip each) and the loop's crossfade on the wave. */
  #shapeMarks(t: Target): {
    markers: WaveMarker[];
    fades: { in: number; out: number } | null;
    crossfade: WaveCrossfade | null;
  } {
    if (this.page !== "shape") return { markers: [], fades: null, crossfade: null };
    const half = Math.floor((t.end - t.start) / 2);
    const fadeIn = t.start + Math.min(t.proc.fadeIn, half);
    const fadeOut = t.end - Math.min(t.proc.fadeOut, half);
    let crossfade: WaveCrossfade | null = null;
    if (t.loop) {
      const [li, lo] = t.loop;
      const xf = crossfadeFrames(t.proc, { loopIn: li, loopOut: lo }, t.pcm.length);
      if (xf > 0)
        crossfade = t.proc.crossfadeAfter
          ? { to: [li, li + xf], from: [lo, lo + xf] }
          : { to: [lo - xf, lo], from: [li - xf, li] };
    }
    return {
      markers: [
        { id: "fadein", frame: fadeIn, colour: "ink", flag: "grip", inset: 1 },
        { id: "fadeout", frame: fadeOut, colour: "ink", flag: "grip", inset: -1 },
      ],
      fades: { in: fadeIn, out: fadeOut },
      crossfade,
    };
  }

  #slicer() {
    const s = this.#state.value;
    const key = samples.selectedKey;
    const src = samples.sourceOf(key);
    if (!key || !src) return nothing;
    return html`<div class="head" slot="head">
        <span class="label">slice</span>
        <h2 class="fixed">${src.name}</h2>
      </div>
      <span class="tools" slot="tools">
        <button class="btn small quiet" @click=${() => (this.slicing = false)}>back</button>
      </span>
      <oz-slice-view
        .src=${src}
        .from=${s.key}
        .keys=${s.kit.keys}
        @sliced=${() => (this.slicing = false)}
      ></oz-slice-view>`;
  }

  render() {
    const s = this.#state.value;
    const t = s.sheet ? this.#target() : null;
    const shape = t ? this.#shapeMarks(t) : null;
    const markers: WaveMarker[] = t
      ? [
          { id: "start", frame: t.start, colour: "green", flag: "right" },
          { id: "end", frame: t.end, colour: "blue", flag: "left" },
          ...(t.loop
            ? ([
                { id: "in", frame: t.loop[0], colour: "green", flag: "right", dashed: true },
                { id: "out", frame: t.loop[1], colour: "blue", flag: "left", dashed: true },
              ] as WaveMarker[])
            : []),
          ...(shape?.markers ?? []),
        ]
      : [];
    return html`<oz-sheet wide .lightDismiss=${false} heading=${t?.name ?? "editor"} .open=${!!t} @close=${() => samples.closeSheet()}>
      ${
        t && this.slicing
          ? this.#slicer()
          : t
            ? html`${this.#head(t)}
            <span class="tools" slot="tools">
              ${
                s.mode === "drum"
                  ? html`<button class="btn small quiet" title="cut its sound into slices, onto keys" @click=${() => (this.slicing = true)}>
                      slice
                    </button>`
                  : nothing
              }
              <button
                class="btn small quiet save"
                title=${s.mode === "drum" ? "the key as it plays, as a plain .aif" : "the synth sample's pack"}
                @click=${() => void samples.exportOne()}
              >
                save .aif
              </button>
              <button class="ico" aria-label="previous" title="previous" ?disabled=${!samples.canStep(-1)} @click=${() => samples.stepSheet(-1)}>
                ${sampleIcons.prev}
              </button>
              <button class="ico" aria-label="next" title="next" ?disabled=${!samples.canStep(1)} @click=${() => samples.stepSheet(1)}>
                ${sampleIcons.next}
              </button>
            </span>
            <div class="body">
              <oz-waveform
                .pcm=${this.#preview()}
                .markers=${markers}
                .region=${[t.start, t.end] as [number, number]}
                .loop=${t.loop}
                .fades=${shape?.fades ?? null}
                .crossfade=${shape?.crossfade ?? null}
                fitKey=${t.id}
                label="${t.name}: plays ${secs(t.start).toFixed(3)} to ${secs(t.end).toFixed(3)} s"
                @marker-move=${this.#marker}
                >${this.#pages()}</oz-waveform
              >
              ${this.#knobs(t)}
            </div>`
            : nothing
      }
    </oz-sheet>`;
  }
}

customElements.define("oz-sample-sheet", OzSampleSheet);
