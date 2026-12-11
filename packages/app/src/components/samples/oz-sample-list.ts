import {
  baseFreqNote,
  baseFreqOf,
  DRUM_KEY_COUNT,
  type DrumKey,
  keyName,
  keyPitchMin,
  lofiSemitones,
  type PlayMode,
  pitchCents,
  pitchFromCents,
  processOf,
  SYNTH_LIST_MAX,
  type SynthSample,
  synthLoops,
  volumeDb,
  volumeFromDb,
} from "@zoon/core";
import { clampOctave, KEYBOARD, keyNote, noteName } from "@zoon/core/play/keys.ts";
import { css, html, LitElement, nothing } from "lit";
import { audition } from "../../audio/sample-audition.ts";
import { heardKey, heardSynth, previewKey, previewSynth } from "../../audio/sample-heard.ts";
import { pickFiles } from "../../services/files.ts";
import { samples } from "../../state/samples.ts";
import { StoreController } from "../../state/store.ts";
import { base } from "../../styles/shared.ts";
import { sampleIcons } from "../icons.ts";
import { lofiMark } from "./lofi-mark.ts";
import type { OzMiniWave, TrimHandle } from "./oz-mini-wave.ts";
import "./oz-mini-wave.ts";
import "./oz-scrub-value.ts";

/** Files the pickers offer. */
/** What the pickers take: sounds, OP-Z packs, and zips of them. */
export const SOUND_FILES = "audio/*,.aif,.aiff,.aifc,.wav,.mp3,.flac,.ogg,.m4a,.zip";

/** The note a synth sample plays unchanged at: C4. */
export const ROOT_NOTE = 60;

const MODES: readonly PlayMode[] = ["trigger", "gate", "loop"];
const pad = (n: number) => String(n).padStart(2, "0");
/** The OP-Z keys that are black, by key index in an octave from F. */
const isBlack = (i: number) => [1, 3, 5, 8, 10].includes(i % 12);
const sign = (v: number, digits = 0) => {
  const t = Math.abs(v).toFixed(digits).replace(/\.0+$/, "");
  return v > 0 && t !== "0" ? `+${t}` : v < 0 && t !== "0" ? `−${t}` : "0";
};

export const formatSemitones = (st: number) => `${sign(st, Number.isInteger(Math.round(st * 100) / 100) ? 0 : 2)} st`;
export const formatDb = (db: number) => (Number.isFinite(db) ? `${sign(db, 1)} dB` : "−∞ dB");
/** A root as a note name, with its cents when it is between notes: "A3", "C4 +12c". */
export const formatRoot = (note: number) => {
  const n = Math.round(note);
  const cents = Math.round((note - n) * 100);
  return cents ? `${noteName(n)} ${cents > 0 ? "+" : "−"}${Math.abs(cents)}c` : noteName(n);
};
/** A root typed as a note name ("C#3") or a MIDI note number. */
export function parseRoot(text: string): number | null {
  const t = text.trim();
  const m = /^([a-gA-G])([#b]?)(-?\d)$/.exec(t);
  if (m) {
    const base = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 }[m[1]!.toLowerCase() as "c"]!;
    return (Number(m[3]) + 1) * 12 + base + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0);
  }
  const n = Number.parseFloat(t);
  return Number.isFinite(n) ? n : null;
}

type Drag = { kind: "move"; from: number; to: number } | null;

/**
 * The samples as rows, two columns on wide screens: a drum kit's 24 keys (one octave a column), or up to 40 synth
 * samples. A row: its round play key (white or black as the OP-Z key it is on), its name (drag it to move the row,
 * double-click to rename), its waveform with its trim (and loop) handles (double-click it for the editor), pitch or
 * root, gain, play mode or loop, direction, the editor, clear (pressed twice: the first turns it red, until the
 * pointer leaves it, focus moves, Esc or 3 s). Files dropped on a row go there. The computer keyboard plays the keys (A W S E D…, Z
 * and X for the other half or octave).
 */
