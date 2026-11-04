import { css, html, LitElement } from "lit";
import { StoreController } from "../../../../app/src/state/store.ts";
import { base } from "../../../../app/src/styles/shared.ts";
import { bench } from "../bench.ts";
import { KEYBOARD, OCTAVE_KEYS } from "../model/keys.ts";
import { P, paramView, TRACK_NAMES, TRACK_VOICES, tracksFor } from "../model/params.ts";
import { startBytes } from "../model/presets.ts";
import { store } from "../state.ts";
import type { DialView, TrackView } from "./wb-opz.ts";
import "../../../../app/src/components/oz-logo.ts";
import "./wb-chain.ts";
import "./wb-log.ts";
import "./wb-midi.ts";
import "./wb-opz.ts";
import "./wb-presets.ts";
import "./wb-rows.ts";
import "./wb-scope.ts";
import "./wb-tweaks.ts";

/** Typing in these doesn't play notes. */
function isTextField(e: Event): boolean {
  const el = e.composedPath()[0];
  return el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
}

/**
 * The workbench: the engine and its tweaks on top, the OP-Z with its four dials and 24 keys, the rows of the other
 * track pages, the OS chain (send effects, master, mixer), what the engine does (scope, spectrum, meters, envelopes), presets, the log and MIDI.
 */
export class WbApp extends LitElement {
  static properties = { volume: { state: true } };
  declare volume: number;

  #state = new StoreController(this, store);

  static styles = [
    base,
    css`
      :host {
        display: block;
        max-width: 1280px;
        margin: 0 auto;
        padding: var(--s3) var(--s4) var(--s7);
      }
      header.top {
        display: flex;
        align-items: center;
        gap: var(--s3);
        flex-wrap: wrap;
        padding-bottom: var(--s3);
        border-bottom: 1px solid var(--rule);
      }
      header.top .grow {
        flex: 1;
      }
      .word {
        font-stretch: 87.5%;
        font-weight: 700;
        font-size: 1.25rem;
        letter-spacing: -0.015em;
      }
      select {
        font: inherit;
        min-height: 40px;
        border: 1px solid var(--rule-strong);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink);
        padding: 0 var(--s2);
      }
      main {
        display: grid;
        gap: var(--s5);
        padding-top: var(--s4);
      }
      .top-grid {
        display: grid;
        grid-template-columns: minmax(260px, 1fr) minmax(320px, 1.4fr);
        gap: var(--s4);
      }
      @media (max-width: 900px) {
        .top-grid {
          grid-template-columns: 1fr;
        }
      }
      h1 {
        font-size: var(--text-2xl);
      }
      h2 {
        font-size: var(--text-lg);
        margin-bottom: var(--s2);
      }
      .facts {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 2px var(--s3);
        margin: var(--s2) 0 0;
      }
      .facts dt {
        margin: 0;
      }
      .facts dd {
        margin: 0;
      }
      .bottom {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
        gap: var(--s4);
      }
      .bottom > section,
      .top-grid > section {
        min-width: 0;
      }
      .notice {
        min-height: 1.45em;
        color: var(--ink-2);
        font-size: var(--text-sm);
      }
      .hint {
        color: var(--ink-3);
        font-size: var(--text-sm);
      }
    `,
  ];

  constructor() {
    super();
    this.volume = 200;
  }

