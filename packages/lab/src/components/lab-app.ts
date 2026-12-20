import type { DialView } from "@zoon/app/components/oz-opz.ts";
import { keycaps } from "@zoon/app/state/keycaps.ts";
import { StoreController } from "@zoon/app/state/store.ts";
import { base } from "@zoon/app/styles/shared.ts";
import type { EngineStatus } from "@zoon/core";
import { KEYBOARD, keyVelocity, OCTAVE_KEYS } from "@zoon/core/play/keys.ts";
import { P, paramView, TRACK } from "@zoon/core/play/params.ts";
import { startBytes } from "@zoon/core/play/presets.ts";
import { css, html, LitElement, unsafeCSS } from "lit";
import logo from "../assets/zoon.svg";
import logoDark from "../assets/zoon-dark.svg";
import { lab } from "../lab.ts";
import { ARCHIVO, brandPlacement, LETTERS } from "../model/brand.ts";
import { type EngineInfo, engineGroups, isMasterFx, isTapeFx } from "../model/engines.ts";
import { midiLabel } from "../model/midi.ts";
import { labStatus } from "../model/status.ts";
import { type Sections, store } from "../state.ts";
import { anchorPopover } from "./popover.ts";
import "./lab-fx.ts";
import "./lab-global.ts";
import "./lab-log.ts";
import "@zoon/app/components/oz-opz.ts";
import "./lab-presets.ts";
import "./lab-rows.ts";
import "./lab-genome.ts";
import "./lab-sample.ts";
import "./lab-scope.ts";
import "./lab-source.ts";
import "./lab-tables.ts";
import "./lab-tweaks.ts";

/** Below these widths the nav bar folds the picker and MIDI into a menu, then drops "lab" beside the wordmark. */
const NARROW = 640;
const TINY = 370;
const BRAND = brandPlacement(ARCHIVO);

/** Marks beside the name of the selected engine. */
const TAPE_PILL = html`<span class="pill" title="an effect for the tape track">tape</span>`;
const MASTER_PILL = html`<span class="pill" title="an effect for the master track, in place on the main mix">master</span>`;
const pill = (e: EngineInfo) => (isTapeFx(e) ? TAPE_PILL : isMasterFx(e) ? MASTER_PILL : "");

/** Its state in the engines/README.md table, as the app's engines page shows it. */
const STATUS_TITLES: Record<EngineStatus, string> = {
  "in development": "in development: early stage, not optimized, not tested on hardware (engines/README.md)",
  experimental: "experimental: tested on an OP-Z, its parameters or sound may still change (engines/README.md)",
  released: "released: optimized, validated on hardware, in the app's catalog (engines/README.md)",
};
const statusPill = (e: EngineInfo) =>
  e.status
    ? html`<span class=${`state ${e.status.replace(" ", "-")}`} title=${STATUS_TITLES[e.status]}>${e.status}</span>`
    : "";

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
 * The lab: the engine, then its tweaks and its tables in folding sections (each only when it has some), the
 * OP-Z (its encoders are P1, P2, filter and resonance; its keys play), the envelope, LFO and mix rows under the
 * encoders, then folding sections: presets, the global controls (play,
 * mixer, the OS chain's effects and master, MIDI) and the output (scope, spectrum, envelopes, meters; or docked at the
 * bottom of the window). An effect under test takes the OP-Z's place, its source after the presets; on the tape or
 * master its own block does, and FX1/FX2 fold in their own section after the source. The nav bar
 * holds the engine picker, one dot for the build and the checks (its popover has the details), the MIDI inputs and
 * panic. The computer keyboard always plays, whatever has the focus, except in text fields; with shift, at velocity
 * 127. With an effect's loop source, Space plays and stops the loop.
 */
export class LabApp extends LitElement {
  static properties = {
    narrow: { type: Boolean, reflect: true },
    tiny: { type: Boolean, reflect: true },
  };
  /** The nav bar on one line: the picker and MIDI go into the menu, the status keeps its dot. */
  declare narrow: boolean;
  /** Narrower still: the wordmark alone, "lab" only for screen readers. */
  declare tiny: boolean;

