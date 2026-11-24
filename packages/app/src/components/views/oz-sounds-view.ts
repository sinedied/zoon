import catalog from "virtual:zoon-catalog";
import { type CatalogEntry, type OutdatedEngine, outdatedEngines } from "@zoon/core";
import { css, html, LitElement } from "lit";
import { TRACK_LABELS } from "../../flows/restore.ts";
import type { SlotEdit, SlotTarget } from "../../flows/sounds.ts";
import { DEMO_CATALOG } from "../../services/demo.ts";
import { formatDate } from "../../services/files.ts";
import { app } from "../../state/app.ts";
import { currentSlots, slotOptions } from "../../state/slots.ts";
import { StoreController } from "../../state/store.ts";
import { base } from "../../styles/shared.ts";
import type { OzInstallSheet } from "../oz-install-sheet.ts";
import "../oz-install-sheet.ts";
import "../oz-slot-keys.ts";
import "../oz-slot-picker.ts";

const GROUPS: Array<{ name: string; tracks: number[] }> = [
  { name: "drums", tracks: [0, 1, 2, 3] },
  { name: "synths", tracks: [4, 5, 6, 7] },
  { name: "effects", tracks: [8, 9, 10, 11] },
];

/** The picks not applied yet, kept for the session: reading an engine's guide from the picker loses nothing. */
const kept: { track: number; edits: Map<string, SlotTarget>; updates: Set<number> } = {
  track: 4,
  edits: new Map(),
  updates: new Set(),
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Sounds: every sound slot as the OP-Z's black keys, filled with what is on the device now (while it is away, as last
 * seen). Pick curated engines or the OP-Z's own sounds, clear slots, bring zoon engines up to date, see what will
 * change (yellow), reset to current, apply.
 */
export class OzSoundsView extends LitElement {
  static properties = {
    track: { state: true },
    edits: { state: true },
    updates: { state: true },
    picking: { state: true },
  };
  declare track: number;
  /** `track:slot` → what goes there. */
  declare edits: Map<string, SlotTarget>;
  /** Plug ids of the engines on the OP-Z to bring up to date where they are. */
  declare updates: Set<number>;
  declare picking: number | null;

  #state = new StoreController(this, app.store);

  static styles = [
    base,
    css`
      :host {
        display: grid;
        gap: var(--s5);
        max-width: 960px;
        padding-bottom: 88px;
      }
      h1 {
        font-size: var(--text-3xl);
      }
      .source {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s2) var(--s3);
      }
      .tabs {
        display: flex;
        gap: var(--s4);
        overflow-x: auto;
        scrollbar-width: none;
        margin: 0 calc(-1 * var(--s4));
        padding: 0 var(--s4) var(--s1);
      }
      .group {
        display: grid;
        gap: var(--s2);
        flex: none;
      }
      .group-tabs {
        display: flex;
        gap: 4px;
      }
      .tab {
        position: relative;
        min-width: 58px;
        min-height: var(--tap);
        padding: 0 var(--s3);
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink-2);
        font-stretch: 75%;
        font-weight: 700;
        font-size: var(--text-sm);
        cursor: pointer;
      }
      .tab:hover {
        border-color: var(--ink-3);
      }
      .tab[aria-selected="true"] {
        background: var(--key);
        border-color: var(--key);
        color: var(--key-ink);
      }
      .tab .dot {
        position: absolute;
        top: 5px;
        right: 5px;
        width: 6px;
        height: 6px;
      }
      .bar {
        position: fixed;
        left: 0;
        right: 0;
        bottom: calc(57px + env(safe-area-inset-bottom));
        z-index: 4;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: var(--s2) var(--s3);
        padding: var(--s3) var(--s4);
        background: var(--surface);
        border-top: 2px solid var(--yellow-fill);
        animation: up var(--t-med) var(--ease-out);
      }
      .bar strong {
        font-stretch: 87.5%;
      }
      .bar div {
        display: flex;
        gap: var(--s2);
      }
      @media (min-width: 900px) {
        .bar {
          left: 208px;
          bottom: 0;
          padding: var(--s3) var(--s6);
        }
        .tabs {
          margin: 0;
          padding: 0;
        }
      }
      @keyframes up {
        from {
          transform: translateY(100%);
        }
      }
      .empty-state {
        display: grid;
        gap: var(--s3);
        padding: var(--s5) 0;
        border-top: 1px solid var(--rule-strong);
      }
      .empty-state h2 {
        font-size: var(--text-lg);
      }
      .updates {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: var(--s2) var(--s3);
        padding: var(--s3);
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        background: var(--surface);
      }
      .updates p {
        display: flex;
        align-items: baseline;
        gap: var(--s2);
        margin: 0;
        font-size: var(--text-sm);
      }
    `,
  ];