export class OzSampleList extends LitElement {
  static properties = {
    lit: { state: true },
    drag: { state: true },
    over: { state: true },
    overCount: { state: true },
    renaming: { state: true },
    arming: { state: true },
  };
  declare lit: ReadonlySet<string>;
  declare drag: Drag;
  /** The row files are dragged over. */
  declare over: number;
  /** How many rows they fill from it (drum keys: one a file; synth samples go in at that one row). */
  declare overCount: number;
  /** The row being renamed. */
  declare renaming: number;
  /** The row whose clear waits for a second press (`drum:<index>`, `synth:<id>`), null when none. */
  declare arming: string | null;

  #state = new StoreController(this, samples.store);
  #frame = 0;
  #reorder: { id: number; from: number; x: number; y: number; active: boolean } | null = null;
  /** The voice each held computer key plays. */
  #held = new Map<string, string>();
  /** Drum mode: the computer keyboard plays keys 1–19 (0) or 13–24 (12). Synth mode: its octave. */
  #half = 0;
  #octave = 0;
  #armTimer: ReturnType<typeof setTimeout> | undefined;
  /** What the rows were drawn from: a change disarms a waiting clear. */
  #seen: unknown[] = [];

  static styles = [
    base,
    css`
      :host {
        display: block;
      }
      .cols {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 0 var(--s6);
      }
      @media (min-width: 900px) {
        .cols {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }
      /* the pack line's ink rule above is the list's top */
      ol {
        list-style: none;
        margin: 0;
        padding: 0;
      }
      .row {
        display: grid;
        grid-template-columns: 30px 11ch minmax(0, 1fr) 6ch 6ch 28px 28px 28px 28px;
        align-items: center;
        gap: 0 6px;
        height: 44px;
        border-bottom: 1px solid var(--rule);
      }
      .row.empty {
        grid-template-columns: 30px minmax(0, 1fr);
      }
      .row.lifted {
        opacity: 0.4;
      }
      .row.before {
        box-shadow: inset 0 2px 0 var(--ink);
      }
      .row.after {
        box-shadow: inset 0 -2px 0 var(--ink);
      }
      /* files dragged over: the keys they will fill light yellow (dropping changes them), their rows tinted */
      .row.over {
        background: color-mix(in srgb, var(--yellow-fill) 14%, transparent);
      }
      .row.over .key,
      .row.over .key.w,
      .row.over .key.b,
      .row.over .key.n {
        background: var(--yellow-fill);
        color: var(--on-yellow);
        box-shadow: none;
      }

      /* the play key: round, white or black as the OP-Z key it sits on (physical: the same in both themes) */
      .key {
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
        user-select: none;
        -webkit-user-select: none;
        -webkit-tap-highlight-color: transparent;
        transition:
          transform var(--t-fast) var(--ease-out),
          background var(--t-fast) var(--ease-out);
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
      .key:active,
      .key.lit {
        transform: translateY(1px);
      }
      .key.w.lit {
        background: #f6f6f5;
      }
      .key.b.lit {
        background: #5a5c62;
      }
      .key.n.lit {
        background: var(--surface-2);
        color: var(--ink);
      }
      .key:disabled {
        cursor: default;
        transform: none;
      }

      .name {
        min-width: 0;
        padding-left: 4px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-weight: 600;
        font-size: var(--text-sm);
        cursor: grab;
        touch-action: none;
        user-select: none;
        -webkit-user-select: none;
      }
      .rename {
        min-width: 0;
        width: 100%;
        padding: 2px 4px;
        border: 0;
        border-bottom: 1px solid var(--rule-strong);
        background: transparent;
        color: var(--ink);
        font: inherit;
        font-weight: 600;
        font-size: var(--text-sm);
      }
      .rename:focus {
        outline: none;
      }
      .ico {
        display: grid;
        place-items: center;
        width: 28px;
        height: 28px;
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
      .ico.on {
        background: var(--key);
        color: var(--key-ink);
      }
      .ico.armed,
      .ico.armed:hover {
        background: var(--red-fill);
        color: #fff;
      }
      .drop {
        height: 30px;
        margin-left: 6px;
        border: 0;
        border-radius: var(--radius-key);
        background: transparent;
        color: var(--ink-3);
        font: inherit;
        font-stretch: 75%;
        font-weight: 600;
        font-size: var(--text-xs);
        letter-spacing: 0.04em;
        cursor: pointer;
        opacity: 0.7;
        transition:
          opacity var(--t-fast) var(--ease-out),
          color var(--t-fast) var(--ease-out);
      }
      .drop:hover,
      .row.over .drop {
        opacity: 1;
        color: var(--ink);
      }

      /* a phone: a row takes two lines, its waveform full width under the rest */
      @media (max-width: 599px) {
        .row {
          grid-template-columns: 30px minmax(0, 1fr) auto auto 28px 28px 28px 28px;
          grid-template-areas:
            "key name pitch gain mode dir open clear"
            "wave wave wave wave wave wave wave wave";
          height: auto;
          padding: 6px 0 8px;
          row-gap: 6px;
        }
        .row.empty {
          grid-template-areas: none;
          padding: 6px 0;
        }
        .row.empty > .key {
          grid-area: auto;
        }
        .row > .key {
          grid-area: key;
        }
        .row > .name,
        .row > .rename {
          grid-area: name;
        }
        .row > oz-mini-wave {
          grid-area: wave;
          height: 40px;
        }
      }
    `,
  ];