  #state = new StoreController(this, store);
  #caps = new StoreController(this, keycaps.store);
  #narrowQuery = matchMedia(`(max-width: ${NARROW}px)`);
  #tinyQuery = matchMedia(`(max-width: ${TINY}px)`);

  static styles = [
    base,
    css`
      :host {
        /* the docked output's viewers: a share of the window's height, within reason; the dock is 53 px more (its
           toolbar, gap, padding and rule) */
        --dock-view-h: clamp(64px, 16svh, 180px);
        --dock-h: calc(var(--dock-view-h) + 53px);
        display: block;
        max-width: 1240px;
        margin: 0 auto;
        padding: var(--s3) var(--s4) var(--s7);
      }
      header.top {
        display: flex;
        align-items: center;
        gap: var(--s3);
        flex-wrap: nowrap;
        padding-bottom: var(--s3);
        border-bottom: 1px solid var(--rule);
      }
      /* option C: the wordmark's letters and "lab" centred on the line through the picker's text (model/brand.ts;
         the page measures the fonts and sets the offsets; these are Chrome's numbers for Archivo) */
      .brand {
        --logo-top: ${unsafeCSS(BRAND.logoTop.toFixed(2))}px;
        --word-top: ${unsafeCSS(BRAND.wordTop.toFixed(2))}px;
        display: inline-flex;
        align-items: flex-start;
        gap: var(--s2);
        height: 36px;
        margin-right: var(--s2);
        flex: none;
      }
      .brand picture {
        margin-top: var(--logo-top);
      }
      /* the image is the wordmark's letters, nothing above or below them */
      .brand img {
        height: ${unsafeCSS((ARCHIVO.logoH * LETTERS).toFixed(2))}px;
        width: auto;
        display: block;
      }
      .brand .word {
        margin-top: var(--word-top);
        font-stretch: 87.5%;
        font-weight: 700;
        font-size: 1.125rem;
        line-height: 1;
        letter-spacing: -0.015em;
      }
      .burger {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 36px;
        height: 36px;
        padding: 0;
        border: 0;
        border-radius: var(--radius-key);
        background: transparent;
        color: var(--ink);
        cursor: pointer;
        flex: none;
      }
      .burger:hover {
        background: var(--surface-2);
      }
      .burger svg {
        width: 18px;
        height: 18px;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.8;
        stroke-linecap: round;
      }
      /* popovers are sheets anchored by script (anchorPopover): every engine's UA geometry neutralised */
      [popover] {
        position: fixed;
        inset: auto;
        margin: 0;
        height: auto;
        max-height: min(70vh, 560px);
        border: 1px solid var(--rule);
        border-radius: 10px;
        background: var(--surface);
        color: var(--ink);
        box-shadow: 0 12px 32px -12px rgb(0 0 0 / 0.35);
      }
      #menu {
        width: min(280px, calc(100vw - 32px));
        max-height: min(70vh, 480px);
        padding: 0;
        overflow: hidden;
        font-size: var(--text-sm);
      }
      #menu:popover-open {
        display: flex;
        flex-direction: column;
        justify-content: flex-start;
      }
      #menu .list {
        flex: 0 1 auto;
        min-height: 0;
        overflow-y: auto;
        padding: var(--s1);
        outline: none;
      }
      #menu .group {
        padding: var(--s2) var(--s3) var(--s1);
      }
      #menu [role="option"] {
        display: flex;
        align-items: center;
        gap: var(--s2);
        min-height: 44px;
        padding: 0 var(--s3);
        border-radius: var(--radius-key);
        cursor: pointer;
        outline: none;
        user-select: none;
        -webkit-tap-highlight-color: transparent;
      }
      #menu [role="option"]:hover,
      #menu [role="option"]:focus-visible {
        background: var(--surface-2);
      }
      #menu [role="option"]:focus-visible {
        box-shadow: inset 0 0 0 2px var(--focus);
      }
      /* the current engine: its blue dot and a heavier name, nothing else (as the snapshots menu) */
      #menu [role="option"][aria-selected="true"] {
        font-weight: 600;
      }
      #menu .mark {
        width: 8px;
        height: 8px;
        flex: none;
        border-radius: 50%;
      }
      #menu [aria-selected="true"] .mark {
        background: var(--blue-fill);
      }
      #menu .name {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .pill {
        display: inline-block;
        flex: none;
        padding: 1px 7px;
        border: 1px solid var(--rule-strong);
        border-radius: 999px;
        font-stretch: 75%;
        font-weight: 600;
        font-size: var(--text-xs);
        line-height: 1.3;
        letter-spacing: 0.04em;
        color: var(--ink-2);
        vertical-align: middle;
      }
      /* the engine's state: a solid pill, grey in development, yellow experimental, green released; ink text */
      .state {
        display: inline-block;
        flex: none;
        padding: 1px 7px;
        border-radius: 999px;
        background: var(--grey-fill);
        color: var(--on-grey);
        font-stretch: 75%;
        font-weight: 700;
        font-size: var(--text-xs);
        line-height: 1.3;
        letter-spacing: 0.04em;
        vertical-align: middle;
      }
      .state.experimental {
        background: var(--yellow-fill);
        color: var(--on-yellow);
      }
      .state.released {
        background: var(--green-fill);
        color: var(--on-grey);
      }
      #menu .foot {
        display: flex;
        align-items: center;
        gap: var(--s2);
        flex: none;
        min-height: 40px;
        padding: 0 var(--s4);
        border-top: 1px solid var(--rule);
      }
      :host([narrow]) .status .text {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
      }
      /* phones: the dot 12 px after "lab", its 32 px tap target flush with the word */
      :host([narrow]) .brand {
        margin-right: 0;
      }
      :host([narrow]) .status {
        width: 32px;
        margin-left: calc(-1 * var(--s3));
        justify-content: center;
        padding: 0;
      }
      /* the smallest screens: the wordmark alone ("lab" stays for screen readers) */
      :host([tiny]) .brand .word {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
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
        position: relative;
        display: inline-flex;
        align-items: center;
        gap: var(--s2);
        height: 36px;
        padding: 0 var(--s2);
        flex: none;
        border: 0;
        border-radius: var(--radius-key);
        background: transparent;
        cursor: pointer;
        white-space: nowrap;
      }
      /* all well: the green dot says it (the name still does, for screen readers) */
      .status.dot-only {
        width: 32px;
        justify-content: center;
        padding: 0;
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
        width: min(560px, calc(100vw - 32px));
        overflow: auto;
        padding: var(--s3) var(--s4);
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
      .toast.over-dock {
        bottom: calc(var(--dock-h) + var(--s3));
      }
      /* the output docked: a row stuck to the bottom of the window, as wide as the page */
      .dock {
        position: sticky;
        bottom: 0;
        z-index: 5;
        box-sizing: border-box;
        min-height: var(--dock-h);
        margin: var(--s6) calc(-1 * var(--s4)) calc(-1 * var(--s7));
        padding: var(--s2) var(--s4) var(--s3);
        border-top: 1px solid var(--rule-strong);
        background: var(--bg);
        box-shadow: 0 -10px 24px -18px rgb(0 0 0 / 0.35);
      }
      .stage {
        container-type: inline-size;
        --dev-w: max(100cqi, ${unsafeCSS(DEVICE_MIN)}px);
        display: grid;
        gap: var(--s4);
      }
      .facts {
        padding-top: var(--s3);
        min-width: 0;
      }
      h1 {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s1) var(--s3);
        font-size: var(--text-3xl);
        margin-bottom: var(--s2);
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
      /* an effect under test: its FX block right after the header, as the OP-Z is for a synth */
      .fx-main {
        display: grid;
      }
      .device oz-opz {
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
      /* the tweaks and the tables, between the engine and the OP-Z: the stage's gap spaces them, and two folds in a row
       * stack as the sections below do */
      .stage > details {
        margin-top: 0;
      }
      .stage > details + details {
        margin-top: calc(-1 * var(--s4));
      }
      /* the last fold sits right on the OP-Z, as folds sit on each other */
      .stage > details:last-of-type {
        margin-bottom: calc(-1 * var(--s4));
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

  constructor() {
    super();
    this.narrow = this.#narrowQuery.matches;
    this.tiny = this.#tinyQuery.matches;
  }

  #media = () => {
    this.narrow = this.#narrowQuery.matches;
    this.tiny = this.#tinyQuery.matches;
  };

  /** The fonts' own metrics, once they are loaded, for the brand's placement. */
  async #measureBrand(): Promise<void> {
    await document.fonts.ready;
    const c = document.createElement("canvas").getContext("2d");
    if (!c) return;
    c.font = "400 14px Archivo";
    const x = c.measureText("x");
    c.font = "700 18px Archivo";
    c.fontStretch = "semi-condensed";
    const w = c.measureText("lab");
    if (!x.fontBoundingBoxAscent || !w.fontBoundingBoxAscent) return;
    const b = brandPlacement({
      ...ARCHIVO,
      select: {
        ascent: x.fontBoundingBoxAscent,
        descent: x.fontBoundingBoxDescent,
        xHeight: x.actualBoundingBoxAscent,
      },
      word: {
        ascent: w.fontBoundingBoxAscent,
        descent: w.fontBoundingBoxDescent,
        size: 18,
        inkAscent: w.actualBoundingBoxAscent,
      },
    });
    const brand = this.renderRoot.querySelector<HTMLElement>(".brand");
    brand?.style.setProperty("--logo-top", `${b.logoTop.toFixed(2)}px`);
    brand?.style.setProperty("--word-top", `${b.wordTop.toFixed(2)}px`);
  }

  firstUpdated(): void {
    void this.#measureBrand();
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.#narrowQuery.addEventListener("change", this.#media);
    this.#tinyQuery.addEventListener("change", this.#media);
    addEventListener("keydown", this.#keydown, { capture: true });
    addEventListener("keyup", this.#keyup, { capture: true });
    addEventListener("blur", this.#blur);
    addEventListener("pointerdown", this.#firstGesture, { capture: true });
    void keycaps.read();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#narrowQuery.removeEventListener("change", this.#media);
    this.#tinyQuery.removeEventListener("change", this.#media);
    removeEventListener("keydown", this.#keydown, { capture: true });
    removeEventListener("keyup", this.#keyup, { capture: true });
    removeEventListener("blur", this.#blur);
    removeEventListener("pointerdown", this.#firstGesture, { capture: true });
  }

  /** The first click anywhere starts the audio (browsers wait for a gesture); a key press does too (noteOn). */
  #firstGesture = () => {
    if (store.value.audio === "off") void lab.startAudio();
  };

  /**
   * Space plays and stops an effect's loop source, as a DAW's transport, whatever has the focus but a text field or
   * a popover (the phone's menu picks an engine with it).
   */
  #isLoopSpace(e: KeyboardEvent): boolean {
    return (
      e.code === "Space" &&
      lab.isFxMode &&
      store.value.source.kind === "loop" &&
      !e.composedPath().some((n) => n instanceof HTMLElement && n.hasAttribute("popover"))
    );
  }

  /** Captured on the window before any control sees it: the playing keys never reach a knob or a select. */
  #keydown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || isTextField(e)) return;
    if (!e.shiftKey && !e.getModifierState?.("CapsLock")) keycaps.learn(e.code, e.key);
    if (this.#isLoopSpace(e)) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) lab.setLoop(!store.value.loop.playing);
      return;
    }
    const key = KEYBOARD[e.code];
    const oct = OCTAVE_KEYS[e.code];
    if (key !== undefined || oct) {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if (key !== undefined) lab.keyDown(key, keyVelocity(e.shiftKey));
      else lab.setOctave(store.value.octave + oct!);
      return;
    }
    if (e.code === "Escape") lab.panic();
  };

  #keyup = (e: KeyboardEvent) => {
    /* a focused button would take Space's key-up as a click */
    if (!isTextField(e) && this.#isLoopSpace(e)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const key = KEYBOARD[e.code];
    if (key === undefined) return;
    lab.keyUp(key);
    if (!isTextField(e)) e.stopPropagation();
  };

  #blur = () => lab.releaseKeys();

  #facts() {
    const e = lab.engine;
    if (!e) return html`<p class="note">No engine: <code>npm run opz -- new NAME --kind synth</code>.</p>`;
    const m = e.manifest;
    return html`
      <h1>${e.name}${pill(e)}${statusPill(e)}</h1>
      <p class="summary">${m.summary}</p>
      <dl>
        <dt class="label">kind</dt>
        <dd class="data">${e.kind}</dd>
        <dt class="label">version</dt>
        <dd class="data" data-fact="version">
          ${m.engine_version}${
            m.plug?.version !== undefined && m.plug.version !== m.engine_version
              ? html`<span title="plug.version differs from engine_version: raise them together"> · plug ${m.plug.version}</span>`
              : ""
          }
        </dd>
        <dt class="label">folder</dt>
        <dd class="data">${e.dir}</dd>
      </dl>
    `;
  }

  #status() {
    const s = this.#state.value;
    const meter = lab.meter;
    const st = labStatus({
      building: s.building,
      build: s.build,
      refused: s.loaded && !s.loaded.ok && !s.loaded.crashed ? (s.loaded.error ?? "refused") : undefined,
      crash: s.crash,
      labError: s.labError?.message,
      abiErrors: meter?.errors ?? 0,
      abiWarnings: meter?.warnings ?? 0,
      contract: s.contract.length,
    });
    return html`<button
        class="status label ${st.tone === "green" ? "dot-only" : ""}"
        popovertarget="checks"
        aria-label=${`build and checks: ${st.text}`}
        title="the build, the ABI checks and the engine contract"
      >
        <span class="dot ${st.tone}"></span>${st.tone === "green" ? "" : html`<span class="text">${st.text}</span>`}
      </button>
      <div id="checks" popover @beforetoggle=${this.#placeChecks}><lab-log></lab-log></div>`;
  }

  /** The checks popover opens under the status button. */
  #placeChecks = (e: Event) => {
    if ((e as ToggleEvent).newState !== "open") return;
    anchorPopover(e.target as HTMLElement, this.renderRoot.querySelector<HTMLElement>(".status"), "left");
  };

