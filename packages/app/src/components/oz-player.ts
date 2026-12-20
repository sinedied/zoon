import { KEYBOARD, keyVelocity, OCTAVE_KEYS } from "@zoon/core/play/keys.ts";
import { TRACK } from "@zoon/core/play/params.ts";
import { css, html, LitElement, nothing } from "lit";
import { GROUP_TITLES } from "../services/engine-docs.ts";
import type { Source } from "../services/player.ts";
import { app } from "../state/app.ts";
import { keycaps } from "../state/keycaps.ts";
import { type PlayerState, player } from "../state/player.ts";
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
 * the white keys, W E R Y U O P [ the black, Z X the octave, on QWERTY: the same places on any layout, the help
 * naming its keys; shift held: velocity 127), a shift tap turns the page, Caps Lock holds track, Space plays and
 * stops, Esc cuts every note. A genome engine (plug.json "genome") plays the connected OP-Z's own genome, else a
 * random specimen: the header names it, "another" draws one, "yours" goes back. Fires `player-size` with its height.
 */
export class OzPlayer extends LitElement {
  #state = new StoreController(this, player.store);
  #caps = new StoreController(this, keycaps.store);
  /** The window's width (the host spans it) picks the OP-Z's layout; the device's height pads the page. */
  #resize = new ResizeObserver(() => {
    player.setCompact(this.clientWidth < COMPACT_BELOW);
    this.#size();
  });
  #device: Element | null = null;
  /** The key index each computer key played (released the same, whatever the octave or half since). */
  #codes = new Map<string, number>();
  #listening = false;
  #unsubscribe: (() => void) | null = null;

  static styles = [
    base,
    css`
      :host {
        display: flex;
        justify-content: center;
        position: fixed;
        left: 0;
        right: 0;
        bottom: var(--dock-h, 0px);
        z-index: 7;
        pointer-events: none;
      }
      /* the OP-Z on the window's bottom edge, its title bar on top, as wide as it is */
      .device {
        pointer-events: auto;
        /* the OP-Z's proportions, no taller than about a third of the window (160px at least) */
        width: min(100%, 860px, calc(max(36vh - 40px, 160px) * var(--aspect)));
        --aspect: 3.33;
        box-shadow: var(--shadow-sheet);
        /* the OP-Z's body under it, over the home indicator */
        background: #4a4b4f;
        padding-bottom: env(safe-area-inset-bottom);
        animation: up var(--t-med) var(--ease-out);
      }
      .device.compact {
        --aspect: 1.96;
      }
      @keyframes up {
        from {
          transform: translateY(24px);
          opacity: 0;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .device {
          animation: none;
        }
      }
      /* one baseline for the name, the kind and the hint or message; the name's line sets the bar's height */
      header {
        display: flex;
        align-items: baseline;
        gap: var(--s3);
        min-height: 36px;
        padding: 0 var(--s1) 0 var(--s3);
        background: var(--key);
        color: var(--key-ink);
      }
      header strong {
        font-stretch: 87.5%;
        font-size: var(--text-md);
        line-height: 36px;
      }
      .kind,
      .hint {
        color: color-mix(in srgb, var(--key-ink) 62%, transparent);
      }
      .kind {
        font-size: var(--text-sm);
        white-space: nowrap;
      }
      .hint {
        flex: 1;
        min-width: 0;
        text-align: right;
        font-size: var(--text-xs);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .message {
        flex: 1;
        min-width: 0;
        display: flex;
        align-items: baseline;
        gap: var(--s2);
        font-size: var(--text-sm);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .message .dot {
        align-self: center;
      }
      kbd {
        font-family: var(--font-data);
        font-size: 0.6875rem;
        padding: 0 3px;
        border: 1px solid color-mix(in srgb, var(--key-ink) 35%, transparent);
        border-radius: 3px;
        color: var(--key-ink);
      }
      @media (hover: none), (max-width: 759px) {
        .hint {
          visibility: hidden;
        }
      }
      .close {
        align-self: center;
        min-height: 32px;
        min-width: 32px;
        padding: 0;
        color: inherit;
        border-radius: 0;
      }
      .close:hover {
        background: color-mix(in srgb, var(--key-ink) 16%, transparent);
      }
      /* one pill, "genome" and its specimen (the hex in the data font, or "your OP-Z"), then its buttons: one baseline */
      .specimen {
        display: flex;
        align-items: baseline;
        gap: var(--s2);
        font-size: var(--text-sm);
        white-space: nowrap;
        color: color-mix(in srgb, var(--key-ink) 62%, transparent);
      }
      .specimen .pill {
        padding: 1px 8px;
        border-radius: var(--radius-round);
        background: color-mix(in srgb, var(--key-ink) 16%, transparent);
        font-size: var(--text-xs);
      }
      .specimen .pill b {
        font-weight: 400;
        color: var(--key-ink);
      }
      .specimen .pill .hex {
        font-family: var(--font-data);
      }
      .specimen .btn {
        min-height: 0;
        padding: 2px var(--s1);
        font-size: var(--text-sm);
        color: var(--key-ink);
        border-radius: 3px;
      }
      .specimen .btn:hover {
        background: color-mix(in srgb, var(--key-ink) 16%, transparent);
      }
      oz-opz {
        display: block;
      }
    `,
  ];

  connectedCallback(): void {
    super.connectedCallback();
    this.#resize.observe(this);
    /* the connected OP-Z's serial number: the genome a genome engine gets once installed (the demo's isn't one) */
    const serial = () => {
      const c = app.store.value.connection;
      void player.setSerial(c.status === "on" && c.via !== "demo" ? c.serial : undefined);
    };
    serial();
    this.#unsubscribe = app.store.subscribe(serial);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.#resize.disconnect();
    this.#device = null;
    this.#listen(false);
  }

  updated(): void {
    this.#listen(!!this.#state.value.name);
    const device = this.renderRoot.querySelector(".device");
    if (device !== this.#device) {
      if (this.#device) this.#resize.unobserve(this.#device);
      if (device) this.#resize.observe(device);
      this.#device = device;
    }
    this.#size();
  }

  #size(): void {
    this.dispatchEvent(
      new CustomEvent("player-size", {
        detail: this.#device?.getBoundingClientRect().height ?? 0,
        bubbles: true,
        composed: true,
      }),
    );
  }

  #listen(on: boolean): void {
    if (on === this.#listening) return;
    this.#listening = on;
    if (on) void keycaps.read();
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
    const capsLock = e.getModifierState?.("CapsLock") ?? false;
    player.setCapsLock(capsLock);
    if (!e.shiftKey && !capsLock) keycaps.learn(e.code, e.key);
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
    const cap = (code: string) => (this.#caps.value.caps[code] ?? "").toUpperCase();
    return html`<span class="hint" aria-hidden="true">
      <kbd>${cap("KeyA")}</kbd>–<kbd>${cap("Quote")}</kbd> keys · <kbd>${cap("KeyZ")}</kbd> <kbd>${cap("KeyX")}</kbd>
      octave · <kbd>shift</kbd> page ·
      <kbd>caps lock</kbd> track${play ? html` · <kbd>space</kbd> play` : nothing}
    </span>`;
  }

  #specimen(sp: NonNullable<PlayerState["specimen"]>, canMine: boolean) {
    return html`<span class="specimen">
      <span
        class="pill"
        title=${sp.mine ? "the genome your OP-Z gets when you install it" : "a random genome: another OP-Z's sound"}
        >genome <b class=${sp.mine ? "" : "hex"}>${sp.mine ? "your OP-Z" : sp.label}</b></span
      >
      <button class="btn quiet" title="play another random specimen" @click=${() => player.newSpecimen()}>
        another
      </button>
      ${
        !sp.mine && canMine
          ? html`<button class="btn quiet" title="play your OP-Z's own" @click=${() => player.mySpecimen()}>yours</button>`
          : nothing
      }
    </span>`;
  }

  render() {
    const s = this.#state.value;
    if (!s.name) return nothing;
    const setup = player.setup;
    const fixed = player.fixedKeys;
    const kind = setup ? GROUP_TITLES[setup.group].replace(/s$/, "") : "";
    return html`<section class="device ${s.compact ? "compact" : ""}" aria-label=${`try ${s.name}`}>
        <header>
          <strong>${s.name}</strong>
          <span class="kind">${s.focus === TRACK.lead && setup?.source ? "lead, playing into it" : kind}</span>
          ${s.specimen ? this.#specimen(s.specimen, s.canMine) : nothing}
          ${
            s.message
              ? html`<span class="message" role="alert"><span class="dot red" aria-hidden="true"></span>${s.message}</span>`
              : s.audio === "starting" || s.loading
                ? html`<span class="message" role="status">${s.audio === "starting" ? "starting the audio…" : "loading…"}</span>`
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
    </section>`;
  }
}

customElements.define("oz-player", OzPlayer);

declare global {
  interface HTMLElementTagNameMap {
    "oz-player": OzPlayer;
  }
}
