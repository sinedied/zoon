import catalog from "virtual:zoon-catalog";
import { css, html, LitElement, nothing, svg } from "lit";
import { live } from "lit/directives/live.js";
import { COMMUNITY_URL } from "../../services/community.ts";
import {
  docSections,
  documented,
  docView,
  type EngineDocView,
  GROUP_TITLES,
  iconMask,
  type KeyMapView,
  type KnobView,
  type NoteView,
  type PageName,
  type PageView,
  type ParamView,
} from "../../services/engine-docs.ts";
import { app } from "../../state/app.ts";
import { player } from "../../state/player.ts";
import { StoreController } from "../../state/store.ts";
import { base } from "../../styles/shared.ts";
import "../oz-dial.ts";

/** The dev server previews engines in progress (with their status); a build documents released engines only. */
const PREVIEW = import.meta.env.DEV;

/** Each page's LED on the OP-Z. */
const LEDS: Record<PageName, string> = {
  sound: "--led-white",
  envelope: "--led-green",
  lfo: "--led-purple",
  mix: "--led-orange",
  track: "--key-off",
};

/** Each page's name; the hold-track page under the button held. */
const TITLES: Record<PageName, string> = {
  sound: "sound",
  envelope: "envelope",
  lfo: "lfo",
  mix: "mix",
  track: "hold track",
};

/** A zone's values: `254` for a single one, `0–127` for a stretch. */
const range = (z: { from: number; to: number }) => (z.from === z.to ? `${z.from}` : `${z.from}–${z.to}`);

/**
 * Engines: the manual of zoon's released engines, laid out like teenage engineering's OP-Z guide (reference § 24.1):
 * sections of synths, drums, fx, tape fx and master fx; each engine a printed spec (name, type, icon, P1 and P2 on their green
 * and blue dials) beside what its knobs do and what its keys play. `#/engines/<name>` scrolls to one. The community's
 * engines follow in their own part, listed only while the header's switch shows them: their pills under zoon's, their
 * cards signed by their author.
 */
export class OzEnginesView extends LitElement {
  static properties = { engine: { type: String } };
  /** The engine the route points at. */
  declare engine: string;

  #app = new StoreController(this, app.store);
  /** The engine the route pointed at, once scrolled to (it may appear only once the community engines are shown). */
  #scrolledTo = "";

  /** The engine tried: the page re-renders when it changes, not on every key the player plays. */
  #trying: string | null = player.store.value.name;
  #unsubscribe: (() => void) | null = null;