  /** The menu: a sheet under the burger, right-aligned to it; focus goes to the current engine once it shows. */
  #placeMenu = (e: Event) => {
    if ((e as ToggleEvent).newState !== "open") return;
    anchorPopover(e.target as HTMLElement, this.renderRoot.querySelector<HTMLElement>(".burger"), "right");
  };

  #menuToggled = (e: Event) => {
    if ((e as ToggleEvent).newState !== "open") return;
    const list = this.renderRoot.querySelector<HTMLElement>("#menu .list");
    const current =
      list?.querySelector<HTMLElement>('[aria-selected="true"]') ?? list?.querySelector<HTMLElement>('[role="option"]');
    current?.focus();
  };

  #chooseEngine(id: string): void {
    this.renderRoot.querySelector<HTMLElement>("#menu")?.hidePopover();
    this.renderRoot.querySelector<HTMLElement>(".burger")?.focus();
    if (id !== this.#state.value.engineId) void lab.selectEngine(id);
  }

  /** Arrows, Home and End move between the engines, Enter or Space picks one (Escape closes: the popover's own). */
  #menuKey = (e: KeyboardEvent) => {
    const options = [...(this.renderRoot.querySelectorAll<HTMLElement>('#menu [role="option"]') ?? [])];
    const at = options.indexOf(e.composedPath()[0] as HTMLElement);
    const go = (i: number) => {
      e.preventDefault();
      options[Math.max(0, Math.min(options.length - 1, i))]?.focus();
    };
    switch (e.key) {
      case "ArrowDown":
        return go(at + 1);
      case "ArrowUp":
        return go(at - 1);
      case "Home":
        return go(0);
      case "End":
        return go(options.length - 1);
      case "Enter":
      case " ":
        if (at < 0) return;
        e.preventDefault();
        this.#chooseEngine(options[at]!.dataset.id!);
        return;
    }
  };

  /** The narrow nav's menu: the same groups as the native picker, MIDI's state at the foot. */
  #menu() {
    const s = this.#state.value;
    const m = s.midi;
    return html`<div id="menu" popover @beforetoggle=${this.#placeMenu} @toggle=${this.#menuToggled}>
      <div class="list" role="listbox" aria-label="engine" @keydown=${this.#menuKey}>
        ${engineGroups(s.engines).map(
          (g) => html`<div role="group" aria-label=${g.kind}>
            <div class="group label" aria-hidden="true">${g.kind}</div>
            ${g.engines.map((x) => {
              const current = x.id === s.engineId;
              return html`<div
                role="option"
                tabindex=${current ? 0 : -1}
                aria-selected=${current ? "true" : "false"}
                data-id=${x.id}
                @click=${() => this.#chooseEngine(x.id)}
              >
                <span class="mark" aria-hidden="true"></span>
                <span class="name">${x.name}</span>
              </div>`;
            })}
          </div>`,
        )}
      </div>
      <div class="foot" title=${m.inputs.join(", ") || "no MIDI input"}>
        <span class="dot ${m.status === "on" && m.inputs.length ? "green" : ""}"></span>
        <span class="label">${midiLabel(m.status, m.inputs)}</span>
      </div>
    </div>`;
  }

  #picker() {
    const s = this.#state.value;
    return html`<span class="picker">
      <label class="visually-hidden" for="engine">engine</label>
      <select
        id="engine"
        @change=${(ev: Event) => {
          void lab.selectEngine((ev.target as HTMLSelectElement).value);
        }}
      >
        ${engineGroups(s.engines).map(
          (g) => html`<optgroup label=${g.kind}>
            ${g.engines.map((x) => html`<option value=${x.id} ?selected=${x.id === s.engineId}>${x.name}</option>`)}
          </optgroup>`,
        )}
      </select>
      <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 3.5 L5 7 L8.5 3.5" /></svg>
    </span>`;
  }

  #midi() {
    const m = this.#state.value.midi;
    return html`<span class="midi label" title=${m.inputs.join(", ") || "no MIDI input"}>${midiLabel(m.status, m.inputs)}</span>`;
  }

  #section(name: keyof Sections, title: string, body: unknown) {
    const open = this.#state.value.sections[name];
    return html`<details
      ?open=${open}
      @toggle=${(e: Event) => lab.setSection(name, (e.target as HTMLDetailsElement).open)}
    >
      <summary>
        <svg viewBox="0 0 14 14" aria-hidden="true"><path d="M5 2.5 L9.5 7 L5 11.5" /></svg>
        <h2>${title}</h2>
      </summary>
      <div class="body">${open ? body : ""}</div>
    </details>`;
  }

  /**
   * The OP-Z and its rows for the track the keys play: the engine's, or in FX-engine mode its source synth's (lead).
   */
  #device() {
    const s = this.#state.value;
    const fxMode = lab.isFxMode;
    const e = fxMode ? lab.sourceEngine : lab.engine;
    const track = lab.playTrack;
    const bytes = lab.bytesOf(track);
    const flags = e?.manifest.plug?.flags ?? 0;
    const opts = { p1Bipolar: !!(flags & 0x08), p2Bipolar: !!(flags & 0x10), fx: e?.kind === "fx" };
    const defaults = e ? startBytes(e.presets, e.kind, track) : bytes;
    const caps = this.#caps.value.caps;
    const keys = (...codes: string[]) => codes.map((c) => html`<kbd>${(caps[c] ?? "").toUpperCase()}</kbd>`);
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
    return html`<section class="device" aria-label="op-z">
        <oz-opz
          .dials=${dials}
          .held=${s.held}
          .octave=${s.octave}
          .drum=${e?.kind === "drum"}
          .engine=${e?.name ?? ""}
          @dial=${(ev: CustomEvent<{ index: number; value: number }>) =>
            lab.setParam(track, [P.p1, P.p2, P.filter, P.resonance][ev.detail.index]!, ev.detail.value)}
          @key-down=${(ev: CustomEvent<{ index: number; velocity?: number }>) =>
            lab.keyDown(ev.detail.index, ev.detail.velocity)}
          @key-up=${(ev: CustomEvent<{ index: number }>) => lab.keyUp(ev.detail.index)}
          @octave=${(ev: CustomEvent<{ delta: number }>) => lab.setOctave(s.octave + ev.detail.delta)}
        ></oz-opz>
      </section>
      <p class="hint">
        ${keys("KeyA")}–${keys("Quote")} white keys from F, ${keys("KeyW", "KeyE", "KeyR")} · ${keys("KeyY", "KeyU")} ·
        ${keys("KeyO", "KeyP", "BracketLeft")} black keys, <kbd>Shift</kbd> + key velocity 127, ${keys("KeyZ")}
        ${keys("KeyX")} octave, <kbd>Esc</kbd> all notes off.
      </p>
      <lab-rows
        .bytes=${bytes}
        .defaults=${defaults}
        .fx=${e?.kind === "fx"}
        .arp=${e?.kind === "synth" && track === TRACK.arp}
        @param=${(ev: CustomEvent<{ index: number; value: number }>) =>
          lab.setParam(track, ev.detail.index, ev.detail.value)}
      ></lab-rows>`;
  }

  render() {
    const s = this.#state.value;
    const fxMode = lab.isFxMode;
    /* an effect on the tape or master: its block on top, FX1 and FX2 in their own folding section after its source */
    const ownBlock = fxMode && (s.track === TRACK.tape || s.track === TRACK.master);
    return html`
      <header class="top">
        <span class="brand">
          <picture>
            <source srcset=${logoDark} media="(prefers-color-scheme: dark)" />
            <img src=${logo} alt="zoon" width="73" height="18" />
          </picture>
          <span class="word">lab</span>
        </span>
        ${this.narrow ? "" : this.#picker()}
        ${this.#status()}
        <span class="grow"></span>
        ${this.narrow ? "" : this.#midi()}
        <button class="btn small" @click=${() => lab.panic()} title="stop the loop, cut every note and clear effect tails (Esc)">
          panic
        </button>
        ${
          this.narrow
            ? html`<button class="burger" popovertarget="menu" aria-label="menu" aria-haspopup="listbox" title="engine and MIDI">
                  <svg viewBox="0 0 18 18" aria-hidden="true"><path d="M3 5h12M3 9h12M3 13h12" /></svg>
                </button>
                ${this.#menu()}`
            : ""
        }
      </header>
      <p class="notice" aria-live="polite">${s.audioMessage || s.notice}</p>
      ${s.toast ? html`<div class="toast ${s.output.docked ? "over-dock" : ""}" role="status">${s.toast.text}</div>` : ""}
      <main>
        <div class="stage">
          <section class="facts" aria-label="engine">${this.#facts()}</section>
          ${
            lab.engine?.manifest.tweaks?.length
              ? this.#section(
                  "tweaks",
                  "tweaks",
                  html`<section class="tweaks" aria-label="tweaks"><lab-tweaks></lab-tweaks></section>`,
                )
              : ""
          }
          ${lab.engine?.manifest.tables?.length ? this.#section("tables", "tables", html`<lab-tables></lab-tables>`) : ""}
          ${lab.engine?.samples && !fxMode ? this.#section("sample", "sample", html`<lab-sample></lab-sample>`) : ""}
          ${lab.engine?.manifest.genome ? this.#section("genome", "genome", html`<lab-genome></lab-genome>`) : ""}
          ${
            fxMode
              ? html`<section class="fx-main" aria-label="fx">
                  <lab-fx .only=${ownBlock ? "engine" : undefined}></lab-fx>
                </section>`
              : this.#device()
          }
        </div>
        ${this.#section("presets", "presets", html`<lab-presets></lab-presets>`)}
        ${
          fxMode
            ? html`${this.#section(
                "synth",
                "synth",
                html`<div class="stage">
                  <lab-source></lab-source>
                  ${s.source.kind === "engine" && lab.sourceEngine ? this.#device() : ""}
                </div>`,
              )}
              ${ownBlock ? this.#section("fx", "fx", html`<lab-fx .only=${"sends"}></lab-fx>`) : ""}`
            : this.#section("fx", "fx", html`<lab-fx></lab-fx>`)
        }
        ${this.#section("global", "global", html`<lab-global></lab-global>`)}
        ${s.output.docked ? "" : this.#section("output", "output", html`<lab-scope></lab-scope>`)}
      </main>
      ${s.output.docked ? html`<aside class="dock" aria-label="output"><lab-scope compact></lab-scope></aside>` : ""}
    `;
  }
}

customElements.define("lab-app", LabApp);

declare global {
  interface HTMLElementTagNameMap {
    "lab-app": LabApp;
  }
}
