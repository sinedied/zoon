import { StoreController } from "@zoon/app/state/store.ts";
import { base } from "@zoon/app/styles/shared.ts";
import { docKeyNames } from "@zoon/core";
import {
  DEFAULT_FX_MODELS,
  DRUM_PLAY_MODE,
  defaultFxTiming,
  enumParam,
  FX_POOL_BYTES,
  FX_TIMING,
  type FxChoice,
  type FxModel,
  formatFxTiming,
  formatPreDelay,
  fxModel,
  fxModelBytes,
  fxModelsFor,
  P,
  paramView,
  TRACK,
} from "@zoon/core/play/params.ts";
import { startBytes } from "@zoon/core/play/presets.ts";
import { sameSteps, TAPE_FIRST_NOTE } from "@zoon/core/play/tape.ts";
import { css, html, LitElement } from "lit";
import { lab } from "../lab.ts";
import type { EngineInfo } from "../model/engines.ts";
import { store } from "../state.ts";
import "./lab-knob.ts";

type Knob = { index: number; label: string; format?: (byte: number) => string };

const LFO: readonly Knob[] = [
  { index: P.lfoDepth, label: "depth" },
  { index: P.lfoSpeed, label: "speed" },
  { index: P.lfoTarget, label: "target" },
  { index: P.lfoShape, label: "shape" },
];

const title = (track: number) =>
  track === TRACK.master ? "master" : track === TRACK.tape ? "tape" : track === TRACK.fx2 ? "fx 2" : "fx 1";

/** The tape's 24 keys from F (MIDI 53): white (index 0–13) or black (0–9), as TE's keys send them. */
const WHITE_KEYS = [0, 2, 4, 6, 7, 9, 11, 12, 14, 16, 18, 19, 21, 23];
const BLACK_KEYS = [1, 3, 5, 8, 10, 13, 15, 17, 20, 22];
const defaultFx = (track: number) => DEFAULT_FX_MODELS[track === TRACK.fx2 ? 1 : 0]!;

