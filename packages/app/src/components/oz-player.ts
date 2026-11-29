import { KEYBOARD, keyVelocity, OCTAVE_KEYS } from "@zoon/core/play/keys.ts";
import { TRACK } from "@zoon/core/play/params.ts";
import { css, html, LitElement, nothing } from "lit";
import { GROUP_TITLES } from "../services/engine-docs.ts";
import type { Source } from "../services/player.ts";
import { player } from "../state/player.ts";
import { StoreController } from "../state/store.ts";
import { base } from "../styles/shared.ts";
import type { DialView } from "./oz-opz.ts";
import "./oz-opz.ts";

/** Under this width (the dock's) the OP-Z shows one octave. */
const COMPACT_BELOW = 700;

/** A text field keeps its keys. */
const isTextField = (e: Event) => {
  const t = e.composedPath()[0];
  return t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
};

/**
 * The engines page's player, docked at the bottom of the window while an engine is tried: the engine's name, a line
 * of keyboard help and close, over the OP-Z (oz-opz) that plays it. The computer keyboard plays as in the lab (A to '
 * the white keys, W E R Y U O P [ the black, Z X the octave, shift held: velocity 127), a shift tap turns the page,
 * Caps Lock holds track, Space plays and stops, Esc cuts every note. Fires `player-size` with its height.
 */