  static styles = [
    base,
    css`
      /*
       * Widths from the outside in, never from the content: the knob pages and the keyboards are containers, and Chrome
       * lays a container out again for each intrinsic-size pass of every auto-width grid above it, so on a narrow page
       * (one column) the nested measures multiplied into seconds and hung the tab
       */
      :host {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        contain: inline-size;
        gap: var(--s6);
        max-width: 1000px;
        /* the OP-Z's keys: physical, the same in both themes */
        --white-key: #dcdddf;
        --white-key-edge: #b4b6ba;
        --white-key-led: #9a9ca0;
        --black-key: #3a3b3f;
        --black-key-ink: #f4f4f3;
      }
      h1 {
        font-size: var(--text-3xl);
      }
      /* the title, then the community switch beside it */
      .head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s3) var(--s5);
      }
      /* centred on the title's lowercase letters, a little under its line box's centre */
      .head .switch {
        translate: 0 3px;
      }
      .lede {
        max-width: 62ch;
        color: var(--ink-2);
      }
      .lede a {
        color: var(--ink);
        text-decoration: underline;
        text-decoration-thickness: 1px;
        text-underline-offset: 0.18em;
      }
      .link {
        border: 0;
        padding: 0;
        background: none;
        font: inherit;
        color: var(--ink);
        text-decoration: underline;
        text-decoration-thickness: 1px;
        text-underline-offset: 0.18em;
        cursor: pointer;
      }
      /* the community's pills, right under zoon's: a quiet label and a hairline, then the same pills */
      .more {
        display: grid;
        gap: var(--s2);
        margin-top: calc(-1 * var(--s4));
      }
      .more .sep {
        display: flex;
        align-items: center;
        gap: var(--s3);
        font-stretch: 75%;
        font-weight: 700;
        font-size: var(--text-xs);
        letter-spacing: 0.04em;
        color: var(--ink-3);
      }
      .more .sep::after {
        content: "";
        flex: 1;
        height: 1px;
        background: var(--rule);
      }
      /* the community's part: its title over a heavy rule, its line, then its kinds */
      .part {
        display: grid;
        gap: var(--s3);
        padding-top: var(--s5);
        border-top: 3px solid var(--ink);
      }
      /* the community engines hidden: one line inviting to them, under a hairline after the last engine */
      .invite {
        max-width: none;
        padding-top: var(--s5);
        border-top: 1px solid var(--rule);
      }
      .part h2 {
        font-size: var(--text-2xl);
        padding: 0;
        border: 0;
      }

      /* the index: every engine's icon, one tap from its spec */
      .index {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s2);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .index a {
        display: grid;
        grid-template-columns: 28px auto;
        width: var(--pill, auto);
        max-width: 100%;
        align-items: center;
        gap: 0 var(--s2);
        min-height: var(--tap);
        padding: var(--s1) var(--s3) var(--s1) var(--s2);
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink);
        text-decoration: none;
        transition: border-color var(--t-fast) var(--ease-out);
      }
      .index a:hover {
        border-color: var(--ink);
      }
      .index .art,
      .index .blank {
        grid-row: span 2;
        width: 28px;
        height: 28px;
      }
      .index .blank {
        border: 1px dashed var(--rule);
      }
      .index b {
        font-stretch: 87.5%;
        font-size: var(--text-sm);
        line-height: 1.1;
      }
      .index .label {
        line-height: 1.1;
      }

      section {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: var(--s4);
      }
      h2 {
        font-size: var(--text-xl);
        padding-bottom: var(--s2);
        border-bottom: 1px solid var(--rule-strong);
      }
      .engines {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: var(--s6);
      }

      /* one engine: the printed spec beside its details */
      article {
        display: grid;
        gap: var(--s4);
        scroll-margin-top: 88px;
      }
      @media (min-width: 640px) {
        article {
          grid-template-columns: 248px minmax(0, 1fr);
          gap: var(--s5);
          align-items: start;
        }
        .spec {
          position: sticky;
          top: 88px;
        }
      }

      .spec {
        display: grid;
        grid-template-columns: 1fr 1fr;
        border: 1px solid var(--rule-strong);
        background: var(--surface);
        max-width: 320px;
      }
      .spec > * {
        grid-column: 1 / -1;
      }
      /* the name bar: the name, its status, then try */
      .spec .bar-title {
        display: flex;
        background: var(--key);
        color: var(--key-ink);
      }
      .spec h3 {
        flex: 1;
        min-width: 0;
        padding: var(--s2) var(--s2) var(--s2) var(--s3);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--s2);
        font-size: var(--text-md);
        font-stretch: 87.5%;
        letter-spacing: 0;
      }
      .spec .type {
        padding: var(--s2) var(--s3);
        font-size: var(--text-sm);
        color: var(--ink-2);
        border-bottom: 1px solid var(--rule-strong);
      }
      .spec .art,
      .spec .blank {
        aspect-ratio: 3 / 2;
        margin: var(--s4) var(--s5);
      }
      .spec .art {
        background: currentColor;
      }
      /* a community engine's author signs the icon panel, in its corner */
      .spec .sig {
        justify-self: end;
        margin: calc(-1 * var(--s4)) var(--s3) var(--s2);
        font-stretch: 75%;
        font-weight: 600;
        font-size: var(--text-xs);
        letter-spacing: 0.02em;
        color: var(--ink-3);
        text-decoration: none;
      }
      .spec .sig:hover {
        color: var(--ink);
      }
      .spec .blank {
        border: 1px dashed var(--rule);
      }
      .spec .dial,
      .spec .knob {
        grid-column: auto;
        display: flex;
        justify-content: center;
        border-top: 1px solid var(--rule-strong);
      }
      .spec .dial {
        padding: var(--s3) 0;
      }
      .spec .knob {
        padding: var(--s2) var(--s2);
        font-stretch: 87.5%;
        font-weight: 600;
        font-size: var(--text-sm);
        text-align: center;
        overflow-wrap: anywhere;
      }
      .spec .dial.first,
      .spec .knob.first {
        border-right: 1px solid var(--rule-strong);
      }
      .spec .knob.unused {
        align-items: center;
      }
      .spec .knob .bar {
        width: 1.5em;
        height: 2px;
        background: var(--ink-3);
      }
      /* try it: part of the bar, its right end, the bar's colours inverted while it plays */
      .spec .try {
        flex: none;
        min-height: 0;
        padding: 0 var(--s3);
        gap: 6px;
        border: 0;
        border-radius: 0;
        font-size: var(--text-xs);
        color: var(--key-ink);
      }
      .spec .try:hover {
        background: color-mix(in srgb, var(--key-ink) 14%, transparent);
      }
      .spec .try:active {
        transform: none;
      }
      .spec .try svg {
        flex: none;
      }
      .spec .try[aria-pressed="true"] {
        background: var(--key-ink);
        color: var(--key);
        /* the spec's hairline under it: its fill is the paper of the row below */
        box-shadow: inset 0 -1px 0 var(--rule-strong);
      }
      .art {
        -webkit-mask: var(--icon) center / contain no-repeat;
        mask: var(--icon) center / contain no-repeat;
        background: currentColor;
        color: var(--ink);
      }

      .details {
        display: grid;
        gap: var(--s4);
        min-width: 0;
      }
      .summary {
        max-width: 62ch;
      }
      /* a solid pill on the name bar: grey in development, yellow experimental */
      .status {
        display: inline-flex;
        padding: 1px var(--s2);
        border-radius: var(--radius-round);
        background: var(--grey-fill);
        color: var(--on-grey);
        font-stretch: 75%;
        font-weight: 700;
        font-size: var(--text-xs);
      }
      .status.experimental {
        background: var(--yellow-fill);
        color: var(--on-yellow);
      }

      /* what each knob does, page by page: the page's LED by its name, a bar of its light down its knobs */
      .pages {
        display: grid;
        gap: var(--s4);
        container-type: inline-size;
      }
      .page {
        display: grid;
        grid-template-columns: 12px minmax(0, 1fr);
        grid-template-rows: auto 1fr;
        gap: 0 var(--s3);
      }
      .led {
        grid-area: 1 / 1;
        align-self: center;
        width: 12px;
        height: 12px;
        border-radius: 50%;
        background: var(--c);
      }
      .page h4 {
        grid-area: 1 / 2;
        margin: 0;
        font-stretch: 87.5%;
        font-weight: 700;
        font-size: var(--text-sm);
      }
      .bar {
        grid-area: 2 / 1;
        justify-self: center;
        width: 4px;
        margin-top: 6px;
        border-radius: 2px;
        background: var(--c);
      }

      /* one knob a row: its dial, the engine's name over the OP-Z's, one line, its zones */
      .rows {
        grid-area: 2 / 2;
        margin: 2px 0 0;
      }
      .row {
        display: grid;
        grid-template-columns: 20px 6.5rem minmax(0, 1fr);
        gap: 0 var(--s3);
        padding: var(--s2) 0;
        border-top: 1px solid var(--rule);
      }
      .row:first-child {
        border-top: 0;
      }
      .row oz-dial {
        grid-area: 1 / 1;
        margin-top: 1px;
      }
      .row dt {
        grid-row: 1 / span 2;
        grid-column: 2;
        display: grid;
        align-content: start;
        line-height: 1.2;
      }
      .row dt b {
        font-stretch: 87.5%;
        font-size: var(--text-md);
        overflow-wrap: anywhere;
      }
      .row dd {
        min-width: 0;
        margin: 0;
      }
      .row .text {
        grid-area: 1 / 3;
        padding-top: 1px;
        color: var(--ink-2);
        font-size: var(--text-sm);
        line-height: 1.4;
        max-width: 62ch;
      }

      /* a knob's zones as chips as wide as their share of its travel; a name too long ends in an ellipsis */
      .row .zones {
        grid-area: 2 / 3;
        display: grid;
        grid-template-columns: var(--fit, var(--cols));
        gap: 0 2px;
        margin-top: 6px;
      }
      /* too many ranges for one line: even chips, wrapped */
      .row .zones.wrap {
        row-gap: 2px;
      }
      /* a narrow page: the strip runs under the name too, so four ranges still fit */
      @container (width < 400px) {
        .row .zones {
          grid-area: 3 / 2 / auto / -1;
        }
      }
      .zones > span {
        display: flex;
        align-items: baseline;
        column-gap: 4px;
        min-width: 0;
        padding: 3px 5px;
        border-radius: 2px;
        background: var(--surface);
        line-height: 1.2;
      }
      /* every range under its name, as soon as one chip can't hold both on a line */
      .zones.stack > span {
        flex-direction: column;
        align-items: stretch;
      }
      .zones b {
        min-width: 0;
        font-stretch: 87.5%;
        font-size: var(--text-sm);
        color: var(--ink);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .zones .label {
        white-space: nowrap;
      }
      /* a play mode: its dial LED's colour before its name */
      .zones .mode {
        flex: none;
        align-self: center;
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--m);
      }
      @media (prefers-color-scheme: dark) {
        .zones > span {
          background: var(--surface-2);
        }
      }

      /*
       * the keys as the OP-Z prints them: round caps, the black ones numbered and a half step up between the white
       * ones, each key's name under it; on a narrow page the second octave goes under the first. A page of its own,
       * under a grey LED, with one row as a knob's: a key cap for the dial, what the keys set, its line, the keys
       */
      .page.keys {
        --c: var(--white-key-led);
      }
      .row .key {
        grid-area: 1 / 1;
        margin-top: 1px;
      }
      .key .cap {
        fill: var(--white-key);
        stroke: var(--ink);
        stroke-width: 9;
      }
      .key .dot {
        fill: var(--white-key-led);
      }
      .row .board {
        grid-area: 2 / 1 / auto / -1;
        margin-top: var(--s2);
        container-type: inline-size;
      }
      /*
       * a key is two columns of 17 to 21px: the space between the caps shrinks (17px still fits a name's longest word,
       * "ratchet"), keeping the two octaves side by side down to 476px; narrower, they stack on 14 columns of up to 21px.
       * A cap (18px) is centred on its key, a column from its start: the keyboard moves left by that inset so the first
       * cap lines up with the key icon and the page's title
       */
      .keyboard {
        --col: clamp(17px, 100cqi / 28, 21px);
        display: grid;
        grid-template-columns: repeat(28, var(--col));
        gap: 2px 0;
        margin: 0 0 0 calc(9px - var(--col));
        padding: 0;
        list-style: none;
      }
      .keyboard li {
        grid-area: var(--wide);
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 3px;
        min-width: 0;
        padding: 0 2px;
      }
      @container (width < 476px) {
        .keyboard {
          --col: min(21px, 100cqi / 14);
          grid-template-columns: repeat(14, var(--col));
        }
        .keyboard li {
          grid-area: var(--narrow);
        }
        .keyboard .second.black {
          margin-top: var(--s2);
        }
      }
      .keyboard .cap {
        display: grid;
        place-items: center;
        width: min(100%, 18px);
        aspect-ratio: 1;
        border-radius: 50%;
        font-stretch: 87.5%;
        font-weight: 600;
        font-size: 0.5625rem;
        line-height: 1;
      }
      .keyboard .white .cap {
        background: var(--white-key);
        box-shadow: inset 0 0 0 1px var(--white-key-edge);
      }
      /* a white key's LED */
      .keyboard .white .cap::after {
        content: "";
        width: 20%;
        aspect-ratio: 1;
        border-radius: 50%;
        background: var(--white-key-led);
      }
      .keyboard .black .cap {
        background: var(--black-key);
        color: var(--black-key-ink);
      }
      .keyboard .name {
        max-width: 100%;
        color: var(--ink-2);
        font-stretch: 75%;
        font-size: 0.6875rem;
        line-height: 1.1;
        text-align: center;
        overflow-wrap: break-word;
      }

      /*
       * a note: a page of its own under an unlit LED, folded until its title is pressed; the caret after the title
       * turns down when open, and the bar runs down what it holds
       */
      .note {
        --c: var(--key-off);
      }
      .note summary {
        display: grid;
        grid-template-columns: 12px minmax(0, 1fr);
        gap: 0 var(--s3);
        cursor: pointer;
        list-style: none;
      }
      .note summary::-webkit-details-marker {
        display: none;
      }
      .note h4 {
        display: flex;
        align-items: center;
        gap: var(--s1);
        margin: 0;
        font-stretch: 87.5%;
        font-weight: 700;
        font-size: var(--text-sm);
      }
      .caret {
        flex: none;
        width: 12px;
        height: 12px;
        fill: none;
        stroke: var(--ink-2);
        stroke-width: 1.75;
        stroke-linecap: round;
        stroke-linejoin: round;
        transition: transform var(--t-fast) var(--ease-out);
      }
      .note summary:hover .caret {
        stroke: var(--ink);
      }
      .note[open] .caret {
        transform: rotate(90deg);
      }
      .note .fold {
        display: grid;
        grid-template-columns: 12px minmax(0, 1fr);
        gap: 0 var(--s3);
      }
      .note .bar {
        grid-area: 1 / 1;
      }
      .note .rows {
        grid-area: 1 / 2;
        padding-top: var(--s2);
      }
      .note .rows > p {
        max-width: 62ch;
        margin: 0 0 var(--s3);
        color: var(--ink-2);
        font-size: var(--text-sm);
        line-height: 1.4;
      }
      .note .scroll {
        overflow-x: auto;
      }
      .note table {
        width: 100%;
        border-collapse: collapse;
        font-size: var(--text-sm);
        line-height: 1.35;
      }
      .note th,
      .note td {
        padding: var(--s1) var(--s3) var(--s1) 0;
        border-top: 1px solid var(--rule);
        text-align: left;
        vertical-align: top;
      }
      .note thead th {
        border-top: 0;
        padding-bottom: var(--s2);
        font-stretch: 87.5%;
        font-weight: 700;
        white-space: nowrap;
      }
      .note thead oz-dial {
        margin-right: 4px;
        vertical-align: -3px;
      }
      .note td {
        color: var(--ink-2);
      }
      .note tbody th {
        font-stretch: 87.5%;
        font-weight: 600;
        white-space: nowrap;
      }
      /* the second octave */
      .note tr.octave > * {
        border-top-color: var(--rule-strong);
      }

      .empty-state {
        display: grid;
        gap: var(--s3);
        padding: var(--s5) 0;
        border-top: 1px solid var(--rule-strong);
      }
      .empty-state h2 {
        font-size: var(--text-lg);
        padding: 0;
        border: 0;
      }
    `,
  ];

