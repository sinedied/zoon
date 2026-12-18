import { type CatalogEntry, TRACK_MASTER, TRACK_TAPE } from "@zoon/core";
import { css, html, LitElement } from "lit";
import { live } from "lit/directives/live.js";
import type { SlotTarget } from "../flows/sounds.ts";
import { iconMask } from "../services/engine-docs.ts";
import type { SlotOptions, SoundOption } from "../state/slots.ts";
import { base } from "../styles/shared.ts";
import type { KeyCell } from "./oz-slot-keys.ts";
import "./oz-sheet.ts";

const NO_OPTIONS: SlotOptions = { clear: false, engines: [], community: [], sounds: [] };

/**
 * Choose what goes in one slot: as it is now, empty, a curated engine made for it, or a plug already on the OP-Z
 * that fits it (teenage engineering's engines and kits). The community's engines come after teenage engineering's,
 * in a band whose switch shows or hides them (`community`: the band's rows are listed). The engine already in the
 * slot, when zoon has a newer version, offers that update; the last slot holding your own sample warns before it
 * is replaced. Emits `choose`, and `community` (detail: on) when the band's switch turns.
 */
export class OzSlotPicker extends LitElement {
  static properties = {
    open: { type: Boolean },
    heading: { type: String },
    track: { type: Number },
    cell: { attribute: false },
    edit: { attribute: false },
    updating: { type: Boolean },
    options: { attribute: false },
    community: { type: Boolean },
  };
  declare open: boolean;
  declare heading: string;
  declare track: number;
  declare cell: KeyCell | null;
  declare edit: SlotTarget | undefined;
  /** The pending changes bring the engine in this slot up to date. */
  declare updating: boolean;
  declare options: SlotOptions;
  /** The community engines are shown. */
  declare community: boolean;

  static styles = [
    base,
    css`
      .stack {
        display: grid;
        gap: var(--s4);
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
      }
      .art {
        flex: none;
        width: 22px;
        height: 22px;
        -webkit-mask: var(--icon) center / contain no-repeat;
        mask: var(--icon) center / contain no-repeat;
        background: currentColor;
      }
      .art.none {
        background: none;
      }

      /* as it is now, clear: side by side */
      .keep {
        display: grid;
        grid-auto-flow: column;
        grid-auto-columns: minmax(0, 1fr);
        gap: var(--s2);
      }
      .pill {
        display: flex;
        align-items: center;
        gap: var(--s3);
        min-width: 0;
        min-height: 52px;
        padding: var(--s2) var(--s3);
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        background: var(--bg);
        text-align: left;
        cursor: pointer;
      }
      .pill:hover {
        border-color: var(--ink-3);
      }
      .pill[aria-pressed="true"] {
        border-color: var(--ink);
        box-shadow: inset 0 0 0 1px var(--ink);
      }
      .pill span {
        display: grid;
        min-width: 0;
        line-height: 1.2;
      }
      .pill b {
        font-stretch: 87.5%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .pill small {
        font-size: var(--text-xs);
        color: var(--ink-2);
      }

      /* a source: its title in a band that stays on top while its plugs scroll under it */
      section h3 {
        position: sticky;
        top: calc(-1 * var(--s5));
        z-index: 2;
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        gap: var(--s3);
        margin: 0 calc(-1 * var(--s5));
        padding: 6px var(--s5);
        background: var(--surface-2);
        font-stretch: 75%;
        font-weight: 700;
        font-size: var(--text-xs);
        letter-spacing: 0.04em;
        color: var(--ink-2);
      }
      section h3 small {
        font-weight: 600;
        font-size: var(--text-xs);
        color: var(--ink-3);
      }
      section > .note {
        padding-top: var(--s3);
      }
      /* the community band's switch, at the band's size */
      section h3 .switch {
        min-height: 0;
        gap: var(--s2);
        font-size: var(--text-xs);
        color: var(--ink-2);
      }
      section h3 .switch input {
        width: 28px;
        height: 16px;
      }
      section h3 .switch input::after {
        top: 2px;
        left: 2px;
        width: 12px;
        height: 12px;
      }
      section h3 .switch input:checked::after {
        translate: 12px 0;
      }
      section h3 .end {
        display: flex;
        align-items: center;
        gap: var(--s3);
      }
      li + li {
        border-top: 1px solid var(--rule);
      }
      /* rows span the sheet's full width, like the bands; a lit row covers the hairlines above and below it */
      .row {
        position: relative;
        display: flex;
        align-items: center;
        gap: var(--s3);
        width: calc(100% + 2 * var(--s5));
        min-height: var(--tap);
        margin: 0 calc(-1 * var(--s5));
        padding: 0 var(--s5);
        border: 0;
        background: none;
        text-align: left;
        cursor: pointer;
      }
      .row:focus-visible {
        outline-offset: -2px;
      }
      @media (hover: hover) {
        .row:hover {
          --lit: color-mix(in srgb, var(--ink) 5%, var(--surface));
          z-index: 1;
          background: var(--lit);
          box-shadow:
            0 -1px 0 var(--lit),
            0 1px 0 var(--lit);
        }
      }
      .row[aria-pressed="true"] {
        z-index: 1;
        background: var(--key);
        color: var(--key-ink);
        box-shadow:
          0 -1px 0 var(--key),
          0 1px 0 var(--key);
      }
      .row b {
        flex: none;
        font-stretch: 87.5%;
      }
      .row .type {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 0.8125rem;
        color: var(--ink-3);
      }
      .row[aria-pressed="true"] .type {
        color: inherit;
        opacity: 0.7;
      }
      .row .check {
        flex: none;
        margin-left: auto;
      }
    `,
  ];

