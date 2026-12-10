import { css, html, LitElement, nothing } from "lit";
import { base } from "../styles/shared.ts";

/**
 * A sheet on <dialog>: slides up from the bottom on phones, centred panel on wider screens. Used only where focus
 * must be held — confirming a write to the device, connecting, picking a plug. `wide` makes it room for a waveform;
 * the `head` slot replaces the heading's text (the heading still names the dialog), `tools` sits before close. A click
 * on the backdrop closes it (only when it was pressed there too, so a drag let go outside doesn't), unless
 * `lightDismiss` is off: then only close and Esc do.
 */
export class OzSheet extends LitElement {
  static properties = {
    open: { type: Boolean, reflect: true },
    heading: { type: String },
    subheading: { type: String },
    dismissible: { type: Boolean },
    wide: { type: Boolean, reflect: true },
    lightDismiss: { type: Boolean },
    actions: { state: true },
  };
  declare open: boolean;
  declare heading: string;
  /** One quiet line under the heading: what holds for everything in the sheet. */
  declare subheading: string;
  declare dismissible: boolean;
  declare wide: boolean;
  declare lightDismiss: boolean;
  /** Something sits in the actions slot (else the footer is hidden). */
  declare actions: boolean;

  static styles = [
    base,
    css`
      dialog {
        border: 0;
        padding: 0;
        margin: auto auto 0;
        width: 100%;
        max-width: 640px;
        max-height: min(88dvh, 820px);
        background: var(--surface);
        color: var(--ink);
        border-radius: 14px 14px 0 0;
        box-shadow: var(--shadow-sheet);
        overflow: hidden;
        display: none;
        flex-direction: column;
      }
      :host([wide]) dialog {
        max-width: 1000px;
        max-height: min(94dvh, 900px);
      }
      dialog[open] {
        display: flex;
        animation: rise var(--t-med) var(--ease-out);
      }
      /* the dialog takes focus itself when nothing in it asks for it: the container needs no ring */
      dialog:focus-visible {
        outline: none;
      }
      dialog::backdrop {
        background: var(--scrim);
        animation: fade var(--t-med) var(--ease-out);
      }
      .head {
        display: flex;
        align-items: center;
        gap: var(--s3);
        padding: var(--s4) var(--s4) var(--s3) var(--s5);
        border-bottom: 1px solid var(--rule);
      }
      .title {
        flex: 1;
        display: grid;
        gap: var(--s1);
        min-width: 0;
      }
      .head h2 {
        font-size: var(--text-lg);
      }
      .head p {
        margin: 0;
        font-size: var(--text-sm);
        color: var(--ink-3);
      }
      .close {
        width: var(--tap);
        height: var(--tap);
        padding: 0;
        border-radius: 50%;
      }
      .body {
        padding: var(--s5);
        overflow: auto;
        overscroll-behavior: contain;
        /* content basis: a 0 basis collapses the body in WebKit, where the dialog's height is auto */
        flex: 1 1 auto;
        min-height: 0;
      }
      .foot {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s2);
        justify-content: flex-end;
        padding: var(--s3) var(--s5) calc(var(--s3) + env(safe-area-inset-bottom));
        border-top: 1px solid var(--rule);
      }
      .foot[hidden] {
        display: none;
      }
      /* no footer: the body keeps clear of the home indicator */
      .body:has(+ .foot[hidden]) {
        padding-bottom: calc(var(--s5) + env(safe-area-inset-bottom));
      }
      @media (min-width: 720px) {
        dialog {
          margin: auto;
          border-radius: 14px;
          box-shadow: 0 24px 64px -24px rgb(0 0 0 / 0.45);
        }
        .foot {
          padding-bottom: var(--s3);
        }
      }
      @keyframes rise {
        from {
          transform: translateY(24px);
          opacity: 0;
        }
      }
      @keyframes fade {
        from {
          opacity: 0;
        }
      }
    `,
  ];

  constructor() {
    super();
    this.open = false;
    this.heading = "";
    this.subheading = "";
    this.dismissible = true;
    this.wide = false;
    this.lightDismiss = true;
    this.actions = false;
  }

  #pressedBackdrop = false;

  get #dialog(): HTMLDialogElement | null {
    return this.renderRoot.querySelector("dialog");
  }

  updated(changed: Map<string, unknown>): void {
    const dialog = this.#dialog;
    if (!dialog || !changed.has("open")) return;
    if (this.open && !dialog.open) {
      dialog.showModal();
      // the same dialog serves every opening: start at the top, not where it was left
      const body = this.renderRoot.querySelector(".body");
      if (body) body.scrollTop = 0;
      // autofocus on slotted content isn't honoured everywhere (WebKit focuses the dialog); without one the dialog
      // takes focus itself, so the close button wears no focus ring until the keyboard moves to it
      const first = this.querySelector<HTMLElement>("[autofocus]");
      if (first) first.focus();
      else {
        dialog.tabIndex = -1;
        dialog.focus();
      }
    }
    if (!this.open && dialog.open) dialog.close();
  }

  #close = () => {
    if (!this.dismissible) return;
    this.open = false;
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  };

  #onCancel = (e: Event) => {
    e.preventDefault();
    this.#close();
  };

  #onPointerDown = (e: PointerEvent) => {
    this.#pressedBackdrop = e.target === this.#dialog;
  };

  #onClick = (e: MouseEvent) => {
    const backdrop = this.#pressedBackdrop && e.target === this.#dialog;
    this.#pressedBackdrop = false;
    if (backdrop && this.lightDismiss) this.#close();
  };

  render() {
    return html`<dialog
      aria-label=${this.heading}
      aria-describedby=${this.subheading ? "d" : nothing}
      @cancel=${this.#onCancel}
      @pointerdown=${this.#onPointerDown}
      @click=${this.#onClick}
    >
      <div class="head">
        <div class="title">
          <slot name="head">
            <h2 id="t">${this.heading}</h2>
            ${this.subheading ? html`<p id="d">${this.subheading}</p>` : null}
          </slot>
        </div>
        <slot name="tools"></slot>
        ${
          this.dismissible
            ? html`<button class="btn quiet close" @click=${this.#close} aria-label="close">
              <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
                <path d="M4 4l10 10M14 4L4 14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
              </svg>
            </button>`
            : null
        }
      </div>
      <div class="body"><slot></slot></div>
      <div class="foot" ?hidden=${!this.actions}>
        <slot
          name="actions"
          @slotchange=${(e: Event) => {
            this.actions = (e.target as HTMLSlotElement).assignedElements().length > 0;
          }}
        ></slot>
      </div>
    </dialog>`;
  }
}

customElements.define("oz-sheet", OzSheet);
