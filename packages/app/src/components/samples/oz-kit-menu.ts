import { DRUM_MAX_FRAMES, OPZ_SAMPLE_RATE } from "@zoon/core";
import { css, html, LitElement, nothing } from "lit";
import { KIT_LIBRARY_MAX, kitsByChange, samples } from "../../state/samples.ts";
import { StoreController } from "../../state/store.ts";
import { base } from "../../styles/shared.ts";
import { sampleIcons } from "../icons.ts";

const LIGHTS = 16;

/**
 * The open kit's name in the pack line, and under it the kits this browser keeps: the last changed first, the open
 * one dotted, each with its length as 16 lights. Pressing a kit opens it. Double-clicking the open one's name renames
 * it. Duplicate and delete on each (delete pressed twice: the first turns it red, until the pointer leaves it, focus
 * moves, Esc or 3 s), new kit and save all .zip at the foot. Esc or a press outside closes it.
 */
export class OzKitMenu extends LitElement {
  static properties = {
    open: { state: true },
    renaming: { state: true },
    arming: { state: true },
  };
  declare open: boolean;
  declare renaming: boolean;
  /** The kit whose delete waits for a second press. */
  declare arming: string | null;
  #armTimer: ReturnType<typeof setTimeout> | undefined;

  #state = new StoreController(this, samples.store);

  static styles = [
    base,
    css`
      :host {
        position: relative;
        display: inline-block;
        min-width: 0;
      }
      .name {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        max-width: 100%;
        min-height: 36px;
        padding: 0 6px 0 0;
        border: 0;
        border-radius: var(--radius-key);
        background: transparent;
        color: var(--ink);
        font-stretch: 87.5%;
        font-weight: 700;
        font-size: var(--text-xl);
        cursor: pointer;
      }
      .name span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .name svg {
        flex: none;
        color: var(--ink-3);
        transition: transform var(--t-fast) var(--ease-out);
      }
      .name:hover svg,
      .name[aria-expanded="true"] svg {
        color: var(--ink);
      }
      .name[aria-expanded="true"] svg {
        transform: rotate(180deg);
      }
      .pop {
        position: absolute;
        top: calc(100% + 6px);
        left: -8px;
        z-index: 20;
        width: min(380px, calc(100vw - 2 * var(--s4)));
        padding: var(--s1) 0;
        border-radius: 10px;
        background: var(--surface);
        box-shadow:
          0 0 0 1px var(--rule),
          0 16px 40px -16px var(--scrim);
      }
      .head {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        padding: var(--s2) 14px;
        border-bottom: 1px solid var(--rule);
      }
      .count {
        font-stretch: 75%;
        font-weight: 600;
        font-size: var(--text-xs);
        color: var(--ink-3);
      }
      ul {
        margin: 0;
        padding: 0;
        list-style: none;
        max-height: min(420px, 60dvh);
        overflow: auto;
      }
      li {
        display: grid;
        grid-template-columns: minmax(0, 1fr) 32px 32px;
        align-items: center;
        padding-right: 6px;
      }
      li:hover {
        background: var(--surface-2);
      }
      .pick {
        display: grid;
        grid-template-columns: 6px minmax(0, 1fr) auto 5ch;
        align-items: center;
        gap: var(--s2);
        min-height: 40px;
        padding: 0 var(--s3) 0 14px;
        border: 0;
        background: transparent;
        color: var(--ink);
        text-align: left;
        cursor: pointer;
      }
      /* inside the row: the list scrolls, and would clip a ring drawn around it */
      .pick:focus-visible {
        outline-offset: -2px;
      }
      .dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: transparent;
      }
      li.on .dot {
        background: var(--ink);
      }
      .pick b,
      .rename {
        overflow: hidden;
        font-weight: 600;
        font-size: var(--text-sm);
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      li.on .pick b {
        font-weight: 700;
      }
      li.on .pick {
        cursor: default;
      }
      .rename {
        min-width: 0;
        padding: 1px 0;
        border: 0;
        border-bottom: 1px solid var(--rule-strong);
        background: transparent;
        color: var(--ink);
        font: inherit;
        font-weight: 700;
        font-size: var(--text-sm);
      }
      .rename:focus {
        outline: none;
      }
      .lights {
        display: grid;
        grid-template-columns: repeat(${LIGHTS}, 3px);
        gap: 1px;
      }
      .lights i {
        height: 6px;
        border-radius: 1px;
        background: var(--key-off);
      }
      .lights i.on {
        background: var(--ink-2);
      }
      .lights.over i.on {
        background: var(--red-fill);
      }
      .secs {
        font-stretch: 75%;
        font-weight: 600;
        font-size: var(--text-xs);
        color: var(--ink-3);
        text-align: right;
      }
      .ico {
        display: grid;
        place-items: center;
        width: 32px;
        height: 32px;
        padding: 0;
        border: 0;
        border-radius: var(--radius-key);
        background: transparent;
        color: var(--ink-3);
        cursor: pointer;
      }
      .ico:hover {
        background: var(--bg);
        color: var(--ink);
      }
      .ico.armed,
      .ico.armed:hover {
        background: var(--red-fill);
        color: #fff;
      }
      .ico:disabled {
        opacity: 0.4;
        cursor: not-allowed;
      }
      @media (hover: hover) {
        li:not(.on):not(:hover):not(:focus-within) .ico {
          opacity: 0;
        }
      }
      .foot {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: var(--s1) var(--s2) 0;
        border-top: 1px solid var(--rule);
      }
    `,
  ];