  connectedCallback(): void {
    super.connectedCallback();
    addEventListener("keydown", this.#keydown);
    addEventListener("keyup", this.#keyup);
    addEventListener("blur", this.#blur);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    removeEventListener("keydown", this.#keydown);
    removeEventListener("keyup", this.#keyup);
    removeEventListener("blur", this.#blur);
  }

  #keydown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || isTextField(e)) return;
    const key = KEYBOARD[e.code];
    if (key !== undefined) {
      e.preventDefault();
      if (!e.repeat) bench.keyDown(key);
      return;
    }
    const oct = OCTAVE_KEYS[e.code];
    if (oct && !e.repeat) {
      e.preventDefault();
      bench.setOctave(store.value.octave + oct);
    }
    if (e.code === "Escape") bench.panic();
  };

  #keyup = (e: KeyboardEvent) => {
    const key = KEYBOARD[e.code];
    if (key !== undefined) bench.keyUp(key);
  };

  #blur = () => bench.panic();

  #setVolume(v: number): void {
    this.volume = v;
    bench.audio.volume = v / 255;
  }

  #engineFacts() {
    const e = bench.engine;
    if (!e) return html`<p class="note">No engine: <code>npm run opz -- new NAME --kind synth</code>.</p>`;
    const m = e.manifest;
    return html`
      <h1>${e.name}</h1>
      <p>${m.summary}</p>
      ${e.description && e.description !== m.summary ? html`<p class="note">${e.description}</p>` : ""}
      <dl class="facts">
        <dt class="label">kind</dt>
        <dd>${e.kind}${e.template ? " (SDK template)" : ""}</dd>
        <dt class="label">p1 · p2</dt>
        <dd>${m.plug?.parameter_names?.join(" · ")}</dd>
        <dt class="label">folder</dt>
        <dd class="data">${e.dir}</dd>
        <dt class="label">plug id · slot</dt>
        <dd class="data">${m.plug?.id} · ${m.memoryslot}</dd>
      </dl>
    `;
  }

  render() {
    const s = this.#state.value;
    const e = bench.engine;
    const bytes = bench.bytesOf(s.track);
    const flags = e?.manifest.plug?.flags ?? 0;
    const opts = { p1Bipolar: !!(flags & 0x08), p2Bipolar: !!(flags & 0x10), fx: e?.kind === "fx" };
    const defaults = e ? startBytes(e.presets, e.kind, s.track) : bytes;
    const names = e?.manifest.plug?.parameter_names ?? ["p1", "p2"];
    const dials: DialView[] = [P.p1, P.p2, P.filter, P.resonance].map((i) => {
      const v = paramView(i, opts);
      return {
        label: i === P.p1 ? names[0] : i === P.p2 ? names[1] : v.label,
        value: bytes[i] ?? 0,
        display: v.format(bytes[i] ?? 0),
        bipolar: v.bipolar,
        reset: defaults[i] ?? 0,
      };
    });
    const tracks: TrackView[] = tracksFor(e?.kind ?? "synth").map((t) => ({
      track: t,
      name: TRACK_NAMES[t]!,
      voices: t < TRACK_VOICES.length ? TRACK_VOICES[t]! : 1,
    }));
    const engines = s.engines.filter((x) => !x.template);
    const templates = s.engines.filter((x) => x.template);
    return html`
      <header class="top">
        <oz-logo size="24"></oz-logo>
        <span class="word">bench</span>
        <label class="visually-hidden" for="engine">engine</label>
        <select id="engine" @change=${(ev: Event) => bench.selectEngine((ev.target as HTMLSelectElement).value)}>
          ${
            engines.length
              ? html`<optgroup label="engines">
                ${engines.map((x) => html`<option value=${x.id} ?selected=${x.id === s.engineId}>${x.name}</option>`)}
              </optgroup>`
              : ""
          }
          <optgroup label="sdk templates">
            ${templates.map((x) => html`<option value=${x.id} ?selected=${x.id === s.engineId}>${x.kind} template</option>`)}
          </optgroup>
        </select>
        <button class="btn small quiet" @click=${() => bench.rebuild()} ?disabled=${s.building}>rebuild</button>
        <span class="grow"></span>
        <button
          class="btn small"
          aria-pressed=${s.chain.on ? "true" : "false"}
          title="the OS chain after the engine: track filter, mixer, sends, FX1 delay, FX2 reverb, master"
          @click=${() => bench.setChain(!s.chain.on)}
        >
          os chain ${s.chain.on ? "on" : "off"}
        </button>
        ${
          s.audio === "on"
            ? html`<button class="btn small" @click=${() => bench.stopAudio()}>audio on · stop</button>`
            : html`<button class="btn small primary" @click=${() => bench.startAudio()} ?disabled=${s.audio === "starting"}>
              ${s.audio === "starting" ? "starting…" : "start audio"}
            </button>`
        }
        <button class="btn small quiet" @click=${() => bench.panic()} title="every note off (Esc)">panic</button>
      </header>
      <p class="notice" role="status" aria-live="polite">${s.audioMessage || s.notice}</p>
      <main>
        <div class="top-grid">
          <section aria-label="engine">${this.#engineFacts()}</section>
          <section aria-label="tweaks">
            <h2>tweaks</h2>
            <wb-tweaks></wb-tweaks>
          </section>
        </div>

        <section aria-label="op-z">
          <wb-opz
            .dials=${dials}
            .held=${s.held}
            .octave=${s.octave}
            .drum=${e?.kind === "drum"}
            .tracks=${tracks}
            .track=${s.track}
            .volume=${this.volume}
            .engine=${e?.name ?? ""}
            @dial=${(ev: CustomEvent<{ index: number; value: number }>) =>
              bench.setParam(s.track, [P.p1, P.p2, P.filter, P.resonance][ev.detail.index]!, ev.detail.value)}
            @key-down=${(ev: CustomEvent<{ index: number }>) => bench.keyDown(ev.detail.index)}
            @key-up=${(ev: CustomEvent<{ index: number }>) => bench.keyUp(ev.detail.index)}
            @octave=${(ev: CustomEvent<{ delta: number }>) => bench.setOctave(s.octave + ev.detail.delta)}
            @track=${(ev: CustomEvent<{ track: number }>) => bench.setTrack(ev.detail.track)}
            @volume=${(ev: CustomEvent<number>) => this.#setVolume(ev.detail)}
          ></wb-opz>
          <p class="hint">
            Keys: Z–M and S–J (lower octave), Q–U and 2–7 (upper), − and = octave, Esc all notes off. Dials: drag, wheel
            or arrow keys (Shift for fine), double click to reset.
          </p>
        </section>

        <wb-rows
          .bytes=${bytes}
          .defaults=${defaults}
          .velocity=${s.velocity}
          .bend=${s.bend}
          .synth=${e?.kind === "synth"}
          @param=${(ev: CustomEvent<{ index: number; value: number }>) =>
            bench.setParam(s.track, ev.detail.index, ev.detail.value)}
          @velocity=${(ev: CustomEvent<number>) => bench.setVelocity(ev.detail)}
          @bend=${(ev: CustomEvent<number>) => bench.bend(ev.detail)}
        ></wb-rows>

        <section aria-label="os chain">
          <h2>os chain</h2>
          <p class="hint">
            ${
              s.chain.on
                ? "On: you hear the OP-Z's output, after the track filter, mixer, sends, FX1 delay, FX2 reverb and master (op-zoo's host model)."
                : "Off: you hear the engine alone, its tracks summed, as opzsim renders goldens."
            }
          </p>
          <wb-chain></wb-chain>
          ${
            e?.kind === "fx"
              ? html`<p class="hint">
                Effect input (plays as the lead track, sent to the effect):
                <select
                  aria-label="effect input"
                  @change=${(ev: Event) => bench.setInput((ev.target as HTMLSelectElement).value as typeof s.input)}
                >
                  ${(["loop", "saw", "noise", "keys", "silence"] as const).map(
                    (k) => html`<option ?selected=${k === s.input}>${k}</option>`,
                  )}
                </select>
                (keys: the keyboard plays a saw into the effect instead of sending it notes)
              </p>`
              : ""
          }
        </section>

        <section aria-label="output">
          <h2>output</h2>
          <wb-scope></wb-scope>
        </section>

        <div class="bottom">
          <section aria-label="presets"><h2>presets</h2><wb-presets></wb-presets></section>
          <section aria-label="build and checks"><h2>build and checks</h2><wb-log></wb-log></section>
          <section aria-label="midi"><h2>midi</h2><wb-midi></wb-midi></section>
        </div>
      </main>
    `;
  }
}

customElements.define("wb-app", WbApp);

declare global {
  interface HTMLElementTagNameMap {
    "wb-app": WbApp;
  }
}