/** Bytes as the OP-Z's pools are counted: 2 MB, 256 KB, 112 KB. */
export function formatBytes(n: number): string {
  if (n >= 0x100000 && n % 0x100000 === 0) return `${n / 0x100000} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

/** The picker's value for a choice ("34", "engines/rebound") and back. */
const choiceValue = (c: FxChoice) => String(c);
const parseChoice = (v: string): FxChoice => (/^\d+$/.test(v) ? Number(v) : v);

/**
 * The send effects, FX1 and FX2 (tracks 8 and 9 of the OS chain): each one's effect, picked from the OP-Z's list for
 * that track (FX1: delay, reverb, dist, crush, fdn reverb, chorus; FX2 the same without delay), with its P1/P2 by the
 * effect's names, the track filter, the sending tracks' dry level (byte 12), the FX timing where the effect uses it
 * (the delay's time, the fdn reverb's pre-delay) and the track's LFO. No pan or level: the OS holds them at centre
 * and full on FX tracks (dev/docs/host.md § FX tracks). Each track's "reset" gives it its default back (FX1 delay,
 * FX2 fdn reverb).
 *
 * Each picker also lists zoon's effects (engines/) the OP-Z offers on that track (trackmask 0x100 FX1, 0x200 FX2;
 * never a tape-only effect, never the engine under test): one picked is linked into the module (a rebuild), starts
 * from its first preset, and gets at most the track's pool (FX1 2 MB, FX2 256 KB), as on the OP-Z.
 *
 * With an effect under test (an fx engine) one of the two is the engine, marked with the blue dot: an FX1/FX2 switch
 * moves it, its knobs are its own P1/P2 (plug.json's names), and the other track keeps its picker. An effect under
 * test on the tape or master has its own block instead (`only`).
 */
export class LabFx extends LitElement {
  #state = new StoreController(this, store);

  static properties = { only: { attribute: false } };
  /**
   * With an effect under test on the tape or master: "engine" shows only its block, "sends" only FX1 and FX2 (the
   * page puts them in their own folding section). Unset: both, the engine's block first.
   */
  declare only: "engine" | "sends" | undefined;

  static styles = [
    base,
    css`
      :host {
        display: grid;
        gap: var(--s3);
      }
      .tracks {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 380px), 1fr));
        gap: var(--s4) var(--s6);
      }
      section {
        border-top: 1px solid var(--rule);
        padding-top: var(--s2);
        display: grid;
        gap: var(--s2);
        align-content: start;
        min-width: 0;
      }
      header {
        display: flex;
        align-items: center;
        gap: var(--s3);
        min-height: 32px;
        flex-wrap: wrap;
      }
      h3 {
        font-size: var(--text-md);
      }
      .knobs {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s3) 0;
      }
      .lfo {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s3) 0;
      }
      .lfo .label {
        width: 100%;
      }
      .mini {
        box-sizing: border-box;
        font: inherit;
        font-size: var(--text-xs);
        height: 28px;
        min-height: 28px;
        padding: 0 var(--s2);
        border-radius: var(--radius-key);
      }
      .picker {
        position: relative;
        display: inline-flex;
        align-items: center;
        min-width: 0;
      }
      .picker select {
        appearance: none;
        -webkit-appearance: none;
        box-sizing: border-box;
        font: inherit;
        font-size: var(--text-sm);
        height: 28px;
        min-width: 0;
        border: 1px solid var(--rule-strong);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink);
        padding: 0 28px 0 var(--s2);
        cursor: pointer;
      }
      .picker svg {
        position: absolute;
        right: 9px;
        width: 10px;
        height: 10px;
        pointer-events: none;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.6;
        stroke-linecap: round;
        stroke-linejoin: round;
      }
      /* the FX1/FX2 switch of an effect under test: two joined buttons, the one in use filled */
      .seg {
        display: inline-flex;
      }
      .seg .btn {
        border-radius: 0;
      }
      .seg .btn:first-child {
        border-radius: var(--radius-key) 0 0 var(--radius-key);
      }
      .seg .btn:last-child {
        border-radius: 0 var(--radius-key) var(--radius-key) 0;
        margin-left: -1px;
      }
      .seg .btn[aria-pressed="true"] {
        background: var(--ink);
        border-color: var(--ink);
        color: var(--bg);
      }
      /* the tape's keys: 14 white keys in a row, the 10 black ones above them, labelled by the engine's tables */
      .tapekeys {
        display: grid;
        grid-template-columns: repeat(28, minmax(0, 1fr));
        gap: 2px;
      }
      .tapekeys > span {
        display: grid;
        min-width: 0;
      }
      .tapekeys > .b {
        grid-row: 1;
        padding: 0 8%;
      }
      .tapekeys > .w {
        grid-row: 2;
      }
      .tapekeys button {
        box-sizing: border-box;
        width: 100%;
        font: inherit;
        font-size: var(--text-xs);
        min-height: 40px;
        padding: 2px;
        border: 1px solid var(--rule-strong);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink);
        overflow: hidden;
        text-overflow: ellipsis;
        cursor: pointer;
        touch-action: none;
      }
      .tapekeys button.current {
        outline: 2px solid var(--blue-fill);
        outline-offset: -2px;
      }
      /* the tape's 16 steps: filled when a step holds a key, the playhead outlined */
      .steps {
        display: grid;
        grid-template-columns: repeat(16, minmax(0, 1fr));
        gap: 2px;
      }
      .steps button {
        box-sizing: border-box;
        display: grid;
        align-content: start;
        gap: 2px;
        min-width: 0;
        min-height: 44px;
        padding: 3px 2px;
        font: inherit;
        font-size: var(--text-xs);
        border: 1px solid var(--rule-strong);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink);
        cursor: pointer;
      }
      .steps button[aria-pressed="true"] {
        background: var(--ink);
        border-color: var(--ink);
        color: var(--bg);
      }
      .steps button.playing {
        outline: 2px solid var(--blue-fill);
        outline-offset: 1px;
      }
      .steps .n {
        opacity: 0.6;
      }
      .steps .k {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .tapekeys button.black {
        background: var(--ink);
        color: var(--bg);
        min-height: 32px;
      }
      .tapekeys button:active {
        outline: 2px solid var(--blue-fill);
      }
      .row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s2) var(--s3);
      }
      .readout {
        font-size: var(--text-xs);
        font-variant-numeric: tabular-nums;
        color: var(--ink-soft, inherit);
      }
      /* the track the engine under test plays on: the menus' selection mark */
      .mark {
        width: 8px;
        height: 8px;
        flex: none;
        border-radius: 50%;
        background: var(--blue-fill);
      }
    `,
  ];

  #knob(track: number, k: Knob, bytes: number[], defaults: number[], tape = false) {
    const value = bytes[k.index] ?? 0;
    const reset = defaults[k.index] ?? 0;
    const e = enumParam(k.index);
    if (e) {
      return html`<lab-knob
        .options=${e.options}
        .value=${e.index(value)}
        .reset=${e.index(reset)}
        .label=${k.label}
        @change=${(ev: CustomEvent<number>) => lab.setParam(track, k.index, e.byte(ev.detail))}
      ></lab-knob>`;
    }
    /* on tape pan and level are the track's (balance and level), and P1/P2 bipolar by the engine's flags */
    const flags = tape ? (lab.engine?.manifest.plug?.flags ?? 0) : 0;
    const view = paramView(k.index, tape ? { p1Bipolar: !!(flags & 0x08), p2Bipolar: !!(flags & 0x10) } : { fx: true });
    return html`<lab-knob
      .value=${value}
      .reset=${reset}
      .label=${k.label}
      .display=${(k.format ?? view.format)(value)}
      .bipolar=${view.bipolar}
      @change=${(ev: CustomEvent<number>) => lab.setParam(track, k.index, ev.detail)}
    ></lab-knob>`;
  }

  #timing(track: number, kind: "delay" | "pre-delay", keyRows?: readonly string[]) {
    const s = this.#state.value;
    const delay = kind === "delay";
    const keys = keyRows?.length === 24 ? keyRows : undefined;
    return html`<lab-knob
      title=${
        keys
          ? "The engine's persisted key choice: the same 0–23 value set by a note on the FX track"
          : delay
            ? "FX timing: a fraction of a bar at the tempo (on the OP-Z: a note held on the FX track)"
            : "FX timing: the fdn reverb's pre-delay, 32 t² + 128 t samples (a note held on the FX track)"
      }
      .options=${keys ?? FX_TIMING.map((_, i) => (delay ? formatFxTiming(i) : formatPreDelay(i)))}
      .value=${s.chain.fxTiming[track === TRACK.fx2 ? 1 : 0] ?? defaultFxTiming(track)}
      .reset=${defaultFxTiming(track)}
      .label=${keys ? "key" : delay ? "timing" : "pre-delay"}
      @change=${(e: CustomEvent<number>) => lab.setFxTiming(track, e.detail)}
    ></lab-knob>`;
  }

  /** P1, P2, filter, reso, dry level (and timing), then the LFO. */
  #page(
    track: number,
    names: readonly [string, string],
    defaults: number[],
    model?: FxModel,
    timing?: "delay" | "pre-delay",
    keyRows?: readonly string[],
  ) {
    const bytes = lab.bytesOf(track);
    const knobs: Knob[] = [
      { index: P.p1, label: names[0], format: model?.formats?.[0] },
      { index: P.p2, label: names[1], format: model?.formats?.[1] },
      { index: P.filter, label: "filter" },
      { index: P.resonance, label: "reso" },
      { index: P.portamento, label: "dry level" },
    ];
    return html`<div class="knobs">
        ${knobs.map((k) => this.#knob(track, k, bytes, defaults))}
        ${timing ? this.#timing(track, timing, keyRows) : ""}
      </div>
      <div class="lfo" role="group" aria-label=${`${title(track)} lfo`}>
        <span class="label">lfo</span>
        ${LFO.map((k) => this.#knob(track, k, bytes, defaults))}
      </div>`;
  }

  /** The buffer a zoon effect asked for against the track's pool, once its module plays. */
  #memory(track: number) {
    const asked = this.#state.value.loaded?.fxMem?.[track === TRACK.fx2 ? 1 : 0] ?? -1;
    if (asked < 0) return "";
    const pool = FX_POOL_BYTES[track]!;
    const text =
      asked === 0
        ? "no buffer"
        : asked > pool
          ? `buffer ${formatBytes(pool)} (asks ${formatBytes(asked)}: ${title(track)}'s pool)`
          : `buffer ${formatBytes(asked)} of ${formatBytes(pool)}`;
    return html`<span class="readout" title="memRequest against the track's pool: the OS gives at most the pool"
      >${text}</span
    >`;
  }

  /** FX1/FX2's effect: TE's or a zoon one, its picker, then its page. */
  #builtIn(track: number) {
    const engine = lab.fxEngineOn(track);
    const model = fxModel(lab.fxModelOn(track)) ?? fxModelsFor(track)[0]!;
    const current = engine ? engine.id : model.plug;
    const engines = lab.fxEnginesFor(track);
    const option = (value: FxChoice, name: string) =>
      html`<option value=${choiceValue(value)} ?selected=${value === current}>${name}</option>`;
    return html`<section aria-label=${title(track)}>
      <header>
        <h3>${title(track)}</h3>
        <span class="picker">
          <select
            aria-label=${`${title(track)} effect`}
            @change=${(e: Event) => lab.setFxModel(track, parseChoice((e.target as HTMLSelectElement).value))}
          >
            ${fxModelsFor(track).map((m) => option(m.plug, m.name))}
            ${engines.length ? html`<optgroup label="zoon">${engines.map((x) => option(x.id, x.name))}</optgroup>` : ""}
          </select>
          <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 3.5 L5 7 L8.5 3.5" /></svg>
        </span>
        <button
          class="btn mini quiet"
          aria-label=${`reset ${title(track)}`}
          title=${`back to ${fxModel(defaultFx(track))?.name}, with its default bytes and timing`}
          @click=${() => lab.resetFx(track)}
        >
          reset
        </button>
        ${engine ? this.#memory(track) : ""}
      </header>
      ${engine ? this.#engine(track, engine) : this.#page(track, model.labels, fxModelBytes(track, model.plug), model, model.timing)}
    </section>`;
  }

  /** A zoon effect's page: its P1/P2 by plug.json's names, its first preset as the knobs' reset. */
  #engine(track: number, e: EngineInfo) {
    const names = e.manifest.plug?.parameter_names ?? ["p1", "p2"];
    const keys = docKeyNames(e.manifest) ?? undefined;
    return this.#page(
      track,
      [names[0] ?? "p1", names[1] ?? "p2"],
      startBytes(e.presets, "fx", track),
      undefined,
      "delay",
      keys,
    );
  }

  /** The switch between the tracks the effect under test is offered on (FX1, FX2, tape), when there are several. */
  #switch(track: number) {
    const tracks = lab.engineTracks;
    if (tracks.length < 2) return "";
    return html`<span class="seg" role="group" aria-label="the engine plays on">
      ${tracks.map(
        (
          t,
        ) => html`<button class="btn mini" aria-pressed=${t === track ? "true" : "false"} @click=${() => lab.setTrack(t)}>
          ${title(t)}
        </button>`,
      )}
    </span>`;
  }

  /** The effect under test on FX1 or FX2, with the track switch. */
  #underTest(track: number) {
    const e = lab.engine!;
    const names = e.manifest.plug?.parameter_names ?? ["p1", "p2"];
    const keys = docKeyNames(e.manifest) ?? undefined;
    return html`<section aria-label=${`${title(track)} · ${e.name}`}>
      <header>
        <h3>${title(track)} · ${e.name}</h3>
        ${this.#switch(track)}
        <span class="mark" role="img" aria-label="the engine under test plays here"></span>
      </header>
      ${this.#page(
        track,
        [names[0] ?? "p1", names[1] ?? "p2"],
        startBytes(e.presets, "fx", track),
        undefined,
        "delay",
        keys,
      )}
    </section>`;
  }

  /**
   * A key's name: the doc's 24 key names (doc.keys, or the table that follows the key; row = (note − 53) mod 24, as the
   * engines page shows them); else a 14-row table names the white keys and a 10-row one the black; else its number.
   */
  #keyLabel(k: number): string {
    const tables = lab.tableDefs;
    const all = lab.engine ? docKeyNames(lab.engine.manifest) : null;
    if (all) return all[k]!;
    const black = BLACK_KEYS.includes(k);
    const index = black ? BLACK_KEYS.indexOf(k) : WHITE_KEYS.indexOf(k);
    return tables.find((t) => t.rows.length === (black ? 10 : 14))?.rows[index] ?? String(index + 1);
  }

  #tapeKey(k: number) {
    const black = BLACK_KEYS.includes(k);
    const index = black ? BLACK_KEYS.indexOf(k) : WHITE_KEYS.indexOf(k);
    const label = this.#keyLabel(k);
    const note = TAPE_FIRST_NOTE + k;
    const off = () => lab.tapeNote(note, 0);
    const current = this.#state.value.tapeKey === k;
    return html`<button
      class=${`${black ? "black" : ""}${current ? " current" : ""}`}
      title=${`${black ? "black" : "white"} key ${index + 1}: ${label} (MIDI ${note})`}
      aria-label=${`tape ${black ? "black" : "white"} key ${index + 1}, ${label}`}
      @pointerdown=${() => lab.tapeNote(note, 100)}
      @pointerup=${off}
      @pointerleave=${off}
      @keydown=${(ev: KeyboardEvent) => (ev.key === " " || ev.key === "Enter") && !ev.repeat && lab.tapeNote(note, 100)}
      @keyup=${(ev: KeyboardEvent) => (ev.key === " " || ev.key === "Enter") && off()}
    >
      ${label}
    </button>`;
  }

  /**
   * The effect under test on the tape track: the tape's two pages (P1, P2, filter, reso; FX1 and FX2 sends, pan,
   * level: no LFO), its play mode (hold track + blue dial: byte 17, the drums' four, which only an engine reads on the
   * tape), the sequencer's play key, the ducker the engine sets (dev/docs/host.md § Tape track) and the tape's 24
   * keys. The lead (the source) is always marked for tape: it feeds the engine, which ducks it.
   */
  #tape() {
    const s = this.#state.value;
    const e = lab.engine!;
    const names = e.manifest.plug?.parameter_names ?? ["p1", "p2"];
    const bytes = lab.bytesOf(TRACK.tape);
    const defaults = startBytes(e.presets, "fx", TRACK.tape);
    const pages: Knob[] = [
      { index: P.p1, label: names[0] ?? "p1" },
      { index: P.p2, label: names[1] ?? "p2" },
      { index: P.filter, label: "filter" },
      { index: P.resonance, label: "reso" },
      { index: P.fx1, label: "fx 1" },
      { index: P.fx2, label: "fx 2" },
      { index: P.pan, label: "pan" },
      { index: P.level, label: "level" },
    ];
    return html`<section aria-label=${`tape · ${e.name}`}>
      <header>
        <h3>tape · ${e.name}</h3>
        ${this.#switch(TRACK.tape)}
        <span class="mark" role="img" aria-label="the engine under test plays here"></span>
      </header>
      <div class="row">
        <button
          class="btn mini"
          aria-pressed=${s.chain.playing ? "true" : "false"}
          aria-label="sequencer plays"
          title="the sequencer's play key: tempo-synced effects lock to its step and tick while it plays"
          @click=${() => lab.setPlaying(!s.chain.playing)}
        >
          ${s.chain.playing ? "sequencer: playing" : "sequencer: stopped"}
        </button>
        <span class="readout" aria-live="off" title="the ducker the engine set: the marked tracks' dry signal x (1 - ducker)">
          ducker <span id="ducker">–</span>
        </span>
      </div>
      <div class="knobs">
        ${pages.map((k) => this.#knob(TRACK.tape, k, bytes, defaults, true))}
        <lab-knob
          title=${
            e.manifest.doc?.knobs?.note_style?.text ??
            "the tape's play mode, hold track + blue dial (byte 17): nothing but the engine reads it on the tape"
          }
          .options=${DRUM_PLAY_MODE.options}
          .value=${DRUM_PLAY_MODE.index(bytes[P.noteStyle] ?? 0)}
          .reset=${DRUM_PLAY_MODE.index(defaults[P.noteStyle] ?? 0)}
          label="play mode"
          @change=${(ev: CustomEvent<number>) => lab.setParam(TRACK.tape, P.noteStyle, DRUM_PLAY_MODE.byte(ev.detail))}
        ></lab-knob>
      </div>
      ${this.#grid()}
      <div class="tapekeys" role="group" aria-label="tape keys">
        ${BLACK_KEYS.map(
          (k) =>
            html`<span class="b" style=${`grid-column: ${2 * WHITE_KEYS.filter((w) => w < k).length} / span 2`}>${this.#tapeKey(k)}</span>`,
        )}
        ${WHITE_KEYS.map((k, i) => html`<span class="w" style=${`grid-column: ${2 * i + 1} / span 2`}>${this.#tapeKey(k)}</span>`)}
      </div>
    </section>`;
  }

  /**
   * The effect under test on the master track, in place on the main mix (dev/docs/host.md § Master): master's one page,
   * P1 the engine's, P2 the OS's drive after it (the engine never reads it), the OS's master filter and resonance.
   * The source plays on the lead into the mix, without a send.
   */
  #master() {
    const e = lab.engine!;
    const names = e.manifest.plug?.parameter_names ?? ["p1", "p2"];
    const bytes = lab.bytesOf(TRACK.master);
    const defaults = startBytes(e.presets, "fx", TRACK.master);
    const page: Knob[] = [
      { index: P.p1, label: names[0] ?? "p1" },
      { index: P.p2, label: "drive" },
      { index: P.filter, label: "filter" },
      { index: P.resonance, label: "reso" },
    ];
    return html`<section aria-label=${`master · ${e.name}`}>
      <header>
        <h3>master · ${e.name}</h3>
        ${this.#switch(TRACK.master)}
        <span class="mark" role="img" aria-label="the engine under test plays here"></span>
      </header>
      <p class="readout">in place on the main mix, before the OS's master filter, compressor, level and drive (P2)</p>
      <div class="knobs">${page.map((k) => this.#knob(TRACK.master, k, bytes, defaults, true))}</div>
    </section>`;
  }

  /**
   * The tape's 16 steps, as the OP-Z's sequencer on the tape track: each holds a tape key (a click puts the last
   * tapped key there, again takes it away) and plays it for one step while the sequencer runs; the playhead is lit.
   * They start as plug.json's "pattern"; reset goes back to it, save as default writes the grid there.
   */
  #grid() {
    const s = this.#state.value;
    const name = this.#keyLabel(s.tapeKey);
    /* the grid is plug.json's pattern: nothing to reset or save */
    const saved = sameSteps(s.tapeSteps, lab.tapePattern);
    return html`<div class="row">
        <span class="readout">steps · a click puts <strong>${name}</strong> there</span>
        <button class="btn mini quiet" @click=${() => lab.setTapeSteps(new Array(16).fill(s.tapeKey))}>fill</button>
        <button class="btn mini quiet" @click=${() => lab.setTapeSteps(new Array(16).fill(-1))}>clear</button>
        <button
          class="btn mini quiet"
          aria-label="reset steps"
          title="back to plug.json's pattern"
          ?disabled=${saved}
          @click=${() => lab.setTapeSteps(lab.tapePattern)}
        >
          reset
        </button>
        <button
          class="btn mini quiet"
          aria-label="save steps as default"
          title="write this grid into plug.json as its pattern: what the lab and the app's player start with"
          ?disabled=${saved}
          @click=${() => void lab.bake("pattern")}
        >
          save as default
        </button>
      </div>
      <div class="steps" role="group" aria-label="tape steps">
        ${s.tapeSteps.map((k, i) => {
          const label = k >= 0 ? this.#keyLabel(k) : "";
          return html`<button
            data-step=${i}
            aria-pressed=${k >= 0 ? "true" : "false"}
            aria-label=${`step ${i + 1}${k >= 0 ? `: ${label}` : ""}`}
            title=${k >= 0 ? `step ${i + 1}: ${label}` : `step ${i + 1}: empty`}
            @click=${() => lab.toggleTapeStep(i)}
          >
            <span class="n">${i + 1}</span><span class="k">${label}</span>
          </button>`;
        })}
      </div>`;
  }

  #off: (() => void) | undefined;
  #step = -2;

  connectedCallback(): void {
    super.connectedCallback();
    this.#off = lab.onMeter((m) => {
      const el = this.renderRoot.querySelector("#ducker");
      if (el) el.textContent = `${Math.round(m.ducker * 100)} %`;
      if (m.step === this.#step) return;
      this.#step = m.step;
      for (const b of this.renderRoot.querySelectorAll<HTMLElement>(".steps button")) {
        b.classList.toggle("playing", Number(b.dataset.step) === m.step);
      }
    });
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#off?.();
  }

  render() {
    const s = this.#state.value;
    const testing = lab.isFxMode ? s.track : -1;
    const engine =
      this.only !== "sends" && testing === TRACK.tape
        ? this.#tape()
        : this.only !== "sends" && testing === TRACK.master
          ? this.#master()
          : "";
    if (this.only === "engine") return engine;
    /* without a part: an effect under test on the tape or master first, FX1 and FX2's built-in effects under it */
    return html`${engine}
      <div class="tracks">
        ${[TRACK.fx1, TRACK.fx2].map((t) => (t === testing ? this.#underTest(t) : this.#builtIn(t)))}
      </div>`;
  }
}

customElements.define("lab-fx", LabFx);

declare global {
  interface HTMLElementTagNameMap {
    "lab-fx": LabFx;
  }
}
