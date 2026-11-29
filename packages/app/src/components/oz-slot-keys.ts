import { css, html, LitElement } from "lit";
import type { SlotTarget } from "../flows/sounds.ts";
import { iconMask } from "../services/engine-docs.ts";
import { base } from "../styles/shared.ts";

export type CellOrigin = "te" | "user-sample" | "zoon" | "other" | "empty";

export interface KeyCell {
  slot: number;
  plugId: number | null;
  name: string;
  origin: CellOrigin;
  /** The engine's icon (a zoon engine's own, or zoon's drawing for a TE plug). */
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
 * One track's ten slots as the OP-Z's black keys, with each plug's icon. Changed keys get a yellow ring and
 * show what they replace (a cleared one reads "—"); a zoon engine says "zoon" above its name, your own sample "yours"
 * on a hatched key; a zoon engine with a newer version in the catalog is marked "update".
 * Emits `pick` with the slot number.
 */
export class OzSlotKeys extends LitElement {
  static properties = {
    track: { type: Number },
    trackLabel: { type: String, attribute: "track-label" },
    cells: { attribute: false },
    edits: { attribute: false },
    updates: { attribute: false },
    readonly: { type: Boolean },
  };
  declare track: number;
  declare trackLabel: string;
  declare cells: KeyCell[];
  declare edits: Map<number, SlotTarget>;
  /** Plug ids of the engines the pending changes bring up to date. */
  declare updates: ReadonlySet<number>;
  /** Shown only: the OP-Z can't be changed (engines zoon doesn't know on it). */
  declare readonly: boolean;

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
        min-height: 96px;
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
      :host([readonly]) .key {
        cursor: default;
      }
      .key:active:not([aria-disabled="true"]) {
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
      /* your own sample or kit: the same key, finely hatched */
      .key.user-sample {
        background-image: repeating-linear-gradient(
          -45deg,
          transparent 0 5px,
          color-mix(in srgb, var(--key-ink) 16%, transparent) 5px 6.5px
        );
      }
      .tag {
        display: block;
        font-stretch: 75%;
        font-weight: 700;
        font-size: 10px;
        letter-spacing: 0.02em;
        opacity: 0.7;
      }
      .key.changed {
        outline: 3px solid var(--yellow-fill);
        outline-offset: 0;
      }
      .art {
        position: absolute;
        top: var(--s2);
        right: var(--s2);
        width: 30px;
        height: 30px;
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
    this.readonly = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.setAttribute("role", "group");
  }

  updated(): void {
    this.setAttribute("aria-label", `${this.trackLabel} slots`);
  }

  #press(slot: number) {
    if (this.readonly) return;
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
      const mine = cell.origin === "user-sample" && !edit;
      const origin = !edit ? cell.origin : edit.kind === "engine" ? "zoon" : edit.kind === "empty" ? "empty" : "te";
      const now = edit ? (edit.kind === "empty" ? "—" : targetName(edit)) : cell.origin === "empty" ? "—" : cell.name;
      const icon = edit ? targetIcon(edit) : cell.icon;
      const tag = origin === "zoon" ? "zoon" : origin === "user-sample" ? "yours" : "";
      const update = edit ? undefined : cell.update;
      const updating = update !== undefined && cell.plugId !== null && this.updates.has(cell.plugId);
      const label = edit
        ? `${targetName(edit)}, replaces ${cell.name}`
        : update
          ? `${now}, ${updating ? `updates from version ${update.from} to ${update.to}` : `version ${update.to} available`}`
          : now;
      return html`<button
        class="key ${origin} ${edit || updating ? "changed" : ""}"
        aria-disabled=${this.readonly ? "true" : "false"}
        @click=${() => this.#press(slot)}
        aria-label="slot ${slot}: ${label}${mine ? ", your sample" : !edit && origin === "zoon" ? ", zoon engine" : ""}"
      >
        <span class="n">${slot}</span>
        ${
          update && !updating
            ? html`<span class="badge" aria-hidden="true">update</span>`
            : icon
              ? html`<span class="art" aria-hidden="true" style="--icon: ${iconMask(icon)}"></span>`
              : null
        }
        <span>
          ${tag ? html`<span class="tag" aria-hidden="true">${tag}</span>` : null}
          ${edit ? html`<span class="was">${cell.name}</span>` : null}
          ${updating ? html`<span class="ver"><s>v${update.from}</s> → v${update.to}</span>` : null}
          <span class="name">${now}</span>
        </span>
      </button>`;
    });
  }
}

customElements.define("oz-slot-keys", OzSlotKeys);
