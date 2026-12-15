import { css, html, LitElement } from "lit";
import { UNLOCK_CODE } from "../services/prefs.ts";
import { base } from "../styles/shared.ts";
import type { OzLogo } from "./oz-logo.ts";
import "./oz-logo.ts";

/** The wordmark's width over its em (viewBox 405 wide, em 133). */
const WIDTH_PER_EM = 405 / 133;

const reducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/** Christmas time, Dec 1 to Jan 6 (local): the wordmark wears its hat. */
export const hatSeason = (date = new Date()): boolean =>
  date.getMonth() === 11 || (date.getMonth() === 0 && date.getDate() <= 6);

/**
 * The first thing zoon shows: the dials spin into place, "z" and "n" slide out from them, then the line under it and
 * the beta badge (and at Christmas, a hat falls onto the first "o").
 * While the beta is closed it stays: typing the code anywhere (on a phone, tap the logo to bring up the keyboard)
 * turns the dials one detent per right letter and emits `unlock` on the last one. `leave(target)` flies the wordmark
 * to the navbar's and fades the rest.
 */
export class OzIntro extends LitElement {
  static properties = { size: { state: true } };
  declare size: number;

  #typed = "";
  #hat = hatSeason();

  static styles = [
    base,
    css`
      :host {
        position: fixed;
        inset: 0;
        z-index: 30;
        display: grid;
        place-items: center;
        padding: var(--s5) var(--s4) calc(var(--s8) + env(safe-area-inset-bottom));
      }
      .backdrop {
        position: absolute;
        inset: 0;
        background: var(--bg);
      }
      .stage {
        position: relative;
        display: grid;
        justify-items: center;
        gap: var(--s5);
      }
      .brand {
        position: relative;
      }
      .mark {
        position: relative;
        display: block;
        padding: var(--s3);
        border: 0;
        border-radius: 14px;
        background: none;
        cursor: text;
        -webkit-tap-highlight-color: transparent;
      }
      .mark:focus-visible {
        outline-offset: 4px;
      }
      oz-logo {
        transform-origin: center;
      }
      .sub {
        font-stretch: 87.5%;
        font-weight: 500;
        font-size: clamp(var(--text-md), 2.4vw + 0.5rem, var(--text-xl));
        letter-spacing: 0.01em;
        color: var(--ink-2);
        animation: sub 700ms cubic-bezier(0.16, 1, 0.3, 1) 1450ms both;
      }
      @keyframes sub {
        from {
          opacity: 0;
          translate: 0 6px;
        }
      }
      /* a yellow sticker slapped over the "n"'s foot, edged in the background, sized by the wordmark's em */
      .beta {
        position: absolute;
        right: calc(var(--s3) - 1.1em);
        bottom: calc(var(--s3) - 0.6em);
        padding: 0.1em 0.65em;
        border-radius: var(--radius-round);
        background: var(--yellow-fill);
        color: var(--on-yellow);
        box-shadow: 0 0 0 0.2em var(--bg);
        font-stretch: 75%;
        font-weight: 800;
        font-size: max(var(--text-xs), calc(var(--em) * 0.15));
        line-height: 1.35;
        rotate: -8deg;
        pointer-events: none;
        animation: beta 450ms cubic-bezier(0.34, 1.4, 0.64, 1) 1300ms both;
      }
      @keyframes beta {
        from {
          opacity: 0;
          scale: 1.8;
          rotate: -22deg;
        }
        40% {
          opacity: 1;
        }
      }
      .code {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        opacity: 0;
        border: 0;
        padding: 0;
        font-size: 16px;
        pointer-events: none;
      }
      @media (prefers-reduced-motion: reduce) {
        .sub,
        .beta {
          animation: fade 400ms ease-out 500ms both;
        }
        @keyframes fade {
          from {
            opacity: 0;
          }
        }
      }
    `,
  ];

  constructor() {
    super();
    this.size = this.#fit();
  }

