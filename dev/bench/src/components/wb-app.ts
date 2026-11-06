import { css, html, LitElement, unsafeCSS } from "lit";
import { StoreController } from "../../../../app/src/state/store.ts";
import { base } from "../../../../app/src/styles/shared.ts";
import logo from "../assets/op-zoo.svg";
import logoDark from "../assets/op-zoo-dark.svg";
import { bench } from "../bench.ts";
import { ENCODER_SHARE } from "../model/device.ts";
import { KEYBOARD, OCTAVE_KEYS } from "../model/keys.ts";
import { midiLabel } from "../model/midi.ts";
import { P, paramView } from "../model/params.ts";
import { startBytes } from "../model/presets.ts";
import { benchStatus } from "../model/status.ts";
import { type Sections, store } from "../state.ts";
import type { DialView } from "./wb-opz.ts";
import "./wb-fx.ts";
import "./wb-global.ts";
import "./wb-log.ts";
import "./wb-opz.ts";
import "./wb-presets.ts";
import "./wb-rows.ts";
import "./wb-scope.ts";
import "./wb-tweaks.ts";

/** The narrowest the OP-Z is drawn: on smaller screens its left side is cut off, the encoders stay readable. */
const DEVICE_MIN = 740;

/** Only real text fields keep their keys; everywhere else (knobs, buttons, the engine picker) the keys play. */
function isTextField(e: Event): boolean {
  const el = e.composedPath()[0];
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable || el.tagName === "TEXTAREA") return true;
  return (
    el instanceof HTMLInputElement &&
    !["button", "checkbox", "color", "file", "radio", "range", "reset", "submit"].includes(el.type)
  );
}

/**
 * The workbench: the engine and its tweaks, the OP-Z (its encoders are P1, P2, filter and resonance; its keys play),
 * the envelope, LFO and mix rows under the encoders, then folding sections: presets, the global controls (play,
 * mixer, the OS chain's effects and master, MIDI) and the output (scope, spectrum, envelopes, meters). The nav bar
 * holds the engine picker, one dot for the build and the checks (its popover has the details), the MIDI inputs and
 * panic. The computer keyboard always plays, whatever has the focus, except in text fields.
 */
export class WbApp extends LitElement {
  #state = new StoreController(this, store);

