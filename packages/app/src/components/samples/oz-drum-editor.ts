import {
  DRUM_KEY_COUNT,
  type DrumKey,
  type DrumKit,
  OPZ_SAMPLE_RATE,
  type PlayMode,
  pitchCents,
  pitchFromCents,
  volumeDb,
  volumeFromDb,
} from "@zoon/core";
import { KEYBOARD } from "@zoon/core/play/keys.ts";
import { html, LitElement } from "lit";
import { audition } from "../../audio/sample-audition.ts";
import { pickFiles } from "../../services/files.ts";
import { samples } from "../../state/samples.ts";
import { StoreController } from "../../state/store.ts";
import { base } from "../../styles/shared.ts";
import { type KeyTile, peaksOf } from "./oz-sample-keys.ts";
import type { WaveMarker } from "./oz-waveform.ts";
import "./oz-dial-field.ts";
import "./oz-sample-keys.ts";
import "./oz-waveform.ts";
import { editorStyles, holdToPlay, segmented } from "./editor-styles.ts";

/** Files the pickers offer. */
export const SOUND_FILES = "audio/*,.aif,.aiff,.aifc,.wav,.mp3,.flac,.ogg,.m4a";

const seconds = (frames: number) => frames / OPZ_SAMPLE_RATE;
const voice = (index: number) => `drum:${index}`;

/** A key's legends: its direction, play mode and pitch when they aren't the OP-Z's defaults. */
function marks(k: DrumKey): string[] {
  const out: string[] = [];
  if (k.reverse) out.push("rev");
  if (k.playmode !== "trigger") out.push(k.playmode);
  const st = pitchCents(k.pitch) / 100;
  if (st !== 0) out.push(`${st > 0 ? "+" : ""}${Number.isInteger(st) ? st : st.toFixed(1)}`);
  return out;
}

/**
 * Drum mode: the kit's 24 keys as the OP-Z's keyboard, then the selected key: its sound's waveform with the region
 * it plays (start in green, end in blue, as the sampler's dials), and the sampler's two pages of settings. A key
 * plays when pressed (mouse, touch, or the computer keyboard laid out as the OP-Z's: A W S E D…, Z and X for the
 * second half); files dropped on a key go there.
 */
export class OzDrumEditor extends LitElement {
  static properties = {
    picking: { state: true },
    lit: { state: true },
    snap: { state: true },
    half: { state: true },
  };
  /** Copy or swap waits for the key to go to. */
  declare picking: "copy" | "swap" | null;
  declare lit: ReadonlySet<number>;
  declare snap: boolean;
  /** The computer keyboard plays keys 1–19 (0) or 13–24 (12). */
  declare half: 0 | 12;

  #state = new StoreController(this, samples.store);
  #peaks = new Map<string, number[]>();
  #frame = 0;
  /** The drum key each held computer key plays: it lets go of that one even if the half changed meanwhile. */
  #held = new Map<string, number>();

  static styles = [base, editorStyles];

  constructor() {
    super();
    this.picking = null;
    this.lit = new Set();
    this.snap = true;
    this.half = 0;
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

  get #kit(): DrumKit {
    return this.#state.value.kit;
  }