  constructor() {
    super();
    this.track = kept.track;
    this.edits = kept.edits;
    this.updates = kept.updates;
    this.picking = null;
  }

  /** Reads the slots on demand: connecting stays light so the next backup's first read is fresh and fast. */
  updated(): void {
    kept.track = this.track;
    kept.edits = this.edits;
    kept.updates = this.updates;
    const s = app.state;
    if (s.connection.status === "on" && !s.device && !app.busy && !this.#reading) {
      this.#reading = true;
      void app.readDevice().finally(() => {
        this.#reading = false;
      });
    }
  }

  #reading = false;

  get #catalog(): CatalogEntry[] {
    return this.#state.value.connection.via === "demo" ? [...catalog, ...DEMO_CATALOG] : catalog;
  }

  /** The catalog engines the OP-Z has in an older version (none without a live read). */
  get #outdated(): OutdatedEngine<CatalogEntry>[] {
    const device = this.#state.value.device;
    return device ? outdatedEngines(device.settings.plugsFile, this.#catalog) : [];
  }

  /** Plug ids of the engines the pending changes bring up to date: queued updates, or placed in another slot. */
  #pendingUpdates(outdated: OutdatedEngine<CatalogEntry>[]): Set<number> {
    const ids = new Set(outdated.map((o) => o.entry.manifest.plug.id));
    const out = new Set([...this.updates].filter((id) => ids.has(id)));
    for (const t of this.edits.values()) {
      if (t.kind === "engine" && ids.has(t.entry.manifest.plug.id)) out.add(t.entry.manifest.plug.id);
    }
    return out;
  }

  #trackEdits(track: number): Map<number, SlotTarget> {
    const out = new Map<number, SlotTarget>();
    for (const [key, target] of this.edits) {
      const [t, slot] = key.split(":").map(Number);
      if (t === track) out.set(slot, target);
    }
    return out;
  }

  #choose(target: SlotTarget | null) {
    if (this.picking === null) return;
    const cell = currentSlots(app.state, this.#catalog)
      ?.cells.get(this.track)
      ?.find((c) => c.slot === this.picking);
    const next = new Map(this.edits);
    const updates = new Set(this.updates);
    const key = `${this.track}:${this.picking}`;
    next.delete(key);
    if (target?.kind === "engine" && cell?.plugId === target.entry.manifest.plug.id) {
      // the engine already here: bring it up to date (everywhere it is) instead of changing the slot
      if (cell.update) updates.add(cell.plugId);
    } else if (target?.kind === "plug" && cell?.plugId === target.plugId) {
      // already here: nothing changes
    } else if (target) next.set(key, target);
    else if (cell?.plugId != null) updates.delete(cell.plugId);
    this.edits = next;
    this.updates = updates;
    this.picking = null;
  }

  #reset() {
    this.edits = new Map();
    this.updates = new Set();
  }

  #updateAll() {
    this.updates = new Set([...this.updates, ...this.#outdated.map((o) => o.entry.manifest.plug.id)]);
    this.#apply();
  }

  #apply() {
    if (app.state.connection.status !== "on") {
      app.openConnect();
      return;
    }
    const edits: SlotEdit[] = [...this.edits].map(([key, target]) => {
      const [track, slot] = key.split(":").map(Number);
      return { track, slot, target };
    });
    const updates = this.#outdated.filter((o) => this.updates.has(o.entry.manifest.plug.id)).map((o) => o.entry);
    const entries = this.#catalog;
    const lookup = (id: number) => entries.find((e) => e.manifest.plug.id === id)?.manifest;
    void this.renderRoot.querySelector<OzInstallSheet>("oz-install-sheet")?.start(edits, lookup, updates);
  }

  render() {
    const s = this.#state.value;
    if (s.connection.status === "on" && !s.device) {
      return html`<h1>sounds</h1>
        <p class="note">Reading the slots from the OP-Z…</p>`;
    }
    const current = currentSlots(s, this.#catalog);
    const outdated = current?.live ? this.#outdated : [];
    const pending = this.#pendingUpdates(outdated);
    const changed = (track: number) =>
      this.#trackEdits(track).size > 0 ||
      (current?.cells.get(track) ?? []).some((c) => c.plugId !== null && pending.has(c.plugId));
    const summary = [
      this.edits.size ? `${plural(this.edits.size, "slot", "slots")} will change` : "",
      pending.size ? `${plural(pending.size, "engine", "engines")} will update` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const cells = current?.cells.get(this.track) ?? [];
    const pickingCell = this.picking !== null ? (cells.find((c) => c.slot === this.picking) ?? null) : null;
    const running = s.job?.status === "running";
    return html`
      <h1>sounds</h1>
      ${
        !current
          ? html`<div class="empty-state">
            <h2>Your slots appear here</h2>
            <p class="note">
              Connect the OP-Z (or try the demo) to see what sits in every sound slot and swap in curated engines.
            </p>
            <div><button class="btn primary" @click=${() => app.openConnect()}>connect</button></div>
          </div>`
          : html`
            <div class="source">
              <span class="label"
                >${current.live ? "from the OP-Z, read" : current.from === "opz" ? "last read from your OP-Z" : "from your backup of"}
                ${formatDate(current.at)}</span
              >
              ${current.live ? null : html`<button class="btn small" @click=${() => app.openConnect()}>connect to change</button>`}
            </div>
            ${
              outdated.length
                ? html`<div class="updates" role="region" aria-label="engine updates">
                  <p>
                    <span class="dot yellow" aria-hidden="true"></span>
                    <span>
                      Newer in zoon:
                      ${outdated.map((o, i) => html`${i ? ", " : ""}<b>${o.entry.manifest.plug.name}</b> v${o.from} → v${o.to}`)}
                    </span>
                  </p>
                  <button class="btn small" ?disabled=${running} @click=${() => this.#updateAll()}>
                    update ${outdated.length > 1 ? "all" : outdated[0].entry.manifest.plug.name}
                  </button>
                </div>`
                : null
            }
            <div class="tabs" role="tablist" aria-label="tracks">
              ${GROUPS.map(
                (g) => html`<div class="group">
                  <span class="label">${g.name}</span>
                  <div class="group-tabs">
                    ${g.tracks.map(
                      (
                        t,
                      ) => html`<button class="tab" role="tab" aria-selected=${this.track === t} @click=${() => (this.track = t)}>
                        ${TRACK_LABELS[t]}${changed(t) ? html`<span class="dot yellow" aria-label="changed"></span>` : null}
                      </button>`,
                    )}
                  </div>
                </div>`,
              )}
            </div>
            <oz-slot-keys
              .track=${this.track}
              .trackLabel=${TRACK_LABELS[this.track]}
              .cells=${cells}
              .edits=${this.#trackEdits(this.track)}
              .updates=${pending}
              @pick=${(e: CustomEvent<{ slot: number }>) => (this.picking = e.detail.slot)}
            ></oz-slot-keys>
            ${
              this.#catalog.length === 0
                ? html`<p class="note">
                  No curated engines yet: the first zoon synths and effects are on the way. Until then this shows what
                  sits in every slot.
                </p>`
                : null
            }
          `
      }
      ${
        summary
          ? html`<div class="bar" role="region" aria-label="pending changes">
            <strong>${summary}</strong>
            <div>
              <button class="btn quiet" @click=${() => this.#reset()}>reset to current</button>
              <button class="btn primary" ?disabled=${running} @click=${() => this.#apply()}>
                review &amp; apply
              </button>
            </div>
          </div>`
          : null
      }
      <oz-slot-picker
        .open=${this.picking !== null}
        .heading=${`${TRACK_LABELS[this.track]} · slot ${this.picking ?? ""}`}
        .track=${this.track}
        .cell=${pickingCell}
        .edit=${this.picking !== null ? this.edits.get(`${this.track}:${this.picking}`) : undefined}
        .updating=${pickingCell?.plugId != null && pending.has(pickingCell.plugId)}
        .options=${slotOptions(this.track, this.picking ?? 1, current, this.#catalog)}
        @choose=${(e: CustomEvent<{ target: SlotTarget | null }>) => this.#choose(e.detail.target)}
        @close=${() => (this.picking = null)}
      ></oz-slot-picker>
      <oz-install-sheet @applied=${() => this.#reset()}></oz-install-sheet>
    `;
  }
}

customElements.define("oz-sounds-view", OzSoundsView);