  constructor() {
    super();
    this.open = false;
    this.renaming = false;
    this.arming = null;
  }

  disconnectedCallback(): void {
    this.#close();
    super.disconnectedCallback();
  }

  #outside = (e: PointerEvent) => {
    if (!e.composedPath().includes(this)) this.#close();
  };

  #toggle(): void {
    if (this.open) this.#close();
    else {
      this.open = true;
      document.addEventListener("pointerdown", this.#outside, true);
    }
  }

  #close(focus = false): void {
    if (!this.open) return;
    this.open = false;
    this.renaming = false;
    this.#disarm();
    document.removeEventListener("pointerdown", this.#outside, true);
    if (focus) this.renderRoot.querySelector<HTMLElement>(".name")?.focus();
  }

  #keydown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    this.#close(true);
  };

  #disarm = (): void => {
    clearTimeout(this.#armTimer);
    this.arming = null;
  };

  /**
   * The first press arms a kit's delete (red), the second deletes it. The menu stays open, the open kit's row taking
   * the focus the gone button had (Esc still closes the menu).
   */
  async #delete(id: string): Promise<void> {
    if (this.arming === id) {
      this.#disarm();
      await samples.deleteKit(id);
      await this.updateComplete;
      if (this.open) this.renderRoot.querySelector<HTMLElement>("li.on .pick")?.focus();
      return;
    }
    clearTimeout(this.#armTimer);
    this.arming = id;
    this.#armTimer = setTimeout(this.#disarm, 3000);
  }

  async #rename(): Promise<void> {
    this.renaming = true;
    await this.updateComplete;
    const input = this.renderRoot.querySelector<HTMLInputElement>(".rename");
    input?.focus();
    input?.select();
  }

  #commit(input: HTMLInputElement): void {
    if (!this.renaming) return;
    this.renaming = false;
    const name = input.value.trim();
    if (name) void samples.renameKit(name);
  }

  #lights(frames: number) {
    const lit = Math.min(LIGHTS, Math.ceil((frames / DRUM_MAX_FRAMES) * LIGHTS));
    return html`<span class="lights ${frames > DRUM_MAX_FRAMES ? "over" : ""}" aria-hidden="true"
      >${Array.from({ length: LIGHTS }, (_, i) => html`<i class=${i < lit ? "on" : ""}></i>`)}</span
    >`;
  }

  #pop() {
    const s = this.#state.value;
    const busy = !!s.busy;
    const empty = !s.kit.keys.some(Boolean);
    const room = KIT_LIBRARY_MAX - s.kits.length + (empty ? 1 : 0);
    return html`<div class="pop" id="kits" role="group" aria-label="kits in this browser" @keydown=${this.#keydown}>
      <div class="head">
        <span class="label">kits in this browser</span>
        <span class="count">${s.kits.length} of ${KIT_LIBRARY_MAX}</span>
      </div>
      <ul>
        ${kitsByChange(s.kits).map((e) => {
          const on = e.id === s.kitId;
          const name =
            on && this.renaming
              ? html`<input
                  class="rename"
                  aria-label="kit name"
                  maxlength="31"
                  .value=${e.name}
                  @click=${(ev: Event) => ev.stopPropagation()}
                  @keydown=${(ev: KeyboardEvent) => {
                    ev.stopPropagation();
                    if (ev.key === "Enter") this.#commit(ev.target as HTMLInputElement);
                    if (ev.key === "Escape") this.renaming = false;
                  }}
                  @blur=${(ev: FocusEvent) => this.#commit(ev.target as HTMLInputElement)}
                />`
              : html`<b>${e.name}</b>`;
          return html`<li class=${on ? "on" : ""}>
            <button
              class="pick"
              aria-current=${on ? "true" : "false"}
              title=${on ? "double-click to rename" : `open ${e.name}`}
              ?disabled=${busy}
              @click=${() => {
                if (on) return;
                this.#close();
                void samples.openKit(e.id);
              }}
              @dblclick=${() => on && this.#rename()}
            >
              <span class="dot"></span>${name}${this.#lights(e.frames)}<span class="secs"
                >${(e.frames / OPZ_SAMPLE_RATE).toFixed(1)} s</span
              >
            </button>
            <button
              class="ico"
              title="duplicate"
              aria-label="duplicate ${e.name}"
              ?disabled=${busy || !e.keys || room <= 0}
              @click=${() => {
                this.#close();
                void samples.duplicateKit(e.id);
              }}
            >
              ${sampleIcons.dup}
            </button>
            <button
              class="ico ${this.arming === e.id ? "armed" : ""}"
              title=${this.arming === e.id ? "press again to delete" : "delete"}
              aria-label=${this.arming === e.id ? `press again to delete ${e.name}` : `delete ${e.name}`}
              ?disabled=${busy}
              @click=${() => void this.#delete(e.id)}
              @pointerleave=${(ev: PointerEvent) => {
                // a finger lifting leaves too: on touch only the timer disarms
                if (ev.pointerType === "mouse" && this.arming === e.id) this.#disarm();
              }}
              @blur=${() => this.arming === e.id && this.#disarm()}
              @keydown=${(ev: KeyboardEvent) => {
                if (ev.key !== "Escape" || this.arming !== e.id) return;
                ev.stopPropagation();
                this.#disarm();
              }}
            >
              ${sampleIcons.clear}
            </button>
          </li>`;
        })}
      </ul>
      <div class="foot">
        <button
          class="btn small quiet"
          title=${empty ? "this kit is empty" : room <= 0 ? `this browser keeps ${KIT_LIBRARY_MAX} kits` : "a new empty kit"}
          ?disabled=${busy || empty || room <= 0}
          @click=${() => {
            this.#close();
            void samples.newKit();
          }}
        >
          ${sampleIcons.plus} new kit
        </button>
        <button
          class="btn small quiet"
          ?disabled=${busy || !s.kits.some((e) => e.keys)}
          @click=${() => {
            this.#close();
            void samples.exportKits();
          }}
        >
          save all .zip
        </button>
      </div>
    </div>`;
  }

  render() {
    const s = this.#state.value;
    return html`<button
        class="name"
        aria-expanded=${this.open ? "true" : "false"}
        aria-controls="kits"
        title="the kits in this browser"
        @click=${() => this.#toggle()}
        @keydown=${this.#keydown}
      >
        <span>${s.kit.name}</span>${sampleIcons.down}
      </button>
      ${this.open ? this.#pop() : nothing}`;
  }
}

customElements.define("oz-kit-menu", OzKitMenu);

declare global {
  interface HTMLElementTagNameMap {
    "oz-kit-menu": OzKitMenu;
  }
}