  static styles = [
    base,
    css`
      :host {
        display: block;
        max-width: 1240px;
        margin: 0 auto;
        padding: var(--s3) var(--s4) var(--s7);
      }
      header.top {
        display: flex;
        align-items: center;
        gap: var(--s2) var(--s3);
        flex-wrap: wrap;
        padding-bottom: var(--s3);
        border-bottom: 1px solid var(--rule);
      }
      /* the wordmark's letters sit on y = 100 of its 133 (the p's stem hangs below): its baseline, for "bench" */
      .brand {
        display: inline-flex;
        align-items: baseline;
        gap: var(--s2);
        margin-right: var(--s2);
      }
      .brand img {
        height: 24px;
        width: auto;
        display: block;
        margin-bottom: calc(24px * -33 / 133);
      }
      .brand .word {
        font-stretch: 87.5%;
        font-weight: 700;
        font-size: 1.125rem;
        line-height: 1;
        letter-spacing: -0.015em;
      }
      .grow {
        flex: 1;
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
        font: inherit;
        font-size: var(--text-sm);
        height: 36px;
        min-width: 0;
        max-width: 14em;
        border: 1px solid var(--rule-strong);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink);
        padding: 0 32px 0 var(--s3);
        cursor: pointer;
      }
      .picker svg {
        position: absolute;
        right: 11px;
        width: 10px;
        height: 10px;
        pointer-events: none;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.6;
        stroke-linecap: round;
        stroke-linejoin: round;
      }
      .status {
        display: inline-flex;
        align-items: center;
        gap: var(--s2);
        height: 36px;
        padding: 0 var(--s2);
        border: 0;
        border-radius: var(--radius-key);
        background: transparent;
        cursor: pointer;
        white-space: nowrap;
      }
      .status:hover {
        background: var(--surface-2);
      }
      .midi {
        white-space: nowrap;
        max-width: 16em;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      #checks {
        position: fixed;
        inset: auto;
        margin: 0;
        width: min(560px, calc(100vw - 32px));
        max-height: min(70vh, 560px);
        overflow: auto;
        padding: var(--s3) var(--s4);
        border: 1px solid var(--rule);
        border-radius: 10px;
        background: var(--surface);
        color: var(--ink);
        box-shadow: 0 12px 32px -12px rgb(0 0 0 / 0.35);
      }
      .notice {
        min-height: 1.2em;
        margin: var(--s1) 0 0;
        color: var(--ink-3);
        font-size: var(--text-xs);
      }
      .toast {
        position: fixed;
        left: 50%;
        bottom: var(--s5);
        transform: translateX(-50%);
        max-width: calc(100vw - 32px);
        padding: var(--s2) var(--s4);
        border-radius: var(--radius-round);
        background: var(--key);
        color: var(--key-ink);
        font-size: var(--text-sm);
        box-shadow: 0 8px 24px -8px rgb(0 0 0 / 0.4);
        pointer-events: none;
        z-index: 10;
      }
      .stage {
        container-type: inline-size;
        --dev-w: max(100cqi, ${unsafeCSS(DEVICE_MIN)}px);
        --enc-w: calc(var(--dev-w) * ${unsafeCSS(ENCODER_SHARE)});
        display: grid;
        gap: var(--s4);
      }
      .head {
        display: grid;
        grid-template-columns: minmax(0, 1fr) repeat(4, var(--enc-w));
        gap: var(--s4) 0;
        padding-top: var(--s3);
      }
      .facts {
        padding-right: var(--s5);
        min-width: 0;
      }
      .tweaks {
        grid-column: 2 / -1;
        display: grid;
        gap: var(--s2);
        align-content: start;
        min-width: 0;
      }
      h1 {
        font-size: var(--text-3xl);
        margin-bottom: var(--s2);
      }
      h2.label {
        font-size: var(--text-xs);
      }
      .summary {
        font-size: var(--text-sm);
        color: var(--ink-2);
        max-width: 62ch;
      }
      dl {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 2px var(--s3);
        margin: var(--s3) 0 0;
        align-items: baseline;
      }
      dt,
      dd {
        margin: 0;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .device {
        overflow: clip;
      }
      .device wb-opz {
        width: var(--dev-w);
        margin-left: calc(100cqi - var(--dev-w));
      }
      .hint {
        color: var(--ink-3);
        font-size: var(--text-xs);
        margin-top: calc(-1 * var(--s2));
      }
      kbd {
        font-family: var(--font-data);
        font-size: 0.6875rem;
        padding: 0 3px;
        border: 1px solid var(--rule);
        border-radius: 3px;
        color: var(--ink-2);
      }
      @container (max-width: 760px) {
        .head {
          grid-template-columns: minmax(0, 1fr);
        }
        .facts {
          padding-right: 0;
        }
        .tweaks {
          grid-column: 1;
        }
        h1 {
          font-size: var(--text-2xl);
        }
      }
      details {
        border-top: 1px solid var(--rule-strong);
        margin-top: var(--s6);
      }
      details + details {
        margin-top: 0;
      }
      summary {
        display: flex;
        align-items: center;
        gap: var(--s2);
        min-height: 52px;
        cursor: pointer;
        list-style: none;
        user-select: none;
      }
      summary::-webkit-details-marker {
        display: none;
      }
      summary h2 {
        font-size: var(--text-lg);
        font-stretch: 87.5%;
        text-transform: uppercase;
        letter-spacing: 0.06em;
      }
      summary svg {
        width: 14px;
        height: 14px;
        transition: transform var(--t-fast) var(--ease-out);
      }
      details[open] > summary svg {
        transform: rotate(90deg);
      }
      summary path {
        fill: none;
        stroke: currentColor;
        stroke-width: 2;
        stroke-linecap: round;
        stroke-linejoin: round;
      }
      details > .body {
        padding: var(--s1) 0 var(--s5);
        display: grid;
        gap: var(--s5);
      }
    `,
  ];