  constructor() {
    super();
    this.open = false;
    this.heading = "";
    this.track = 0;
    this.cell = null;
    this.edit = undefined;
    this.updating = false;
    this.options = NO_OPTIONS;
    this.community = false;
  }

  #choose(target: SlotTarget | null) {
    this.dispatchEvent(new CustomEvent("choose", { detail: { target } }));
  }

  #art(icon: string | undefined) {
    return icon
      ? html`<span class="art" aria-hidden="true" style="--icon: ${iconMask(icon)}"></span>`
      : html`<span class="art none" aria-hidden="true"></span>`;
  }

  /** One plug as a compact row: icon, name, its type (unless the section says it), a check when picked. */
  #row(o: { name: string; type?: string; icon?: string; picked: boolean; choose: () => void }) {
    return html`<li>
      <button class="row" aria-pressed=${o.picked} @click=${o.choose}>
        ${this.#art(o.icon)}
        <b>${o.name}</b>
        ${o.type ? html`<span class="type">${o.type}</span>` : null}
        ${
          o.picked
            ? html`<svg class="check" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3 8.5l3.2 3L13 4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
            </svg>`
            : null
        }
      </button>
    </li>`;
  }

  /** A source's band (its name, as on every track) and rows; a type every row shares ("drum kit") is left out of them. */
  #section(
    label: string,
    name: string,
    rows: { name: string; type: string; icon?: string; picked: boolean; choose: () => void }[],
  ) {
    const types = new Set(rows.map((r) => r.type));
    const shared = rows.length > 1 && types.size === 1 ? [...types][0] : "";
    return html`<section aria-label=${label}>
      <h3><span>${name}</span><small>${rows.length}</small></h3>
      <ul>
        ${rows.map((r) => this.#row(shared ? { ...r, type: undefined } : r))}
      </ul>
    </section>`;
  }

  /** A catalog engine's row: its type, version (dev server) and whether it is in this slot now or updates it. */
  #engineRow(e: CatalogEntry) {
    const cell = this.cell;
    const update = cell?.update;
    const here = cell?.plugId === e.manifest.plug.id;
    const status = here ? (update ? `update v${update.from} → v${update.to}` : "in this slot now") : "";
    const author = e.community && e.manifest.author ? `by @${e.manifest.author}` : "";
    return {
      name: e.manifest.plug.name,
      type: [e.manifest.doc?.type ?? e.manifest.kind, author, e.label, status].filter(Boolean).join(" · "),
      icon: e.icon,
      picked:
        (this.edit?.kind === "engine" && this.edit.entry.manifest.name === e.manifest.name) ||
        (here && !this.edit && this.updating),
      choose: () => this.#choose({ kind: "engine", entry: e }),
    };
  }

  /** The community's band: its switch in the band, its rows only while the community engines are shown. */
  #communitySection(entries: CatalogEntry[]) {
    // the switch shows `community` as the page sets it, not the tap (the first time, a notice decides)
    const toggle = (e: Event) => {
      const input = e.target as HTMLInputElement;
      this.dispatchEvent(new CustomEvent("community", { detail: { on: input.checked } }));
      input.checked = this.community;
    };
    return html`<section aria-label="community engines">
      <h3>
        <span>community</span
        ><span class="end"
          ><small>${entries.length}</small
          ><label class="switch"
            ><input type="checkbox" role="switch" .checked=${live(this.community)} @change=${toggle} />show</label
          ></span
        >
      </h3>
      ${this.community ? html`<ul>${entries.map((e) => this.#row(this.#engineRow(e)))}</ul>` : null}
    </section>`;
  }

  #sound(s: SoundOption) {
    return {
      name: s.name,
      type: s.type,
      icon: s.icon,
      picked: this.edit?.kind === "plug" && this.edit.plugId === s.plugId,
      choose: () => this.#choose({ kind: "plug", plugId: s.plugId, name: s.name, ...(s.icon ? { icon: s.icon } : {}) }),
    };
  }

  render() {
    const cell = this.cell;
    const tape = this.track === TRACK_TAPE;
    const master = this.track === TRACK_MASTER;
    const keepsSlot1 = (tape || master) && cell?.slot === 1;
    const update = cell?.update;
    const { clear, engines, community, sounds } = this.options;
    const te = sounds.filter((s) => s.origin === "te");
    const other = sounds.filter((s) => s.origin === "other");
    const sections = [
      keepsSlot1 || engines.length === 0
        ? null
        : this.#section(
            "zoon engines",
            "zoon",
            engines.map((e) => this.#engineRow(e)),
          ),
      te.length
        ? this.#section(
            "teenage engineering plugs",
            "teenage engineering",
            te.map((s) => this.#sound(s)),
          )
        : null,
      keepsSlot1 || community.length === 0 ? null : this.#communitySection(community),
      other.length
        ? this.#section(
            "other plugs",
            "other plugs on your op-z",
            other.map((s) => this.#sound(s)),
          )
        : null,
    ].filter((x) => x !== null);
    return html`<oz-sheet .heading=${this.heading} .open=${this.open} @close=${() => this.dispatchEvent(new CustomEvent("close"))}>
      <div class="stack">
        ${
          this.options.lastOfSample
            ? html`<p class="note warn">
              Your sample: replacing it deletes it, and zoon can't back it up. Copy it in content mode first.
            </p>`
            : null
        }
        ${
          tape
            ? html`<p class="note">
              An effect on the tape track replaces TE's tape in the projects that select it (tape + this key).
            </p>`
            : null
        }
        ${
          master
            ? html`<p class="note">
              An effect on the master track replaces TE's chorus in the projects that select it (master + this key).
              P2 stays the OP-Z's master drive.
            </p>`
            : null
        }
        ${
          keepsSlot1
            ? html`<p class="note">
              Slot 1 keeps teenage engineering's ${master ? "chorus" : "tape"} so every project can go back to it.
            </p>`
            : null
        }
        ${
          update && cell
            ? html`<p class="note">
              zoon has version ${update.to} of ${cell.name}; your OP-Z has ${update.from}. Updating it changes every
              slot that holds it.
            </p>`
            : null
        }
        <div class="keep">
          <button class="pill" aria-pressed=${!this.edit && !this.updating} @click=${() => this.#choose(null)}>
            ${this.#art(cell?.icon)}
            <span
              ><b>${cell && cell.origin !== "empty" ? cell.name : "empty"}</b
              ><small>as it is now${update ? ` · v${update.from}` : ""}</small></span
            >
          </button>
          ${
            clear
              ? html`<button class="pill" aria-pressed=${this.edit?.kind === "empty"} @click=${() => this.#choose({ kind: "empty" })}>
                ${this.#art(undefined)}
                <span><b>clear</b><small>an empty slot</small></span>
              </button>`
              : null
          }
        </div>
        ${sections.length ? html`<div>${sections}</div>` : null}
      </div>
    </oz-sheet>`;
  }
}

customElements.define("oz-slot-picker", OzSlotPicker);