  #typing(e: KeyboardEvent): boolean {
    const el = e.composedPath()[0] as HTMLElement | undefined;
    return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
  }

  #keydown = (e: KeyboardEvent) => {
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || this.#typing(e)) return;
    if (e.code === "KeyZ" || e.code === "KeyX") {
      this.half = e.code === "KeyZ" ? 0 : 12;
      e.preventDefault();
      return;
    }
    if (e.code === "Escape" && this.picking) {
      this.picking = null;
      return;
    }
    const k = KEYBOARD[e.code];
    if (k === undefined) return;
    const index = k + this.half;
    if (index >= DRUM_KEY_COUNT) return;
    e.preventDefault();
    this.#held.set(e.code, index);
    this.#press(index);
  };

  #keyup = (e: KeyboardEvent) => {
    const index = this.#held.get(e.code);
    if (index === undefined) return;
    this.#held.delete(e.code);
    this.#release(index);
  };

  #play(index: number): void {
    const key = this.#kit.keys[index];
    const src = samples.sourceOf(key ?? null);
    if (!key || !src) return;
    audition.playDrum(voice(index), { pcm: src.pcm, ...key });
    this.#watch();
  }

  #press(index: number): void {
    if (this.picking) {
      if (index !== this.#state.value.key) {
        if (this.picking === "copy") samples.copyKeyTo(index);
        else samples.swapKeyWith(index);
      }
      this.picking = null;
      return;
    }
    samples.selectKey(index);
    this.#play(index);
  }

  #release(index: number): void {
    audition.release(voice(index));
  }

  /** While anything sounds: the lit keys and the selected key's playhead, each frame. */
  #watch(): void {
    cancelAnimationFrame(this.#frame);
    const tick = () => {
      const playing = audition.playing.map((id) => Number(id.slice(5)));
      const lit = new Set(playing);
      if (lit.size !== this.lit.size || [...lit].some((i) => !this.lit.has(i))) this.lit = lit;
      const wave = this.renderRoot.querySelector("oz-waveform");
      wave?.setPlayhead(audition.position(voice(this.#state.value.key)));
      if (playing.length) this.#frame = requestAnimationFrame(tick);
    };
    this.#frame = requestAnimationFrame(tick);
  }

  #peaksFor(k: DrumKey, pcm: Int16Array): number[] {
    const id = `${k.source}:${k.start}:${k.end}`;
    let p = this.#peaks.get(id);
    if (!p) {
      if (this.#peaks.size > 200) this.#peaks.clear();
      p = peaksOf(pcm, k.start, k.end);
      this.#peaks.set(id, p);
    }
    return p;
  }

  #tiles(): KeyTile[] {
    return this.#kit.keys.map((k, i) => {
      const src = samples.sourceOf(k);
      return {
        label: String(i + 1),
        filled: !!k,
        peaks: k && src ? this.#peaksFor(k, src.pcm) : null,
        marks: k ? marks(k) : [],
        title: `key ${i + 1}: ${src ? src.name : "empty"}`,
      };
    });
  }

  async #load(index: number) {
    const files = await pickFiles(SOUND_FILES);
    if (files.length) await samples.dropOnKey(index, files);
  }

  #empty() {
    return html`<div class="empty">
      <p>Drop sounds on the keys, one per key: several at once fill the keys from where they land.</p>
      <p class="note">Or split one long sound over the 24 keys, as the OP-Z splits a sample it imports: keys 1–16 get its sixteenths, keys 17–24 its eighths.</p>
      <div class="actions">
        <button class="btn primary" @click=${() => this.#load(this.#state.value.key)}>add sounds</button>
        <button
          class="btn"
          @click=${async () => {
            const [file] = await pickFiles(SOUND_FILES, false);
            if (file) await samples.split(file);
          }}
        >split a sound</button>
      </div>
    </div>`;
  }

  #marker = (e: CustomEvent<{ id: string; frame: number }>) => {
    const { id, frame } = e.detail;
    samples.updateKey(id === "start" ? { start: frame } : { end: frame });
  };

  #key(index: number, key: DrumKey) {
    const src = samples.sourceOf(key)!;
    const length = key.end - key.start;
    const markers: WaveMarker[] = [
      { id: "start", frame: key.start, colour: "green", flag: "right" },
      { id: "end", frame: key.end, colour: "blue", flag: "left" },
    ];
    const ghosts = this.#kit.keys.flatMap((k, i) =>
      k && i !== index && k.source === key.source ? [[k.start, k.end] as [number, number]] : [],
    );
    const db = volumeDb(key.volume);
    const setMode = (playmode: PlayMode) => samples.updateKey({ playmode });
    const hold = holdToPlay(
      () => this.#play(index),
      () => this.#release(index),
    );
    return html`<section class="editor" aria-labelledby="key-title">
      <header class="head">
        <div class="title">
          <h2 id="key-title">key ${index + 1}</h2>
          <p class="source"><span>${src.name}</span> <span class="label">${seconds(length).toFixed(3)} s</span></p>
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
          <button class="btn small" @click=${() => this.#load(index)}>load</button>
          <button class="btn small ${this.picking === "copy" ? "primary" : ""}" @click=${() => (this.picking = this.picking === "copy" ? null : "copy")}>copy to…</button>
          <button class="btn small ${this.picking === "swap" ? "primary" : ""}" @click=${() => (this.picking = this.picking === "swap" ? null : "swap")}>swap with…</button>
          <button class="btn small danger" @click=${() => samples.clearKey(index)}>clear</button>
        </div>
      </header>
      <oz-waveform
        .pcm=${src.pcm}
        .markers=${markers}
        .region=${[key.start, key.end] as [number, number]}
        .ghosts=${ghosts}
        .snap=${this.snap}
        fitKey="${index}:${key.source}"
        label="${src.name}: key ${index + 1} plays ${seconds(key.start).toFixed(3)} to ${seconds(key.end).toFixed(3)} s"
        @marker-move=${this.#marker}
      ></oz-waveform>
      <label class="switch snap">
        <input type="checkbox" role="switch" .checked=${this.snap} @change=${(e: Event) => (this.snap = (e.target as HTMLInputElement).checked)} />
        snap to zero crossings (hold alt to skip)
      </label>
      <div class="pages">
        <section class="page" aria-label="sampler dials">
          <h3 class="label">dials</h3>
          <oz-dial-field
            colour="green"
            label="start"
            unit="s"
            .value=${seconds(key.start)}
            .min=${0}
            .max=${seconds(src.pcm.length)}
            .step=${0.01}
            .fine=${0.001}
            .digits=${3}
            @change=${(e: CustomEvent<number>) => samples.updateKey({ start: Math.round(e.detail * OPZ_SAMPLE_RATE) })}
          ></oz-dial-field>
          <oz-dial-field
            colour="blue"
            label="end"
            unit="s"
            .value=${seconds(key.end)}
            .min=${0}
            .max=${seconds(src.pcm.length)}
            .step=${0.01}
            .fine=${0.001}
            .digits=${3}
            @change=${(e: CustomEvent<number>) => samples.updateKey({ end: Math.round(e.detail * OPZ_SAMPLE_RATE) })}
          ></oz-dial-field>
          <oz-dial-field
            colour="yellow"
            label="pitch"
            unit="st"
            signed
            .value=${pitchCents(key.pitch) / 100}
            .min=${-48}
            .max=${48}
            .step=${1}
            .fine=${0.01}
            .digits=${2}
            @change=${(e: CustomEvent<number>) => samples.updateKey({ pitch: pitchFromCents(Math.round(e.detail * 100)) })}
          ></oz-dial-field>
          <oz-dial-field
            colour="red"
            label="gain"
            unit="dB"
            signed
            .value=${db}
            .min=${-60}
            .max=${24}
            .step=${1}
            .fine=${0.1}
            .digits=${1}
            @change=${(e: CustomEvent<number>) => samples.updateKey({ volume: e.detail <= -60 ? 0 : volumeFromDb(e.detail) })}
          ></oz-dial-field>
        </section>
        <section class="page" aria-label="with shift">
          <h3 class="label">with shift</h3>
          <div class="choice">
            <span class="name"><b>direction</b></span>
            ${segmented(
              "direction",
              [
                ["forward", "forward"],
                ["reverse", "reverse"],
              ],
              key.reverse ? "reverse" : "forward",
              (v) => samples.updateKey({ reverse: v === "reverse" }),
            )}
          </div>
          <div class="choice">
            <span class="name"><b>play mode</b></span>
            ${segmented(
              "play mode",
              [
                ["gate", "gate"],
                ["trigger", "trigger"],
                ["loop", "loop"],
              ],
              key.playmode,
              (v) => setMode(v as PlayMode),
            )}
          </div>
          <p class="note">
            A key's play mode counts when the track's note style is on retrig. Turned past half, the track's P2 plays
            every key reversed.
          </p>
        </section>
      </div>
    </section>`;
  }

  render() {
    const s = this.#state.value;
    const key = s.kit.keys[s.key] ?? null;
    const filled = s.kit.keys.some(Boolean);
    return html`<oz-sample-keys
        .tiles=${this.#tiles()}
        .selected=${s.key}
        .lit=${this.lit}
        droppable
        label="the kit's keys"
        @key-press=${(e: CustomEvent<{ index: number }>) => this.#press(e.detail.index)}
        @key-release=${(e: CustomEvent<{ index: number }>) => this.#release(e.detail.index)}
        @key-drop=${(e: CustomEvent<{ index: number; files: File[] }>) => samples.dropOnKey(e.detail.index, e.detail.files)}
      ></oz-sample-keys>
      <p class="hint label">
        ${
          this.picking
            ? html`pick the key to ${this.picking === "copy" ? "copy key" : "swap key"} ${s.key + 1} ${this.picking === "copy" ? "onto" : "with"} · esc to cancel`
            : html`computer keys a w s e d… play keys ${this.half + 1}–${Math.min(DRUM_KEY_COUNT, this.half + 19)} · z and x pick the half`
        }
      </p>
      ${
        !filled
          ? this.#empty()
          : key
            ? this.#key(s.key, key)
            : html`<div class="empty">
              <p>Key ${s.key + 1} is empty: drop a sound on it, or load one.</p>
              <button class="btn" @click=${() => this.#load(s.key)}>load a sound</button>
            </div>`
      }`;
  }
}

customElements.define("oz-drum-editor", OzDrumEditor);