  connectedCallback(): void {
    super.connectedCallback();
    addEventListener("keydown", this.#keydown, { capture: true });
    addEventListener("keyup", this.#keyup, { capture: true });
    addEventListener("blur", this.#blur);
    addEventListener("pointerdown", this.#firstGesture, { capture: true });
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    removeEventListener("keydown", this.#keydown, { capture: true });
    removeEventListener("keyup", this.#keyup, { capture: true });
    removeEventListener("blur", this.#blur);
    removeEventListener("pointerdown", this.#firstGesture, { capture: true });
  }

  /** The first click anywhere starts the audio (browsers wait for a gesture); a key press does too (noteOn). */
  #firstGesture = () => {
    if (store.value.audio === "off") void bench.startAudio();
  };

  /** Captured on the window before any control sees it: the playing keys never reach a knob or a select. */
  #keydown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || isTextField(e)) return;
    const key = KEYBOARD[e.code];
    const oct = OCTAVE_KEYS[e.code];
    if (key !== undefined || oct) {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if (key !== undefined) bench.keyDown(key);
      else bench.setOctave(store.value.octave + oct!);
      return;
    }
    if (e.code === "Escape") bench.panic();
  };

  #keyup = (e: KeyboardEvent) => {
    const key = KEYBOARD[e.code];
    if (key === undefined) return;
    bench.keyUp(key);
    if (!isTextField(e)) e.stopPropagation();
  };

  #blur = () => bench.panic();

  #facts() {
    const e = bench.engine;
    if (!e) return html`<p class="note">No engine: <code>npm run opz -- new NAME --kind synth</code>.</p>`;
    const m = e.manifest;
    return html`
      <h1>${e.name}</h1>
      <p class="summary">${m.summary}</p>
      <dl>
        <dt class="label">kind</dt>
        <dd>${e.kind}${e.template ? " (SDK template)" : ""}</dd>
        <dt class="label">folder</dt>
        <dd class="data">${e.dir}</dd>
      </dl>
    `;
  }

  #status() {
    const s = this.#state.value;
    const meter = bench.meter;
    const st = benchStatus({
      building: s.building,
      build: s.build,
      refused: s.loaded && !s.loaded.ok ? (s.loaded.error ?? "refused") : undefined,
      crash: s.crash,
      abiErrors: meter?.errors ?? 0,
      abiWarnings: meter?.warnings ?? 0,
      contract: s.contract.length,
    });
    return html`<button
        class="status label"
        popovertarget="checks"
        aria-label=${`build and checks: ${st.text}`}
        title="the build, the ABI checks and the engine contract"
      >
        <span class="dot ${st.tone}"></span>${st.text}
      </button>
      <div id="checks" popover @beforetoggle=${this.#placeChecks}><wb-log></wb-log></div>`;
  }

  /** The checks popover opens under the status button. */
  #placeChecks = (e: Event) => {
    if ((e as ToggleEvent).newState !== "open") return;
    const button = this.renderRoot.querySelector<HTMLElement>(".status");
    const pop = e.target as HTMLElement;
    if (!button) return;
    const r = button.getBoundingClientRect();
    pop.style.top = `${r.bottom + 6}px`;
    pop.style.left = `${Math.max(16, Math.min(r.left, innerWidth - Math.min(560, innerWidth - 32) - 16))}px`;
  };

  #section(name: keyof Sections, title: string, body: unknown) {
    const open = this.#state.value.sections[name];
    return html`<details
      ?open=${open}
      @toggle=${(e: Event) => bench.setSection(name, (e.target as HTMLDetailsElement).open)}
    >
      <summary>
        <svg viewBox="0 0 14 14" aria-hidden="true"><path d="M5 2.5 L9.5 7 L5 11.5" /></svg>
        <h2>${title}</h2>
      </summary>
      <div class="body">${open ? body : ""}</div>
    </details>`;
  }

  render() {
    const s = this.#state.value;
    const e = bench.engine;
    const bytes = bench.bytesOf(s.track);
    const flags = e?.manifest.plug?.flags ?? 0;
    const opts = { p1Bipolar: !!(flags & 0x08), p2Bipolar: !!(flags & 0x10), fx: e?.kind === "fx" };
    const defaults = e ? startBytes(e.presets, e.kind, s.track) : bytes;
    const names = e?.manifest.plug?.parameter_names ?? ["p1", "p2"];
    const dials: DialView[] = [P.p1, P.p2, P.filter, P.resonance].map((i, k) => {
      const v = paramView(i, opts);
      return {
        label: k < 2 ? (names[k] ?? v.label) : k === 2 ? "filter" : "reso",
        value: bytes[i] ?? 0,
        display: v.format(bytes[i] ?? 0),
        bipolar: v.bipolar,
        reset: defaults[i] ?? 0,
      };
    });
    const engines = s.engines.filter((x) => !x.template);
    const templates = s.engines.filter((x) => x.template);
    return html`
      <header class="top">
        <span class="brand">
          <picture>
            <source srcset=${logoDark} media="(prefers-color-scheme: dark)" />
            <img src=${logo} alt="op-zoo" width="104" height="24" />
          </picture>
          <span class="word">bench</span>
        </span>
        <span class="picker">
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
        <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 3.5 L5 7 L8.5 3.5" /></svg>
        </span>
        ${this.#status()}
        <span class="grow"></span>
        <span class="midi label" title=${s.midi.inputs.join(", ") || "no MIDI input"}>${midiLabel(s.midi.status, s.midi.inputs)}</span>
        <button class="btn small" @click=${() => bench.panic()} title="silence: every note off and the effects' tails cut (Esc)">
          panic
        </button>
      </header>
      <p class="notice" aria-live="polite">${s.audioMessage || s.notice}</p>
      ${s.toast ? html`<div class="toast" role="status">${s.toast.text}</div>` : ""}
      <main>
        <div class="stage">
          <div class="head">
            <section class="facts" aria-label="engine">${this.#facts()}</section>
            <section class="tweaks" aria-label="tweaks">
              <h2 class="label">tweaks</h2>
              <wb-tweaks></wb-tweaks>
            </section>
          </div>
          <section class="device" aria-label="op-z">
            <wb-opz
              .dials=${dials}
              .held=${s.held}
              .octave=${s.octave}
              .drum=${e?.kind === "drum"}
              .engine=${e?.name ?? ""}
              @dial=${(ev: CustomEvent<{ index: number; value: number }>) =>
                bench.setParam(s.track, [P.p1, P.p2, P.filter, P.resonance][ev.detail.index]!, ev.detail.value)}
              @key-down=${(ev: CustomEvent<{ index: number }>) => bench.keyDown(ev.detail.index)}
              @key-up=${(ev: CustomEvent<{ index: number }>) => bench.keyUp(ev.detail.index)}
              @octave=${(ev: CustomEvent<{ delta: number }>) => bench.setOctave(s.octave + ev.detail.delta)}
            ></wb-opz>
          </section>
          <p class="hint">
            <kbd>A</kbd>–<kbd>'</kbd> white keys from F, <kbd>W</kbd><kbd>E</kbd><kbd>R</kbd> · <kbd>Y</kbd><kbd>U</kbd> ·
            <kbd>O</kbd><kbd>P</kbd><kbd>[</kbd> black keys, <kbd>Z</kbd> <kbd>X</kbd> octave, <kbd>Esc</kbd> all notes off.
          </p>
          <wb-rows
            .bytes=${bytes}
            .defaults=${defaults}
            .fx=${e?.kind === "fx"}
            @param=${(ev: CustomEvent<{ index: number; value: number }>) =>
              bench.setParam(s.track, ev.detail.index, ev.detail.value)}
          ></wb-rows>
        </div>
        ${this.#section("presets", "presets", html`<wb-presets></wb-presets>`)}
        ${this.#section("fx", "fx", html`<wb-fx></wb-fx>`)}
        ${this.#section("global", "global", html`<wb-global></wb-global>`)}
        ${this.#section("output", "output", html`<wb-scope></wb-scope>`)}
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
