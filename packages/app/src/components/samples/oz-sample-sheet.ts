import {
  baseFreqNote,
  baseFreqOf,
  keyName,
  OPZ_SAMPLE_RATE,
  type PlayMode,
  pitchCents,
  pitchFromCents,
  SYNTH_MAX_FRAMES,
  synthLoops,
  volumeDb,
  volumeFromDb,
} from "@zoon/core";
import { css, html, LitElement, nothing } from "lit";
import { audition } from "../../audio/sample-audition.ts";
import { samples } from "../../state/samples.ts";
import { StoreController } from "../../state/store.ts";
import { base } from "../../styles/shared.ts";
import { sampleIcons } from "../icons.ts";
import "../oz-sheet.ts";
import "./oz-knob.ts";
import { formatDb, formatRoot, formatSemitones, parseRoot, ROOT_NOTE } from "./oz-sample-list.ts";
import type { WaveMarker } from "./oz-waveform.ts";
import "./oz-waveform.ts";

const RATE = OPZ_SAMPLE_RATE;
const secs = (frames: number) => frames / RATE;
const formatSecs = (v: number) => `${v.toFixed(3)} s`;
const isBlack = (i: number) => [1, 3, 5, 8, 10].includes(i % 12);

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
}

/**
 * The editor: one row at full size, in a sheet. Its play key, name (double-click to rename) and length, ‹ › to the
 * previous or next row. The waveform as the editor draws it (zoom, the whole sound under it), then the OP-Z's four
 * knobs (start green, end blue, pitch or root yellow, gain red), beside them the play mode (or loop) over the
 * direction. Every change is live.
 */
export class OzSampleSheet extends LitElement {
  static properties = { renaming: { state: true } };
  declare renaming: boolean;

  #state = new StoreController(this, samples.store);
  #frame = 0;
  #voice: string | null = null;

  static styles = [
    base,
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
      .ico:hover {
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
      .dials {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr)) auto;
        gap: var(--s4);
        align-items: start;
        padding-top: var(--s5);
        border-top: 1px solid var(--rule);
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
        .dials {
          grid-template-columns: repeat(2, minmax(0, 1fr));
          row-gap: var(--s5);
        }
        .stack {
          grid-column: 1 / -1;
          justify-self: center;
        }
      }
    `,
  ];

  constructor() {
    super();
    this.renaming = false;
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
      };
    }
    const x = samples.selectedSynth;
    if (!x) return null;
    return {
      id: `synth:${x.id}`,
      label: x.name,
      name: x.name,
      keyClass: "n",
      pcm: x.pcm,
      start: x.start,
      end: x.end,
      maxEnd: Math.min(x.pcm.length, x.start + SYNTH_MAX_FRAMES),
      loop: synthLoops(x) ? [x.loopIn, x.loopOut] : null,
      reverse: x.reverse,
      volume: x.volume,
    };
  }

  #update(patch: Record<string, unknown>): void {
    const s = this.#state.value;
    if (s.mode === "drum") samples.updateKey(s.key, patch);
    else if (s.synth) samples.updateSynth(s.synth, patch);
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
      audition.playDrum(this.#voice, { pcm: src.pcm, ...key });
    } else {
      const x = samples.selectedSynth;
      if (!x) return;
      this.#voice = `synth:${x.id}:${ROOT_NOTE}`;
      audition.playSynth(this.#voice, x, ROOT_NOTE);
    }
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
    const key = { start: "start", end: "end", in: "loopIn", out: "loopOut" }[id];
    if (key) this.#update({ [key]: frame });
  };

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
      <span class="label len">${secs(t.end - t.start).toFixed(2)} s</span>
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

  #knobs(t: Target) {
    const s = this.#state.value;
    const length = secs(t.pcm.length);
    const db = volumeDb(t.volume);
    const pitch =
      s.mode === "drum"
        ? (() => {
            const st = pitchCents(s.kit.keys[s.key]?.pitch ?? 0) / 100;
            return html`<oz-knob
              colour="yellow"
              label="pitch"
              .value=${st}
              .min=${-48}
              .max=${48}
              .step=${1}
              .fine=${0.01}
              .reset=${0}
              .format=${formatSemitones}
              ?dim=${st === 0}
              @value=${(e: CustomEvent<number>) => this.#update({ pitch: pitchFromCents(Math.round(e.detail * 100)) })}
            ></oz-knob>`;
          })()
        : html`<oz-knob
            colour="yellow"
            label="root"
            .value=${baseFreqNote(samples.selectedSynth?.baseFreq ?? 261.62558)}
            .min=${12}
            .max=${108}
            .step=${1}
            .fine=${0.01}
            .reset=${ROOT_NOTE}
            .format=${formatRoot}
            .parse=${parseRoot}
            ?dim=${Math.abs(baseFreqNote(samples.selectedSynth?.baseFreq ?? 261.62558) - ROOT_NOTE) < 0.005}
            @value=${(e: CustomEvent<number>) => this.#update({ baseFreq: baseFreqOf(e.detail) })}
          ></oz-knob>`;
    return html`<div class="dials">
      <oz-knob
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
      ></oz-knob>
      <oz-knob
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
      ></oz-knob>
      ${pitch}
      <oz-knob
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
      ></oz-knob>
      ${this.#choices(t)}
    </div>`;
  }

  render() {
    const s = this.#state.value;
    const t = s.sheet ? this.#target() : null;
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
        ]
      : [];
    return html`<oz-sheet wide .lightDismiss=${false} heading=${t?.name ?? "editor"} .open=${!!t} @close=${() => samples.closeSheet()}>
      ${
        t
          ? html`${this.#head(t)}
            <span class="tools" slot="tools">
              <button
                class="btn small quiet save"
                title=${s.mode === "drum" ? "the key as it plays, as a plain .aif" : "the synth sample's pack"}
                @click=${() => void samples.exportOne()}
              >
                save .aif
              </button>
              <button class="ico" aria-label="previous" title="previous" @click=${() => samples.stepSheet(-1)}>${sampleIcons.prev}</button>
              <button class="ico" aria-label="next" title="next" @click=${() => samples.stepSheet(1)}>${sampleIcons.next}</button>
            </span>
            <div class="body">
              <oz-waveform
                .pcm=${t.pcm}
                .markers=${markers}
                .region=${[t.start, t.end] as [number, number]}
                .loop=${t.loop}
                fitKey=${t.id}
                label="${t.name}: plays ${secs(t.start).toFixed(3)} to ${secs(t.end).toFixed(3)} s"
                @marker-move=${this.#marker}
              ></oz-waveform>
              ${this.#knobs(t)}
            </div>`
          : nothing
      }
    </oz-sheet>`;
  }
}

customElements.define("oz-sample-sheet", OzSampleSheet);
