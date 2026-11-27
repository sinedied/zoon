import { TRACK_MASTER, TRACK_TAPE } from "@zoon/core";
import { css, html, LitElement } from "lit";
import type { SlotTarget } from "../flows/sounds.ts";
import { iconMask } from "../services/engine-docs.ts";
import type { SlotOptions, SoundOption } from "../state/slots.ts";
import { base } from "../styles/shared.ts";
import type { KeyCell } from "./oz-slot-keys.ts";
import "./oz-sheet.ts";

const NO_OPTIONS: SlotOptions = { clear: false, engines: [], sounds: [] };

/**
 * Choose what goes in one slot: as it is now, empty, a curated engine made for it, or a sound already on the OP-Z
 * that fits it (teenage engineering's engines and sample packs). The engine already in the slot, when zoon has a
 * newer version, offers that update. Emits `choose`.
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
  };
  declare open: boolean;
  declare heading: string;
  declare track: number;
  declare cell: KeyCell | null;
  declare edit: SlotTarget | undefined;
  /** The pending changes bring the engine in this slot up to date. */
  declare updating: boolean;
  declare options: SlotOptions;

  static styles = [
    base,
    css`
      .stack {
        display: grid;
        gap: var(--s4);
      }
      section {
        display: grid;
        gap: var(--s2);
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: var(--s2);
      }
      .option {
        display: grid;
        grid-template-columns: 28px minmax(0, 1fr);
        align-items: center;
        gap: 2px var(--s3);
        width: 100%;
        min-height: 56px;
        padding: var(--s3);
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        background: var(--bg);
        text-align: left;
        cursor: pointer;
      }
      .option:hover {
        border-color: var(--ink-3);
      }
      .option[aria-pressed="true"] {
        border-color: var(--ink);
        box-shadow: inset 0 0 0 1px var(--ink);
      }
      .option b {
        grid-column: 2;
        font-stretch: 87.5%;
      }
      .sub {
        grid-column: 2;
        font-size: var(--text-sm);
        color: var(--ink-2);
      }
      .art {
        grid-row: 1 / span 2;
        grid-column: 1;
        width: 28px;
        height: 28px;
        -webkit-mask: var(--icon) center / contain no-repeat;
        mask: var(--icon) center / contain no-repeat;
        background: currentColor;
      }
      .xp {
        display: inline-flex;
        padding: 2px var(--s2);
        margin-right: var(--s2);
        border: 1px solid var(--yellow-fill);
        border-radius: var(--radius-round);
        background: var(--yellow-fill);
        color: var(--on-yellow);
        font-stretch: 75%;
        font-weight: 700;
        font-size: var(--text-xs);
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
  }

  #choose(target: SlotTarget | null) {
    this.dispatchEvent(new CustomEvent("choose", { detail: { target } }));
  }

  #art(icon: string | undefined) {
    return icon
      ? html`<span class="art" aria-hidden="true" style="--icon: ${iconMask(icon)}"></span>`
      : html`<span aria-hidden="true"></span>`;
  }

  #sound(s: SoundOption) {
    const picked = this.edit?.kind === "plug" && this.edit.plugId === s.plugId;
    return html`<li>
      <button
        class="option"
        aria-pressed=${picked}
        @click=${() => this.#choose({ kind: "plug", plugId: s.plugId, name: s.name, ...(s.icon ? { icon: s.icon } : {}) })}
      >
        ${this.#art(s.icon)}
        <b>${s.name}</b>
        <span class="sub">${s.type}</span>
      </button>
    </li>`;
  }

  render() {
    const cell = this.cell;
    const tape = this.track === TRACK_TAPE;
    const master = this.track === TRACK_MASTER;
    const keepsSlot1 = (tape || master) && cell?.slot === 1;
    const update = cell?.update;
    const { clear, engines, sounds } = this.options;
    const te = sounds.filter((s) => s.origin === "te");
    const other = sounds.filter((s) => s.origin === "other");
    return html`<oz-sheet .heading=${this.heading} .open=${this.open} @close=${() => this.dispatchEvent(new CustomEvent("close"))}>
      <div class="stack">
        ${
          tape
            ? html`<p class="note">
              <span class="xp">experimental</span>An effect on the tape track replaces TE's tape in the projects that
              select it (tape + this key).
            </p>`
            : null
        }
        ${
          master
            ? html`<p class="note">
              <span class="xp">experimental</span>An effect on the master track replaces TE's chorus in the projects that
              select it (master + this key). P2 stays the OP-Z's master drive.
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
        <ul>
          <li>
            <button class="option" aria-pressed=${!this.edit && !this.updating} @click=${() => this.#choose(null)}>
              ${this.#art(cell?.icon)}
              <b>${cell && cell.origin !== "empty" ? cell.name : "empty"}</b>
              <span class="sub">as it is now${update ? ` · v${update.from}` : ""}</span>
            </button>
          </li>
          ${
            clear
              ? html`<li>
                <button class="option" aria-pressed=${this.edit?.kind === "empty"} @click=${() => this.#choose({ kind: "empty" })}>
                  <span aria-hidden="true"></span>
                  <b>clear</b>
                  <span class="sub">an empty slot</span>
                </button>
              </li>`
              : null
          }
        </ul>
        ${
          keepsSlot1
            ? null
            : html`<section aria-label="zoon engines">
                <span class="label">zoon</span>
                ${
                  engines.length
                    ? html`<ul>
                      ${engines.map((e) => {
                        const here = cell?.plugId === e.manifest.plug.id;
                        const picked =
                          this.edit?.kind === "engine" && this.edit.entry.manifest.name === e.manifest.name;
                        const status = here
                          ? update
                            ? `update v${update.from} → v${update.to}`
                            : "in this slot now"
                          : "";
                        return html`<li>
                          <button
                            class="option"
                            aria-pressed=${picked || (here && !this.edit && this.updating)}
                            @click=${() => this.#choose({ kind: "engine", entry: e })}
                          >
                            ${this.#art(e.icon)}
                            <b>${e.manifest.plug.name}</b>
                            <span class="sub">${e.manifest.doc?.type ?? e.manifest.kind}${e.label ? ` · ${e.label}` : ""}${status ? ` · ${status}` : ""}</span>
                          </button>
                        </li>`;
                      })}
                    </ul>`
                    : html`<p class="note">No curated engine for this track yet.</p>`
                }
              </section>`
        }
        ${
          te.length
            ? html`<section aria-label="teenage engineering sounds">
              <span class="label">teenage engineering</span>
              <ul>
                ${te.map((s) => this.#sound(s))}
              </ul>
            </section>`
            : null
        }
        ${
          other.length
            ? html`<section aria-label="other sounds">
              <span class="label">other sounds on your op-z</span>
              <ul>
                ${other.map((s) => this.#sound(s))}
              </ul>
            </section>`
            : null
        }
      </div>
    </oz-sheet>`;
  }
}

customElements.define("oz-slot-picker", OzSlotPicker);