  constructor() {
    super();
    this.engine = "";
  }

  /** Resizes the index and restacks the zone strips when the page's width changes (shown, a phone turned, a window resized). */
  #width = -1;
  #resize = new ResizeObserver(([entry]) => {
    const width = entry?.contentRect.width ?? 0;
    if (width === this.#width) return;
    this.#width = width;
    requestAnimationFrame(() => {
      this.#sizeIndex();
      this.#fit();
    });
  });

  connectedCallback(): void {
    super.connectedCallback();
    this.#resize.observe(this);
    this.#unsubscribe = player.store.subscribe((s) => {
      if (s.name === this.#trying) return;
      this.#trying = s.name;
      this.requestUpdate();
    });
  }

  disconnectedCallback(): void {
    this.#resize.disconnect();
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    super.disconnectedCallback();
  }

  updated(changed: Map<string, unknown>): void {
    void document.fonts.ready.then(() => {
      this.#sizeIndex();
      this.#fit();
    });
    if (changed.has("engine")) this.#scrolledTo = "";
    if (this.engine && this.#scrolledTo !== this.engine) {
      const target = this.renderRoot.querySelector(`#engine-${CSS.escape(this.engine)}`);
      if (target) {
        target.scrollIntoView({ block: "start" });
        this.#scrolledTo = this.engine;
      }
    }
  }

  /** Gives every index link the width of the widest one of all indexes (left at its own width while hidden). */
  #sizeIndex() {
    const indexes = [...this.renderRoot.querySelectorAll<HTMLElement>(".index")];
    for (const index of indexes) index.style.removeProperty("--pill");
    const widths = indexes.flatMap((index) =>
      [...index.querySelectorAll("a")].map((a) => a.getBoundingClientRect().width),
    );
    const widest = Math.ceil(Math.max(0, ...widths));
    if (widest > 0) for (const index of indexes) index.style.setProperty("--pill", `${widest}px`);
  }

  /**
   * Puts a strip's ranges under their names when one chip can't hold its name and range on a line. Then each chip is
   * as wide as its share of the travel but at least as wide as its name and its range, when the strip has room for
   * them all; else at least as wide as its range (its name may end in an ellipsis); and when even the ranges can't
   * fit on one line, the chips wrap in even columns.
   */
  #fit() {
    for (const strip of this.renderRoot.querySelectorAll<HTMLElement>(".zones")) {
      strip.classList.remove("stack", "wrap");
      strip.style.removeProperty("--fit");
      // not laid out yet (a hidden page): the resize observer fits it once it has a width
      if (!strip.clientWidth) continue;
      const chips = [...strip.children] as HTMLElement[];
      const pad = (chip: HTMLElement) => {
        const style = getComputedStyle(chip);
        return Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
      };
      const tight = chips.some((chip) => {
        const name = chip.querySelector("b");
        const range = chip.querySelector(".label");
        if (!name || !range) return false;
        return name.scrollWidth + 4 + range.scrollWidth > chip.clientWidth - pad(chip) - 2;
      });
      if (!tight) continue;
      // measured on a line (stacked, a range stretches): a chip's name and range whole, or its range alone; a play
      // mode its dot and its name, or the start of it
      const widths = chips.map((chip) => {
        const range = chip.querySelector<HTMLElement>(".label")?.scrollWidth;
        const name = chip.querySelector<HTMLElement>("b")?.scrollWidth ?? 0;
        const floor = (need: number) => Math.ceil(need + pad(chip) + 1);
        return range === undefined
          ? { whole: floor(10 + name), least: floor(10 + Math.min(name, 24)) }
          : { whole: floor(Math.max(name, range)), least: floor(range) };
      });
      strip.classList.add("stack");
      const gap = Number.parseFloat(getComputedStyle(strip).columnGap) || 0;
      const room = strip.clientWidth - gap * (chips.length - 1);
      const sum = (floors: number[]) => floors.reduce((a, b) => a + b, 0);
      const whole = widths.map((w) => w.whole);
      const floors = sum(whole) <= room ? whole : widths.map((w) => w.least);
      if (sum(floors) <= room) {
        const cols = chips.map((chip, i) => `minmax(${floors[i]}px, ${chip.dataset.share ?? 1}fr)`);
        strip.style.setProperty("--fit", cols.join(" "));
      } else {
        strip.classList.add("wrap");
        strip.style.setProperty("--fit", `repeat(auto-fill, minmax(${Math.max(...floors)}px, 1fr))`);
      }
    }
  }

  /** The icon drawn in the ink colour; `label` empty = decorative (the name is beside it). */
  #art(icon: string | undefined, label: string) {
    if (!icon) return html`<div class="blank" aria-hidden="true"></div>`;
    return label
      ? html`<div class="art" role="img" aria-label=${label} style="--icon: ${iconMask(icon)}"></div>`
      : html`<div class="art" aria-hidden="true" style="--icon: ${iconMask(icon)}"></div>`;
  }

  #status(v: EngineDocView) {
    return PREVIEW && v.status && v.status !== "released"
      ? html`<span class="status ${v.status === "experimental" ? "experimental" : ""}">${v.status}</span>`
      : nothing;
  }

  /** One knob: its dial (an empty ring with no dial), its name over the OP-Z's when they differ, its text, its zones. */
  #knob(k: KnobView) {
    return html`<div class="row">
      <oz-dial colour=${k.colour ?? ""} size="20"></oz-dial>
      <dt><b>${k.name}</b>${k.name === k.label ? nothing : html`<span class="label">${k.label}</span>`}</dt>
      <dd class="text">${k.text}</dd>
      ${
        k.zones.length
          ? html`<dd class="zones" style="--cols: ${this.#columns(k.zones)}">
            ${k.zones.map((z) =>
              z.colour
                ? html`<span title=${z.name} data-share=${z.to - z.from + 1} style="--m: var(--${z.colour}-fill)"
                    ><i class="mode" aria-hidden="true"></i><b>${z.name}</b></span
                  >`
                : html`<span title="${z.name} ${range(z)}" data-share=${z.to - z.from + 1}
                    ><b>${z.name}</b><span class="label">${range(z)}</span></span
                  >`,
            )}
          </dd>`
          : nothing
      }
    </div>`;
  }

  /**
   * Each zone as wide as its share of the travel, but never narrower than its name and range on a line (a one-value
   * zone included; a play mode its dot and name), up to 1/(n + 1) of the strip so the floors alone always fit.
   */
  #columns(zones: KnobView["zones"]) {
    const cap = `${(100 / (zones.length + 1)).toFixed(2)}%`;
    return zones
      .map((z) => {
        const ch = z.name.length + (z.colour ? 2 : range(z).length) + 3;
        return `minmax(min(${ch}ch, ${cap}), ${z.to - z.from + 1}fr)`;
      })
      .join(" ");
  }

  /** A page of knobs under its LED; the hold-track page and the knobs with no dial under an unlit one. */
  #page(v: EngineDocView, p: PageView) {
    const id = `page-${v.name}-${p.page ?? "none"}`;
    return html`<section class="page" aria-labelledby=${id} style="--c: var(${p.page ? LEDS[p.page] : "--key-off"})">
      <span class="led" aria-hidden="true"></span>
      <h4 id=${id}>${p.page ? TITLES[p.page] : "no dial"}</h4>
      <span class="bar" aria-hidden="true"></span>
      <dl class="rows">${p.knobs.map((k) => this.#knob(k))}</dl>
    </section>`;
  }

  #keys(v: EngineDocView, map: KeyMapView) {
    // An octave on 14 half columns: white key i spans 2i+1..2i+2, the black key after it straddles the gap,
    // 2i+2..2i+3 (none after B and E, as on the OP-Z). Wide, the octaves sit side by side; narrow, one under the other.
    let white = 0;
    const cells = map.keys.map((k) => {
      const octave = k.index < 12 ? 0 : 1;
      if (k.index === 12) white = 0;
      const col = k.black ? 2 * white : 2 * white + 1;
      if (!k.black) white++;
      const row = k.black ? 1 : 2;
      const place = `--wide: ${row} / ${col + 14 * octave} / auto / span 2; --narrow: ${row + 2 * octave} / ${col} / auto / span 2`;
      return html`<li class="${k.black ? "black" : "white"} ${octave ? "second" : ""}" style=${place}>
        <span class="visually-hidden">${k.note}: ${k.name}</span>
        <span class="cap" aria-hidden="true">${k.digit ?? nothing}</span>
        <span class="name" aria-hidden="true">${k.name}</span>
      </li>`;
    });
    const id = `page-${v.name}-keys`;
    return html`<section class="page keys" aria-labelledby=${id}>
      <span class="led" aria-hidden="true"></span>
      <h4 id=${id}>keys</h4>
      <span class="bar" aria-hidden="true"></span>
      <dl class="rows">
        <div class="row">
          <svg class="key" width="20" height="20" viewBox="0 0 100 100" aria-hidden="true">
            <circle class="cap" cx="50" cy="50" r="45.5" />
            <circle class="dot" cx="50" cy="50" r="12" />
          </svg>
          <dt><b>${map.name ?? nothing}</b></dt>
          ${map.text ? html`<dd class="text">${map.text}</dd>` : nothing}
          <dd class="board"><ol class="keyboard">${cells}</ol></dd>
        </div>
      </dl>
    </section>`;
  }

  /** A note: a page under an unlit LED, its title the fold's handle, closed until pressed. */
  #note(n: NoteView) {
    return html`<details class="note">
      <summary>
        <span class="led" aria-hidden="true"></span>
        <h4>
          ${n.title}
          <svg class="caret" viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.5 8 6l-3.5 3.5" /></svg>
        </h4>
      </summary>
      <div class="fold">
        <span class="bar" aria-hidden="true"></span>
        <div class="rows">
          ${n.text ? html`<p>${n.text}</p>` : nothing}
          ${
            n.columns.length
              ? html`<div class="scroll">
                <table>
                  <thead>
                    <tr>
                      ${n.keyHeader ? html`<th scope="col">${n.keyHeader}</th>` : nothing}
                      ${n.columns.map(
                        (c) =>
                          html`<th scope="col">
                            ${c.colour ? html`<oz-dial colour=${c.colour} size="16"></oz-dial>` : nothing}${c.name}
                          </th>`,
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    ${n.rows.map(
                      (r) => html`<tr class=${r.key?.index === 12 ? "octave" : ""}>
                        ${
                          r.key
                            ? html`<th scope="row">
                              <span class="visually-hidden">${r.key.note}: </span>${r.key.name}
                            </th>`
                            : nothing
                        }
                        ${r.cells.map((c) => html`<td>${c || "—"}</td>`)}
                      </tr>`,
                    )}
                  </tbody>
                </table>
              </div>`
              : nothing
          }
        </div>
      </div>
    </details>`;
  }

  /** A knob's name under its dial on the spec; a knob the engine doesn't use gets an empty bar. */
  #specKnob(p: ParamView | null, label: string, first = "") {
    return p
      ? html`<span class="knob ${first}">${p.name}</span>`
      : html`<span class="knob unused ${first}"><span class="bar"></span><span class="visually-hidden">${label} unused</span></span>`;
  }

  /** Try: the OP-Z docks under the page and plays the engine (again: closes it). */
  #try(name: string) {
    if (!player.playable(name)) return nothing;
    const on = this.#trying === name;
    return html`<button
      class="btn try"
      aria-pressed=${on ? "true" : "false"}
      @click=${(e: MouseEvent) => (on ? player.close() : void player.open(name, e.getModifierState("CapsLock")))}
    >
      <svg width="10" height="10" viewBox="0 0 12 12" aria-hidden="true">
        ${on ? svg`<rect x="2" y="2" width="8" height="8" fill="currentColor" />` : svg`<path d="M3 1.5 10.5 6 3 10.5Z" fill="currentColor" />`}
      </svg>
      ${on ? "playing" : "try it"}
    </button>`;
  }

  #engine(v: EngineDocView) {
    return html`<article id="engine-${v.name}" aria-labelledby="name-${v.name}">
      <div class="spec">
        <div class="bar-title"><h3 id="name-${v.name}">${v.name}${this.#status(v)}</h3>${this.#try(v.name)}</div>
        <p class="type">${v.type}</p>
        ${this.#art(v.icon, `${v.name} icon`)}
        ${
          v.community && v.author
            ? html`<a
                class="sig"
                href="https://github.com/${v.author}"
                target="_blank"
                rel="noreferrer"
                aria-label="by @${v.author}"
                >@${v.author}</a
              >`
            : nothing
        }
        <div class="dial first"><oz-dial colour=${v.p1 ? "green" : ""} size="44"></oz-dial></div>
        <div class="dial"><oz-dial colour=${v.p2 ? "blue" : ""} size="44"></oz-dial></div>
        ${this.#specKnob(v.p1, "p1", "first")} ${this.#specKnob(v.p2, "p2")}
      </div>
      <div class="details">
        <p class="summary">${v.summary}</p>
        <div class="pages">
          ${v.pages.map((p) => this.#page(v, p))} ${v.keys ? this.#keys(v, v.keys) : nothing}
          ${v.notes.map((n) => this.#note(n))}
        </div>
      </div>
    </article>`;
  }

  /** Every engine's tile, one tap from its spec. */
  #index(label: string, sections: ReturnType<typeof docSections>) {
    return html`<ul class="index" aria-label=${label}>
      ${sections.flatMap((s) =>
        s.engines.map(
          (v) => html`<li>
            <a href="#/engines/${v.name}">
              ${this.#art(v.icon, "")}
              <b>${v.name}</b>
              <span class="label">${GROUP_TITLES[s.group]}</span>
            </a>
          </li>`,
        ),
      )}
    </ul>`;
  }

  /** A kind's section; `prefix` keeps the community's ids apart from zoon's. */
  #section(s: ReturnType<typeof docSections>[number], prefix = "") {
    const id = `${prefix}group-${s.group.replace(" ", "-")}`;
    return html`<section aria-labelledby=${id}>
      <h2 id=${id}>${GROUP_TITLES[s.group]}</h2>
      <div class="engines">${s.engines.map((v) => this.#engine(v))}</div>
    </section>`;
  }

  /** The switch shows the state, not the tap: the first time, the notice decides. */
  #toggle = (e: Event) => {
    const input = e.target as HTMLInputElement;
    app.setCommunity(input.checked);
    input.checked = app.state.community;
  };

  /** The community's part: what it is, then its kinds (its pills are under zoon's, at the top). */
  #community(sections: ReturnType<typeof docSections>) {
    return html`<div class="part">
        <h2 id="community">community</h2>
        <p class="lede">
          Engines made by other OP-Z users and shared through
          <a href=${COMMUNITY_URL} target="_blank" rel="noreferrer">zoon-community</a>.
        </p>
      </div>
      ${sections.map((s) => this.#section(s, "community-"))}`;
  }

  render() {
    const all = documented(catalog, PREVIEW);
    const sections = docSections(all.filter((e) => !e.community).map(docView));
    const community = docSections(all.filter((e) => e.community).map(docView));
    const show = this.#app.value.community;
    const hidden = !show && community.some((s) => s.engines.some((v) => v.name === this.engine));
    return html`
      <div class="head">
        <h1>engines</h1>
        ${
          community.length
            ? html`<label class="switch"
                ><input type="checkbox" role="switch" .checked=${live(show)} @change=${this.#toggle} />community</label
              >`
            : nothing
        }
      </div>
      ${
        hidden
          ? html`<p class="lede">
            ${this.engine} is a community engine.
            <button class="link" @click=${() => app.setCommunity(true)}>Show the community engines</button>
          </p>`
          : nothing
      }
      ${
        sections.length === 0
          ? html`<div class="empty-state">
            <h2>No released engines yet</h2>
            <p class="note">
              The first zoon synths and effects are being tried on real OP-Zs. Each one gets its page here once it
              is released, ready to install from the device page.
            </p>
          </div>`
          : this.#index("all engines", sections)
      }
      ${
        show && community.length
          ? html`<div class="more">
              <p class="sep" aria-hidden="true">community</p>
              ${this.#index("community engines", community)}
            </div>`
          : nothing
      }
      ${sections.map((s) => this.#section(s))}
      ${
        community.length === 0
          ? nothing
          : show
            ? this.#community(community)
            : html`<p class="lede invite">
              More engines are made by other OP-Z users.
              <button class="link" @click=${() => app.setCommunity(true)}>Show the community engines</button>
            </p>`
      }
    `;
  }
}

customElements.define("oz-engines-view", OzEnginesView);
