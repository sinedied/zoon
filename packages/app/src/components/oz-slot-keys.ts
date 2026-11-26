import { css, html, LitElement } from "lit";
import type { SlotTarget } from "../flows/sounds.ts";
import { iconMask } from "../services/engine-docs.ts";
import { app } from "../state/app.ts";
import { base } from "../styles/shared.ts";

export type CellOrigin = "te" | "user-sample" | "zoon" | "other" | "empty";

export const ORIGIN_LABEL: Record<CellOrigin, string> = {
  te: "teenage engineering",
  "user-sample": "your sample",
  zoon: "zoon engine",
  other: "other",
  empty: "empty",
};

export interface KeyCell {
  slot: number;
  plugId: number | null;
  name: string;
  origin: CellOrigin;
  /** The engine's icon (a zoon engine's own, or zoon's drawing for a TE sound). */
  icon?: string;
  /** A zoon engine the OP-Z has in an older version than the catalog's (live slots only). */
  update?: { from: number; to: number };
}

export function targetName(t: SlotTarget): string {
  return t.kind === "engine" ? t.entry.manifest.plug.name : t.kind === "plug" ? t.name : "empty";
}

export function targetIcon(t: SlotTarget): string | undefined {
  return t.kind === "engine" ? t.entry.icon : t.kind === "plug" ? t.icon : undefined;
}

/**
 * One track's ten sound slots as the OP-Z's black keys, with each engine's icon. Changed keys get a yellow ring and
 * show what they replace (a cleared one reads "—"); your own samples are blue and locked; a zoon engine with a newer
 * version in the catalog is marked "update".
 * Emits `pick` with the slot number.
 */
export class OzSlotKeys extends LitElement {
  static properties = {
    track: { type: Number },
    trackLabel: { type: String, attribute: "track-label" },
    cells: { attribute: false },
    edits: { attribute: false },
    updates: { attribute: false },
  };
  declare track: number;
  declare trackLabel: string;
  declare cells: KeyCell[];
  declare edits: Map<number, SlotTarget>;
  /** Plug ids of the engines the pending changes bring up to date. */
  declare updates: ReadonlySet<number>;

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
      }
      .ver {
        display: block;
        font-size: 10px;
        font-stretch: 75%;
        font-weight: 700;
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
      .key.zoon {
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
      .art {
        position: absolute;
        top: var(--s2);
        right: var(--s2);
        width: 22px;
        height: 22px;
        -webkit-mask: var(--icon) center / contain no-repeat;
        mask: var(--icon) center / contain no-repeat;
        background: currentColor;
      }
      .badge {
        position: absolute;
        top: 6px;
        right: 6px;
        padding: 1px 5px;
        border-radius: var(--radius-round);
        background: var(--yellow-fill);
        color: #111214;
        font-stretch: 75%;
        font-weight: 800;
        font-size: 10px;
        line-height: 1.3;
      }
    `,
  ];

  constructor() {
    super();
    this.track = 0;
    this.trackLabel = "";
    this.cells = [];
    this.edits = new Map();
    this.updates = new Set();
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
      const origin = !edit ? cell.origin : edit.kind === "engine" ? "zoon" : edit.kind === "empty" ? "empty" : "te";
      const now = edit ? (edit.kind === "empty" ? "—" : targetName(edit)) : cell.origin === "empty" ? "—" : cell.name;
      const icon = edit ? targetIcon(edit) : cell.icon;
      const update = edit ? undefined : cell.update;
      const updating = update !== undefined && cell.plugId !== null && this.updates.has(cell.plugId);
      const label = edit
        ? `${targetName(edit)}, replaces ${cell.name}`
        : update
          ? `${now}, ${updating ? `updates from version ${update.from} to ${update.to}` : `version ${update.to} available`}`
          : now;
      return html`<button
        class="key ${origin} ${edit || updating ? "changed" : ""}"
        aria-disabled=${locked}
        @click=${() => this.#press(slot, locked)}
        aria-label="slot ${slot}: ${label}${locked ? ", your sample, locked" : ""}"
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
        ${
          update && !updating
            ? html`<span class="badge" aria-hidden="true">update</span>`
            : icon && !locked
              ? html`<span class="art" aria-hidden="true" style="--icon: ${iconMask(icon)}"></span>`
              : null
        }
        <span>
          ${edit ? html`<span class="was">${cell.name}</span>` : null}
          ${updating ? html`<span class="ver"><s>v${update.from}</s> → v${update.to}</span>` : null}
          <span class="name">${now}</span>
        </span>
      </button>`;
    });
  }
}

customElements.define("oz-slot-keys", OzSlotKeys);