export class OzPlayer extends LitElement {
  #state = new StoreController(this, player.store);
  /** The panel's width picks the OP-Z's layout; its height pads the page. */
  #resize = new ResizeObserver(() => {
    const panel = this.#panel;
    if (panel) player.setCompact(panel.clientWidth < COMPACT_BELOW);
    this.#size();
  });
  #panel: Element | null = null;
  /** The key index each computer key played (released the same, whatever the octave or half since). */
  #codes = new Map<string, number>();
  #listening = false;

  static styles = [
    base,
    css`
      :host {
        display: block;
        position: fixed;
        left: 0;
        right: 0;
        bottom: var(--dock-h, 0px);
        z-index: 7;
        pointer-events: none;
      }
      .dock {
        max-width: 1120px;
        margin: 0 auto;
        padding: 0 var(--s4);
      }
      .panel {
        pointer-events: auto;
        background: var(--surface);
        border: 1px solid var(--rule);
        border-bottom: 0;
        border-radius: 14px 14px 0 0;
        box-shadow: var(--shadow-sheet);
        padding: var(--s1) var(--s3) calc(var(--s3) + env(safe-area-inset-bottom));
        animation: up var(--t-med) var(--ease-out);
      }
      @keyframes up {
        from {
          transform: translateY(24px);
          opacity: 0;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .panel {
          animation: none;
        }
      }
      @media (max-width: 599px) {
        .dock {
          padding: 0;
        }
        .panel {
          border-left: 0;
          border-right: 0;
          padding: var(--s1) var(--s2) calc(var(--s2) + env(safe-area-inset-bottom));
        }
      }
      header {
        display: flex;
        align-items: center;
        gap: var(--s3);
        min-height: 40px;
      }
      header strong {
        font-stretch: 87.5%;
        font-size: var(--text-md);
      }
      .kind {
        color: var(--ink-3);
        font-size: var(--text-sm);
      }
      .hint {
        flex: 1;
        min-width: 0;
        text-align: right;
        color: var(--ink-3);
        font-size: var(--text-xs);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .message {
        flex: 1;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: var(--s2);
        font-size: var(--text-sm);
      }
      kbd {
        font-family: var(--font-data);
        font-size: 0.6875rem;
        padding: 0 3px;
        border: 1px solid var(--rule);
        border-radius: 3px;
        color: var(--ink-2);
      }
      @media (hover: none), (max-width: 759px) {
        .hint {
          visibility: hidden;
        }
      }
      .close {
        min-height: 36px;
        min-width: 36px;
        padding: 0;
      }
      oz-opz {
        display: block;
        margin: 0 auto;
        /* the OP-Z's proportions, no taller than about a third of the window (160px at least) */
        width: min(100%, 860px, calc(max(36vh - 48px, 160px) * var(--aspect)));
        --aspect: 3.33;
      }
      oz-opz[compact] {
        --aspect: 1.96;
      }
    `,
  ];

  connectedCallback(): void {
    super.connectedCallback();
    /* a first guess from the window (the dock's own width once it shows), so a phone never draws the whole OP-Z */
    player.setCompact(Math.min(innerWidth, 1120) - 32 < COMPACT_BELOW);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#resize.disconnect();
    this.#panel = null;
    this.#listen(false);
  }

  updated(): void {
    this.#listen(!!this.#state.value.name);
    const panel = this.renderRoot.querySelector(".panel");
    if (panel !== this.#panel) {
      this.#resize.disconnect();
      if (panel) this.#resize.observe(panel);
      this.#panel = panel;
    }
    this.#size();
  }

  #size(): void {
    this.dispatchEvent(
      new CustomEvent("player-size", {
        detail: this.#panel?.getBoundingClientRect().height ?? 0,
        bubbles: true,
        composed: true,
      }),
    );
  }

  #listen(on: boolean): void {
    if (on === this.#listening) return;
    this.#listening = on;
    const method = on ? addEventListener : removeEventListener;
    method("keydown", this.#keydown, { capture: true });
    method("keyup", this.#keyup, { capture: true });
    method("pointerdown", this.#pointerdown, { capture: true });
    method("blur", this.#blur);
  }

  /** Caps Lock is read off every press, pointers too: toggled while no key was pressed, it shows at the next touch. */
  #pointerdown = (e: PointerEvent) => {
    player.setCapsLock(e.getModifierState?.("CapsLock") ?? false);
  };

  #keydown = (e: KeyboardEvent) => {
    if (isTextField(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    player.setCapsLock(e.getModifierState?.("CapsLock") ?? false);
    if (e.code === "ShiftLeft" || e.code === "ShiftRight") {
      if (!e.repeat) player.shiftDown();
      return;
    }
    if (e.code === "Space") {
      /* the player's alone: a focused key or button of the page doesn't act on it too */
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) player.toggle();
      return;
    }
    if (e.code === "Escape") {
      player.panic();
      return;
    }
    const key = KEYBOARD[e.code];
    const oct = OCTAVE_KEYS[e.code];
    if (key === undefined && oct === undefined) return;
    e.preventDefault();
    if (e.repeat) return;
    if (oct !== undefined) {
      player.octave(oct);
      return;
    }
    const index = key! + player.keyBase;
    this.#codes.set(e.code, index);
    player.keyDown(index, keyVelocity(e.shiftKey));
  };

  #keyup = (e: KeyboardEvent) => {
    if (isTextField(e)) return;
    player.setCapsLock(e.getModifierState?.("CapsLock") ?? false);
    if (e.code === "ShiftLeft" || e.code === "ShiftRight") {
      player.shiftUp();
      return;
    }
    /* a focused button would take Space's key-up as a click */
    if (e.code === "Space") e.preventDefault();
    const index = this.#codes.get(e.code);
    if (index === undefined) return;
    this.#codes.delete(e.code);
    player.keyUp(index);
  };

  #blur = () => {
    this.#codes.clear();
    player.blur();
  };

  #dials(): DialView[] {
    const s = this.#state.value;
    const bytes = s.bytes[s.focus] ?? [];
    const start = player.startBytes(s.focus);
    return player.dials.map((d) =>
      d.byte === null
        ? { label: d.label, value: 0, display: "", bipolar: false, reset: 0, inert: true }
        : {
            label: d.label,
            value: bytes[d.byte] ?? 0,
            display: d.format(bytes[d.byte] ?? 0),
            bipolar: d.bipolar,
            reset: start[d.byte] ?? 0,
          },
    );
  }

  #hint() {
    const setup = player.setup;
    const play = setup?.source !== null || setup?.track === TRACK.tape;
    return html`<span class="hint" aria-hidden="true">
      <kbd>A</kbd>–<kbd>'</kbd> keys · <kbd>Z</kbd> <kbd>X</kbd> octave · <kbd>shift</kbd> page ·
      <kbd>caps lock</kbd> track${play ? html` · <kbd>space</kbd> play` : nothing}
    </span>`;
  }

  render() {
    const s = this.#state.value;
    if (!s.name) return nothing;
    const setup = player.setup;
    const fixed = player.fixedKeys;
    const kind = setup ? GROUP_TITLES[setup.group].replace(/s$/, "") : "";
    return html`<div class="dock">
      <section class="panel" aria-label=${`try ${s.name}`}>
        <header>
          <strong>${s.name}</strong>
          <span class="kind">${s.focus === TRACK.lead && setup?.source ? "lead, playing into it" : kind}</span>
          ${
            s.message
              ? html`<span class="message" role="alert"><span class="dot red" aria-hidden="true"></span>${s.message}</span>`
              : s.audio === "starting"
                ? html`<span class="message" role="status">starting the audio…</span>`
                : this.#hint()
          }
          <button class="btn quiet close" aria-label="close the player" @click=${() => player.close()}>
            <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true">
              <path d="M4 4l10 10M14 4L4 14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
            </svg>
          </button>
        </header>
        <oz-opz
          ?compact=${s.compact}
          .keyBase=${player.keyBase}
          .dials=${this.#dials()}
          .leds=${player.dials.map((d) => d.led)}
          .held=${s.held}
          .octave=${fixed ? 0 : s.octave}
          .engine=${s.name}
          controls
          .trackHeld=${player.trackHeld}
          .shiftHeld=${s.shift}
          .playing=${s.playing}
          .steps=${player.stepLeds}
          .keyLeds=${player.keyLeds}
          .marks=${player.marks}
          .source=${s.source ?? ""}
          @dial=${(e: CustomEvent<{ index: number; value: number }>) => player.dial(e.detail.index, e.detail.value)}
          @key-down=${(e: CustomEvent<{ index: number; velocity?: number }>) =>
            player.keyDown(e.detail.index, e.detail.velocity)}
          @key-up=${(e: CustomEvent<{ index: number }>) => player.keyUp(e.detail.index)}
          @octave=${(e: CustomEvent<{ delta: number }>) => player.octave(e.detail.delta)}
          @track=${(e: CustomEvent<{ down: boolean }>) => player.setTrackKey(e.detail.down)}
          @shift=${(e: CustomEvent<{ down: boolean }>) => (e.detail.down ? player.shiftDown() : player.shiftUp())}
          @play=${() => player.play()}
          @stop=${() => player.stop()}
          @step=${(e: CustomEvent<{ index: number }>) => player.step(e.detail.index)}
          @source=${(e: CustomEvent<{ kind: Source }>) => player.setSource(e.detail.kind)}
        ></oz-opz>
      </section>
    </div>`;
  }
}

customElements.define("oz-player", OzPlayer);

declare global {
  interface HTMLElementTagNameMap {
    "oz-player": OzPlayer;
  }
}
