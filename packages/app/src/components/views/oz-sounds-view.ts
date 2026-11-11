import catalog from "virtual:op-zoo-catalog";
import { type CatalogEntry, TRACKS } from "@op-zoo/core";
import { css, html, LitElement } from "lit";
import { TRACK_LABELS } from "../../flows/restore.ts";
import type { SlotEdit, SlotTarget } from "../../flows/sounds.ts";
import { fitsTrack } from "../../services/catalog.ts";
import { DEMO_CATALOG } from "../../services/demo.ts";
import { formatDate } from "../../services/files.ts";
import { app } from "../../state/app.ts";
import { currentSlots } from "../../state/slots.ts";
import { StoreController } from "../../state/store.ts";
import { base } from "../../styles/shared.ts";
import type { OzInstallSheet } from "../oz-install-sheet.ts";
import "../oz-install-sheet.ts";
import "../oz-slot-keys.ts";
import "../oz-slot-picker.ts";

const GROUPS: Array<{ name: string; tracks: number[] }> = [
  { name: "drums", tracks: [0, 1, 2, 3] },
  { name: "synths", tracks: [4, 5, 6, 7] },
  { name: "effects", tracks: [8, 9, 10] },
];

/** The picks not applied yet, kept for the session: reading an engine's guide from the picker loses nothing. */
const kept: { track: number; edits: Map<string, SlotTarget> } = { track: 4, edits: new Map() };

/**
 * Sounds: every sound slot as the OP-Z's black keys, filled with what is on the device now. Pick curated engines,
 * see what will change (yellow), reset to current, apply.
 */
export class OzSoundsView extends LitElement {
  static properties = {
    track: { state: true },
    edits: { state: true },
    picking: { state: true },
  };
  declare track: number;
  /** `track:slot` → what goes there. */
  declare edits: Map<string, SlotTarget>;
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
    `,
  ];

  constructor() {
    super();
    this.track = kept.track;
    this.edits = kept.edits;
    this.picking = null;
  }

  /** Reads the slots on demand: connecting stays light so the next backup's first read is fresh and fast. */
  updated(): void {
    kept.track = this.track;
    kept.edits = this.edits;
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
    const next = new Map(this.edits);
    const key = `${this.track}:${this.picking}`;
    if (target) next.set(key, target);
    else next.delete(key);
    this.edits = next;
    this.picking = null;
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
    const entries = this.#catalog;
    const lookup = (id: number) => entries.find((e) => e.manifest.plug.id === id)?.manifest;
    void this.renderRoot.querySelector<OzInstallSheet>("oz-install-sheet")?.start(edits, lookup);
  }

  render() {
    const s = this.#state.value;
    if (s.connection.status === "on" && !s.device) {
      return html`<h1>sounds</h1>
        <p class="note">Reading the slots from the OP-Z…</p>`;
    }
    const current = currentSlots(s, this.#catalog);
    const changes = this.edits.size;
    const cells = current?.cells.get(this.track) ?? [];
    const pickingCell = this.picking !== null ? (cells.find((c) => c.slot === this.picking) ?? null) : null;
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
              <span class="label">${current.live ? "from the OP-Z, read" : "from your backup of"} ${formatDate(current.at)}</span>
              ${current.live ? null : html`<button class="btn small" @click=${() => app.openConnect()}>connect to change</button>`}
            </div>
            <div class="tabs" role="tablist" aria-label="tracks">
              ${GROUPS.map(
                (g) => html`<div class="group">
                  <span class="label">${g.name}</span>
                  <div class="group-tabs">
                    ${g.tracks.map(
                      (
                        t,
                      ) => html`<button class="tab" role="tab" aria-selected=${this.track === t} @click=${() => (this.track = t)}>
                        ${TRACK_LABELS[t]}${this.#trackEdits(t).size ? html`<span class="dot yellow" aria-label="changed"></span>` : null}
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
              @pick=${(e: CustomEvent<{ slot: number }>) => (this.picking = e.detail.slot)}
            ></oz-slot-keys>
            ${
              this.#catalog.length === 0
                ? html`<p class="note">
                  No curated engines yet: the first op-zoo synths and effects are on the way. Until then this shows what
                  sits in every slot.
                </p>`
                : null
            }
          `
      }
      ${
        changes > 0
          ? html`<div class="bar" role="region" aria-label="pending changes">
            <strong>${changes} ${changes === 1 ? "slot" : "slots"} will change</strong>
            <div>
              <button class="btn quiet" @click=${() => (this.edits = new Map())}>reset to current</button>
              <button class="btn primary" ?disabled=${s.job?.status === "running"} @click=${() => this.#apply()}>
                review &amp; apply
              </button>
            </div>
          </div>`
          : null
      }
      <oz-slot-picker
        .open=${this.picking !== null}
        .heading=${`${TRACK_LABELS[this.track]} · slot ${this.picking ?? ""}`}
        .tape=${this.track === 10}
        .cell=${pickingCell}
        .edit=${this.picking !== null ? this.edits.get(`${this.track}:${this.picking}`) : undefined}
        .options=${this.#catalog.filter((e) => fitsTrack(e, TRACKS[this.track]))}
        @choose=${(e: CustomEvent<{ target: SlotTarget | null }>) => this.#choose(e.detail.target)}
        @close=${() => (this.picking = null)}
      ></oz-slot-picker>
      <oz-install-sheet @applied=${() => (this.edits = new Map())}></oz-install-sheet>
    `;
  }
}

customElements.define("oz-sounds-view", OzSoundsView);