  constructor() {
    super();
    this.lit = new Set();
    this.drag = null;
    this.over = -1;
    this.overCount = 1;
    this.renaming = -1;
    this.arming = null;
  }

  connectedCallback(): void {
    super.connectedCallback();
    addEventListener("keydown", this.#keydown);
    addEventListener("keyup", this.#keyup);
    audition.addEventListener("play", this.#watch);
  }

  disconnectedCallback(): void {
    removeEventListener("keydown", this.#keydown);
    removeEventListener("keyup", this.#keyup);
    audition.removeEventListener("play", this.#watch);
    this.#disarm();
    this.#endReorder();
    cancelAnimationFrame(this.#frame);
    audition.stopAll();
    super.disconnectedCallback();
  }

  willUpdate(): void {
    const s = this.#state.value;
    const seen = [s.mode, s.kit, s.synths];
    if (seen.some((x, i) => x !== this.#seen[i])) {
      this.#seen = seen;
      this.#disarm();
    }
  }

  #disarm = (): void => {
    clearTimeout(this.#armTimer);
    this.arming = null;
  };

  /** A clear that asks for a second press: the first one arms it (red), the second clears. */
  #twice(id: string, clear: () => void) {
    return {
      click: () => {
        if (this.arming === id) {
          this.#disarm();
          clear();
          return;
        }
        clearTimeout(this.#armTimer);
        this.arming = id;
        this.#armTimer = setTimeout(this.#disarm, 3000);
      },
      // a finger lifting leaves too: on touch only the timer disarms
      leave: (e: PointerEvent) => {
        if (e.pointerType === "mouse" && this.arming === id) this.#disarm();
      },
      blur: () => {
        if (this.arming === id) this.#disarm();
      },
      key: (e: KeyboardEvent) => {
        if (e.key !== "Escape" || this.arming !== id) return;
        e.stopPropagation();
        this.#disarm();
      },
    };
  }

  get #drum(): boolean {
    return this.#state.value.mode === "drum";
  }

  // -- playing -----------------------------------------------------------------------------------------------------

  #playKey(index: number): string | null {
    const key = this.#state.value.kit.keys[index];
    const src = samples.sourceOf(key ?? null);
    if (!key || !src) return null;
    samples.selectKey(index);
    const id = `drum:${index}`;
    audition.playDrum(id, heardKey(src.pcm, key));
    return id;
  }

  #playSynth(s: SynthSample, note = ROOT_NOTE): string {
    samples.selectSynth(s.id);
    const id = `synth:${s.id}:${note}`;
    audition.playSynth(id, heardSynth(s), note);
    return id;
  }

  /** While anything sounds, wherever it was played from: the keys it plays lit, a playhead on their waveforms. */
  #watch = (): void => {
    cancelAnimationFrame(this.#frame);
    const tick = () => {
      const playing = audition.playing;
      const lit = new Set(playing.map((id) => id.split(":").slice(0, 2).join(":")));
      if (lit.size !== this.lit.size || [...lit].some((i) => !this.lit.has(i))) this.lit = lit;
      for (const wave of this.renderRoot.querySelectorAll<OzMiniWave>("oz-mini-wave[data-voice]")) {
        wave.setPlayhead(audition.positionOf(wave.dataset.voice!));
      }
      if (playing.length) this.#frame = requestAnimationFrame(tick);
    };
    this.#frame = requestAnimationFrame(tick);
  };

  #hold(play: () => string | null) {
    return {
      down: (e: PointerEvent) => {
        if (e.button > 0) return;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        const id = play();
        if (id) (e.currentTarget as HTMLElement).dataset.voice = id;
      },
      up: (e: Event) => {
        const el = e.currentTarget as HTMLElement;
        if (el.dataset.voice) audition.release(el.dataset.voice);
        delete el.dataset.voice;
      },
      key: (e: KeyboardEvent) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        e.stopPropagation();
        const el = e.currentTarget as HTMLElement;
        if (e.type === "keydown" && !e.repeat) {
          const id = play();
          if (id) el.dataset.voice = id;
        } else if (e.type === "keyup" && el.dataset.voice) {
          audition.release(el.dataset.voice);
          delete el.dataset.voice;
        }
      },
    };
  }

  #typing(e: KeyboardEvent): boolean {
    const el = e.composedPath()[0] as HTMLElement | undefined;
    return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
  }

  #keydown = (e: KeyboardEvent) => {
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || this.#typing(e)) return;
    if (e.code === "KeyZ" || e.code === "KeyX") {
      const up = e.code === "KeyX";
      if (this.#drum) this.#half = up ? 12 : 0;
      else this.#octave = clampOctave(this.#octave + (up ? 1 : -1));
      return;
    }
    const k = KEYBOARD[e.code];
    if (k === undefined) return;
    let id: string | null = null;
    if (this.#drum) {
      if (k + this.#half < DRUM_KEY_COUNT) id = this.#playKey(k + this.#half);
    } else {
      const s = samples.selectedSynth;
      if (s) id = this.#playSynth(s, keyNote(k, this.#octave));
    }
    if (!id) return;
    e.preventDefault();
    this.#held.set(e.code, id);
  };

  #keyup = (e: KeyboardEvent) => {
    const id = this.#held.get(e.code);
    if (!id) return;
    this.#held.delete(e.code);
    audition.release(id);
  };

  // -- moving rows -------------------------------------------------------------------------------------------------

  #nameDown(e: PointerEvent, index: number): void {
    if (e.button > 0 || this.renaming >= 0) return;
    this.#reorder = { id: e.pointerId, from: index, x: e.clientX, y: e.clientY, active: false };
    addEventListener("pointermove", this.#reorderMove);
    addEventListener("pointerup", this.#reorderUp);
    addEventListener("pointercancel", this.#endReorder);
  }

  #rowAt(x: number, y: number): number | null {
    let best: number | null = null;
    let dist = Infinity;
    for (const el of this.renderRoot.querySelectorAll<HTMLElement>("li.row[data-index]")) {
      const r = el.getBoundingClientRect();
      if (x < r.left || x > r.right) continue;
      const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      if (d < dist) [best, dist] = [Number(el.dataset.index), d];
    }
    return best;
  }

  #reorderMove = (e: PointerEvent) => {
    const r = this.#reorder;
    if (!r || r.id !== e.pointerId) return;
    if (!r.active && Math.hypot(e.clientX - r.x, e.clientY - r.y) < 5) return;
    r.active = true;
    e.preventDefault();
    const to = this.#rowAt(e.clientX, e.clientY) ?? this.drag?.to ?? r.from;
    if (!this.drag || this.drag.to !== to) this.drag = { kind: "move", from: r.from, to };
  };

  #reorderUp = (e: PointerEvent) => {
    const r = this.#reorder;
    if (!r || r.id !== e.pointerId) return;
    const drag = this.drag;
    this.#endReorder();
    if (!r.active || !drag || drag.to === drag.from) return;
    if (this.#drum) samples.moveKey(drag.from, drag.to);
    else samples.moveSynth(drag.from, drag.to);
  };

  #endReorder = () => {
    removeEventListener("pointermove", this.#reorderMove);
    removeEventListener("pointerup", this.#reorderUp);
    removeEventListener("pointercancel", this.#endReorder);
    this.#reorder = null;
    this.drag = null;
  };

  #moveClass(index: number): string {
    const d = this.drag;
    if (!d) return "";
    if (index === d.from) return "lifted";
    if (index === d.to) return d.to < d.from ? "before" : "after";
    return "";
  }

  // -- dropping files ----------------------------------------------------------------------------------------------

  /** Files dragged over would land on this row. */
  #isOver(index: number): boolean {
    return this.over >= 0 && index >= this.over && index < this.over + this.overCount;
  }

  #dropHandlers(index: number, drop: (files: File[]) => void) {
    return {
      over: (e: DragEvent) => {
        if (!e.dataTransfer?.types.includes("Files")) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "copy";
        this.over = index;
        this.overCount = this.#drum ? [...e.dataTransfer.items].filter((i) => i.kind === "file").length || 1 : 1;
      },
      leave: (e: DragEvent) => {
        const to = e.relatedTarget as Node | null;
        if (to && (e.currentTarget as Node).contains(to)) return;
        if (this.over === index) this.over = -1;
      },
      drop: (e: DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        this.over = -1;
        const files = [...(e.dataTransfer?.files ?? [])];
        if (files.length) drop(files);
      },
    };
  }

  // -- rows --------------------------------------------------------------------------------------------------------

  #name(index: number, name: string, rename: (name: string) => void) {
    if (this.renaming === index) {
      return html`<input
        class="rename"
        aria-label="name"
        maxlength="40"
        .value=${name}
        @keydown=${(e: KeyboardEvent) => {
          e.stopPropagation();
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") this.renaming = -1;
        }}
        @blur=${(e: FocusEvent) => {
          if (this.renaming !== index) return;
          this.renaming = -1;
          const v = (e.target as HTMLInputElement).value.trim();
          if (v && v !== name) rename(v);
        }}
      />`;
    }
    return html`<span
      class="name"
      title="drag to move, double-click to rename"
      @pointerdown=${(e: PointerEvent) => this.#nameDown(e, index)}
      @dblclick=${async () => {
        this.#endReorder();
        this.renaming = index;
        await this.updateComplete;
        const input = this.renderRoot.querySelector<HTMLInputElement>("input.rename");
        input?.focus();
        input?.select();
      }}
      >${name}</span
    >`;
  }

