import { css, html, LitElement } from "lit";
import type { SlotTarget } from "../flows/sounds.ts";
import { app } from "../state/app.ts";
import { base } from "../styles/shared.ts";
import type { CellOrigin } from "./oz-slot-grid.ts";

export interface KeyCell {
  slot: number;
  plugId: number | null;
  name: string;
  origin: CellOrigin;
}

export function targetName(t: SlotTarget): string {
  return t.kind === "engine" ? t.entry.manifest.plug.name : t.name;
}

/**
 * One track's ten sound slots as the OP-Z's black keys. Changed keys get a yellow ring and show what they replace;
 * your own samples are blue and locked. Emits `pick` with the slot number.
 */
export class OzSlotKeys extends LitElement {
  static properties = {
    track: { type: Number },
    trackLabel: { type: String, attribute: "track-label" },
    cells: { attribute: false },
    edits: { attribute: false },
  };
  declare track: number;
  declare trackLabel: string;
  declare cells: KeyCell[];
  declare edits: Map<number, SlotTarget>;

  static styles = [
    base,
    css`
      :host {
        display: grid;
        grid-template-columns: repeat(5, minmax(0, 1fr));
        gap: var(--s2);
      }
      @media (min-width: 900px) {
        :host {
          grid-template-columns: repeat(10, minmax(0, 1fr));
        }
      }
      .key {
        position: relative;
        display: grid;
        align-content: space-between;
        gap: var(--s2);
        min-height: 92px;
        padding: var(--s2);
        border: 0;
        border-radius: 8px;
        background: var(--key);
        color: var(--key-ink);
        text-align: left;
        cursor: pointer;
        box-shadow: 0 2px 0 0 var(--surface-2);
        transition:
          transform var(--t-fast) var(--ease-out),
          box-shadow var(--t-fast) var(--ease-out);
        -webkit-tap-highlight-color: transparent;
      }
      .key:active {
        transform: translateY(2px);
        box-shadow: 0 0 0 0 var(--surface-2);
      }
      .n {
        font-weight: 800;
        font-size: var(--text-xs);
        opacity: 0.6;
      }
      .name {
        font-stretch: 75%;
        font-weight: 700;
        font-size: var(--text-sm);
        line-height: 1.15;
        overflow-wrap: anywhere;
        display: -webkit-box;
        -webkit-line-clamp: 3;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }
      .was {
        display: block;
        font-size: 10px;
        font-stretch: 75%;
        text-decoration: line-through;
        opacity: 0.75;
      }
      .key.empty {
        background: transparent;
        color: var(--ink-3);
        box-shadow: inset 0 0 0 1px var(--rule);
      }
      .key.user-sample {
        background: var(--blue-fill);
        color: #fff;
        cursor: not-allowed;
      }
      .key.op-zoo {
        background: var(--green-fill);
        color: #06140c;
      }
      .key.changed {
        outline: 3px solid var(--yellow-fill);
        outline-offset: 2px;
      }
      .lock {
        position: absolute;
        top: var(--s2);
        right: var(--s2);
        width: 12px;
        height: 12px;
      }
    `,
  ];

  constructor() {
    super();
    this.track = 0;
    this.trackLabel = "";
    this.cells = [];
    this.edits = new Map();
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.setAttribute("role", "group");
  }

  updated(): void {
    this.setAttribute("aria-label", `${this.trackLabel} slots`);
  }

  #press(slot: number, locked: boolean) {
    if (locked) {
      app.toast("Your own samples stay put: the OP-Z deletes a sample left in no slot.", "info");
      return;
    }
    this.dispatchEvent(new CustomEvent("pick", { detail: { slot } }));
  }

  render() {
    return Array.from({ length: 10 }, (_, i) => {
      const slot = i + 1;
      const cell = this.cells.find((c) => c.slot === slot) ?? {
        slot,
        plugId: null,
        name: "empty",
        origin: "empty" as const,
      };
      const edit = this.edits.get(slot);
      const locked = cell.origin === "user-sample";
      const origin = edit?.kind === "engine" ? "op-zoo" : cell.origin;
      const now = edit ? targetName(edit) : cell.origin === "empty" ? "—" : cell.name;
      return html`<button
        class="key ${origin} ${edit ? "changed" : ""}"
        aria-disabled=${locked}
        @click=${() => this.#press(slot, locked)}
        aria-label="slot ${slot}: ${edit ? `${now}, replaces ${cell.name}` : now}${locked ? ", your sample, locked" : ""}"
      >
        <span class="n">${slot}</span>
        ${
          locked
            ? html`<svg class="lock" viewBox="0 0 12 12" aria-hidden="true">
              <rect x="2" y="5.5" width="8" height="5.5" rx="1" fill="currentColor" />
              <path d="M4 5.5V4a2 2 0 0 1 4 0v1.5" fill="none" stroke="currentColor" stroke-width="1.3" />
            </svg>`
            : null
        }
        <span>${edit ? html`<span class="was">${cell.name}</span>` : null}<span class="name">${now}</span></span>
      </button>`;
    });
  }
}

customElements.define("oz-slot-keys", OzSlotKeys);