  #fit(): number {
    const width = Math.min((globalThis.innerWidth || 400) * 0.66, 420);
    return Math.round(width / WIDTH_PER_EM);
  }

  connectedCallback(): void {
    super.connectedCallback();
    addEventListener("keydown", this.#onKey);
    addEventListener("resize", this.#onResize);
  }

  disconnectedCallback(): void {
    removeEventListener("keydown", this.#onKey);
    removeEventListener("resize", this.#onResize);
    super.disconnectedCallback();
  }

  #onResize = () => {
    this.size = this.#fit();
  };

  get #logo(): OzLogo | null {
    return this.renderRoot.querySelector("oz-logo");
  }

  get #input(): HTMLInputElement | null {
    return this.renderRoot.querySelector("input");
  }

  #onKey = (e: KeyboardEvent) => {
    if (e.composedPath()[0] === this.#input || e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
    this.#check(this.#typed + e.key.toLowerCase());
  };

  #onInput = (e: Event) => {
    this.#check((e.target as HTMLInputElement).value.trim().toLowerCase());
  };

  /** Keeps what is typed while it is the start of the code; a wrong letter starts over (from itself, if it begins it). */
  #check(typed: string) {
    if (!UNLOCK_CODE.startsWith(typed)) {
      const last = typed.slice(-1);
      typed = UNLOCK_CODE.startsWith(last) ? last : "";
      const input = this.#input;
      if (input) input.value = typed;
    }
    this.#typed = typed;
    this.#logo?.turn(typed.length);
    if (typed === UNLOCK_CODE) {
      this.#input?.blur();
      this.dispatchEvent(new CustomEvent("unlock"));
    }
  }

  /** Flies the wordmark onto `target` (the navbar's) while the rest fades; resolves when it lands. */
  async leave(target: DOMRect | null): Promise<void> {
    const logo = this.#logo;
    const backdrop = this.renderRoot.querySelector(".backdrop");
    const sub = this.renderRoot.querySelector(".sub");
    const beta = this.renderRoot.querySelector(".beta");
    if (!logo || !backdrop || !sub || !beta || typeof logo.animate !== "function") return;
    const source = logo.getBoundingClientRect();
    const quick = reducedMotion() || !target || source.width === 0;
    const timing = { duration: quick ? 220 : 760, easing: "cubic-bezier(0.65, 0, 0.35, 1)", fill: "forwards" as const };
    const fades = [
      sub.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180, fill: "forwards" }),
      beta.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180, fill: "forwards" }),
      backdrop.animate([{ opacity: 1 }, { opacity: 0 }], { ...timing, easing: "ease-in", delay: quick ? 0 : 180 }),
    ];
    let flight: Animation;
    if (quick || !target) {
      flight = logo.animate([{ opacity: 1 }, { opacity: 0 }], timing);
    } else {
      const dx = target.left + target.width / 2 - (source.left + source.width / 2);
      const dy = target.top + target.height / 2 - (source.top + source.height / 2);
      const scale = target.width / source.width;
      logo.turn(0);
      flight = logo.animate(
        [{ transform: "none" }, { transform: `translate(${dx}px, ${dy}px) scale(${scale})` }],
        timing,
      );
    }
    await Promise.all([flight.finished, logo.hatOff(), ...fades.map((a) => a.finished)]).catch(() => {});
  }

  render() {
    // the hat rises 62/133 of the em above the letters: room for it, less the button's padding
    const room = this.#hat ? `padding-top: max(0px, calc(${Math.round((this.size * 62) / 133)}px - var(--s3)));` : "";
    return html`<div class="backdrop"></div>
      <div class="stage">
        <div class="brand" style="--em: ${this.size}px; ${room}">
          <button
            class="mark"
            aria-label="zoon: type the beta code"
            @click=${() => this.#input?.focus({ preventScroll: true })}
          >
            <oz-logo intro ?hat=${this.#hat} .size=${this.size}></oz-logo>
          </button>
          <span class="beta">beta</span>
        </div>
        <p class="sub">new life for your OP-Z</p>
        <input
          class="code"
          type="text"
          tabindex="-1"
          aria-label="beta code"
          autocomplete="off"
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
          enterkeyhint="go"
          @input=${this.#onInput}
        />
      </div>`;
  }
}

customElements.define("oz-intro", OzIntro);