  #drumRow(index: number, key: DrumKey | null) {
    const kit = this.#state.value.kit;
    const play = this.#hold(() => this.#playKey(index));
    const drop = this.#dropHandlers(index, (files) => void samples.dropOnKey(index, files));
    const keyButton = html`<button
      class="key ${isBlack(index) ? "b" : "w"} ${this.lit.has(`drum:${index}`) ? "lit" : ""}"
      aria-label="play key ${index + 1}"
      ?disabled=${!key}
      @pointerdown=${play.down}
      @pointerup=${play.up}
      @pointercancel=${play.up}
      @keydown=${play.key}
      @keyup=${play.key}
    >
      ${pad(index + 1)}
    </button>`;
    const cls = `${this.#moveClass(index)} ${this.#isOver(index) ? "over" : ""}`;
    if (!key) {
      return html`<li
        class="row empty ${cls}"
        data-index=${index}
        @dragover=${drop.over}
        @dragleave=${drop.leave}
        @drop=${drop.drop}
      >
        ${keyButton}
        <button
          class="drop"
          @click=${async () => {
            const files = await pickFiles(SOUND_FILES);
            if (files.length) await samples.dropOnKey(index, files);
          }}
        >
          drop a sound, or click to load
        </button>
      </li>`;
    }
    const src = samples.sourceOf(key)!;
    const name = keyName(kit, key);
    const st = pitchCents(key.pitch) / 100;
    const db = volumeDb(key.volume);
    const lofi = processOf(key).lofi;
    const next = MODES[(MODES.indexOf(key.playmode) + 1) % MODES.length]!;
    return html`<li class="row ${cls}" data-index=${index} @dragover=${drop.over} @dragleave=${drop.leave} @drop=${drop.drop}>
      ${keyButton} ${this.#name(index, name, (v) => samples.updateKey(index, { name: v }))}
      <oz-mini-wave
        data-voice="drum:${index}"
        .pcm=${previewKey(src.pcm, key)}
        mark=${lofiMark(lofi)}
        .region=${[key.start, key.end]}
        .view=${kit.keys.filter((k) => k?.source === key.source).length > 1 ? [key.start, key.end] : null}
        label="${name}: ${((key.end - key.start) / 44100).toFixed(2)} s"
        @dblclick=${() => samples.openSheet(index)}
        @trim=${(e: CustomEvent<{ handle: TrimHandle; frame: number }>) =>
          samples.updateKey(index, e.detail.handle === "start" ? { start: e.detail.frame } : { end: e.detail.frame })}
      ></oz-mini-wave>
      <oz-scrub-value
        label="pitch"
        .value=${st}
        .min=${pitchCents(keyPitchMin(lofi)) / 100}
        .max=${48}
        .step=${1}
        .format=${formatSemitones}
        ?dim=${st === 0}
        mark=${lofiMark(lofi)}
        @value=${(e: CustomEvent<number>) => samples.updateKey(index, { pitch: pitchFromCents(Math.round(e.detail * 100)) })}
      ></oz-scrub-value>
      <oz-scrub-value
        label="gain"
        .value=${db}
        .min=${-60}
        .max=${24}
        .step=${0.5}
        .pixels=${4}
        .format=${formatDb}
        ?dim=${db === 0}
        @value=${(e: CustomEvent<number>) => samples.updateKey(index, { volume: e.detail <= -60 ? 0 : volumeFromDb(e.detail) })}
      ></oz-scrub-value>
      <button
        class="ico ${key.playmode !== "trigger" ? "on" : ""}"
        title="play mode: ${key.playmode} (press for ${next})"
        aria-label="play mode: ${key.playmode}"
        @click=${() => samples.updateKey(index, { playmode: next })}
      >
        ${sampleIcons[key.playmode === "trigger" ? "trig" : key.playmode]}
      </button>
      <button
        class="ico ${key.reverse ? "on" : ""}"
        title=${key.reverse ? "reversed" : "forward"}
        aria-label="reverse"
        aria-pressed=${key.reverse ? "true" : "false"}
        @click=${() => samples.updateKey(index, { reverse: !key.reverse })}
      >
        ${key.reverse ? sampleIcons.rev : sampleIcons.fwd}
      </button>
      <button class="ico" title="edit ${src.name}" aria-label="edit key ${index + 1}" @click=${() => samples.openSheet(index)}>
        ${sampleIcons.zoom}
      </button>
      ${this.#clearButton(`drum:${index}`, `key ${index + 1}`, "clear", () => samples.clearKey(index))}
    </li>`;
  }

  #clearButton(id: string, what: string, verb: string, clear: () => void) {
    const t = this.#twice(id, clear);
    const armed = this.arming === id;
    return html`<button
      class="ico ${armed ? "armed" : ""}"
      title=${armed ? `press again to ${verb}` : verb}
      aria-label=${armed ? `press again to ${verb} ${what}` : `${verb} ${what}`}
      @click=${t.click}
      @pointerleave=${t.leave}
      @blur=${t.blur}
      @keydown=${t.key}
    >
      ${sampleIcons.clear}
    </button>`;
  }

  #synthRow(index: number, s: SynthSample) {
    const play = this.#hold(() => this.#playSynth(s));
    const drop = this.#dropHandlers(index, (files) => void samples.addSynths(files, index));
    const loops = synthLoops(s);
    const db = volumeDb(s.volume);
    const lofi = processOf(s).lofi;
    return html`<li
      class="row ${this.#moveClass(index)} ${this.#isOver(index) ? "over" : ""}"
      data-index=${index}
      @dragover=${drop.over}
      @dragleave=${drop.leave}
      @drop=${drop.drop}
    >
      <button
        class="key n ${this.lit.has(`synth:${s.id}`) ? "lit" : ""}"
        aria-label="play ${s.name}"
        @pointerdown=${play.down}
        @pointerup=${play.up}
        @pointercancel=${play.up}
        @keydown=${play.key}
        @keyup=${play.key}
      >
        ${pad(index + 1)}
      </button>
      ${this.#name(index, s.name, (v) => samples.updateSynth(s.id, { name: v }))}
      <oz-mini-wave
        data-voice="synth:${s.id}"
        .pcm=${previewSynth(s)}
        mark=${lofiMark(lofi)}
        .region=${[s.start, s.end]}
        .loop=${loops ? [s.loopIn, s.loopOut] : null}
        label="${s.name}: ${((s.end - s.start) / 44100).toFixed(2)} s${loops ? ", looping" : ""}"
        @dblclick=${() => samples.openSheet(s.id)}
        @trim=${(e: CustomEvent<{ handle: TrimHandle; frame: number }>) => {
          const key = { start: "start", end: "end", in: "loopIn", out: "loopOut" }[e.detail.handle];
          samples.updateSynth(s.id, { [key]: e.detail.frame });
        }}
      ></oz-mini-wave>
      <oz-scrub-value
        label="root"
        .value=${baseFreqNote(s.baseFreq)}
        .min=${12}
        .max=${108 - lofiSemitones(lofi)}
        .step=${1}
        .format=${formatRoot}
        .parse=${parseRoot}
        ?dim=${Math.abs(baseFreqNote(s.baseFreq) - ROOT_NOTE) < 0.005}
        mark=${lofiMark(lofi)}
        @value=${(e: CustomEvent<number>) => samples.updateSynth(s.id, { baseFreq: baseFreqOf(e.detail) })}
      ></oz-scrub-value>
      <oz-scrub-value
        label="gain"
        .value=${db}
        .min=${-60}
        .max=${24}
        .step=${0.5}
        .pixels=${4}
        .format=${formatDb}
        ?dim=${db === 0}
        @value=${(e: CustomEvent<number>) => samples.updateSynth(s.id, { volume: e.detail <= -60 ? 0 : volumeFromDb(e.detail) })}
      ></oz-scrub-value>
      <button
        class="ico ${loops ? "on" : ""}"
        title=${loops ? "loops while held" : "no loop"}
        aria-label="loop"
        aria-pressed=${loops ? "true" : "false"}
        @click=${() => samples.setSynthLoop(s.id, !loops)}
      >
        ${sampleIcons.loop}
      </button>
      <button
        class="ico ${s.reverse ? "on" : ""}"
        title=${s.reverse ? "reversed" : "forward"}
        aria-label="reverse"
        aria-pressed=${s.reverse ? "true" : "false"}
        @click=${() => samples.updateSynth(s.id, { reverse: !s.reverse })}
      >
        ${s.reverse ? sampleIcons.rev : sampleIcons.fwd}
      </button>
      <button class="ico" title="edit ${s.name}" aria-label="edit ${s.name}" @click=${() => samples.openSheet(s.id)}>
        ${sampleIcons.zoom}
      </button>
      ${this.#clearButton(`synth:${s.id}`, s.name, "remove", () => samples.removeSynth(s.id))}
    </li>`;
  }

  #addRow(index: number) {
    const drop = this.#dropHandlers(index, (files) => void samples.addSynths(files));
    return html`<li
      class="row empty ${this.#isOver(index) ? "over" : ""}"
      @dragover=${drop.over}
      @dragleave=${drop.leave}
      @drop=${drop.drop}
    >
      <button class="key n" disabled aria-hidden="true" tabindex="-1">${pad(index + 1)}</button>
      <button
        class="drop"
        @click=${async () => {
          const files = await pickFiles(SOUND_FILES);
          if (files.length) await samples.addSynths(files);
        }}
      >
        drop sounds, or click to add
      </button>
    </li>`;
  }

  render() {
    const s = this.#state.value;
    if (s.mode === "drum") {
      const rows = s.kit.keys.map((k, i) => this.#drumRow(i, k));
      return html`<div class="cols">
        <ol aria-label="keys 1 to 12">${rows.slice(0, 12)}</ol>
        <ol aria-label="keys 13 to 24">${rows.slice(12)}</ol>
      </div>`;
    }
    const rows = s.synths.map((x, i) => this.#synthRow(i, x));
    if (s.synths.length < SYNTH_LIST_MAX) rows.push(this.#addRow(s.synths.length));
    const perCol = Math.max(12, Math.ceil(rows.length / 2));
    return html`<div class="cols">
      <ol aria-label="synth samples">${rows.slice(0, perCol)}</ol>
      ${rows.length > perCol ? html`<ol aria-label="synth samples, more">${rows.slice(perCol)}</ol>` : nothing}
    </div>`;
  }
}

customElements.define("oz-sample-list", OzSampleList);

declare global {
  interface HTMLElementTagNameMap {
    "oz-sample-list": OzSampleList;
  }
}
