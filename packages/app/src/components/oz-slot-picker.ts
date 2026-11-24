import type { CatalogEntry } from "@zoon/core";
import { css, html, LitElement } from "lit";
import type { SlotTarget } from "../flows/sounds.ts";
import { documented, iconMask } from "../services/engine-docs.ts";
import { base } from "../styles/shared.ts";
import { ORIGIN_LABEL } from "./oz-slot-grid.ts";
import type { KeyCell } from "./oz-slot-keys.ts";
import "./oz-sheet.ts";

/**
 * Choose what goes in one slot: as it is now, or a curated engine that fits the track. The engine already in the slot,
 * when zoon has a newer version, offers that update. Emits `choose`.
 */
export class OzSlotPicker extends LitElement {
  static properties = {
    open: { type: Boolean },
    heading: { type: String },
    tape: { type: Boolean },
    master: { type: Boolean },
    cell: { attribute: false },
    edit: { attribute: false },
    updating: { type: Boolean },
    options: { attribute: false },
  };
  declare open: boolean;
  declare heading: string;
  /** The tape track (experimental; slot 1 stays TE's tape). */
  declare tape: boolean;
  /** The master track (experimental; slot 1 stays TE's chorus). */
  declare master: boolean;
  declare cell: KeyCell | null;
  declare edit: SlotTarget | undefined;
  /** The pending changes bring the engine in this slot up to date. */
  declare updating: boolean;
  declare options: CatalogEntry[];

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
        display: grid;
        gap: var(--s2);
      }
      .option {
        display: grid;
        grid-template-columns: 1fr auto;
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
        font-stretch: 87.5%;
      }
      .sub {
        grid-column: 1;
        font-size: var(--text-sm);
        color: var(--ink-2);
      }
      .tag {
        grid-row: 1 / span 2;
        grid-column: 2;
        align-self: center;
      }
      .xp {
        display: inline-flex;
        padding: 2px var(--s2);
        margin-right: var(--s2);
        border: 1px solid var(--yellow);
        border-radius: var(--radius-round);
        color: var(--yellow);
        font-stretch: 75%;
        font-weight: 700;
        font-size: var(--text-xs);
      }
      li.with-guide {
        display: grid;
        grid-template-columns: minmax(0, 1fr) 64px;
        gap: var(--s2);
      }
      .guide {
        display: grid;
        place-items: center;
        align-content: center;
        gap: var(--s1);
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        color: var(--ink);
        text-decoration: none;
      }
      .guide:hover {
        border-color: var(--ink-3);
      }
      .guide .art {
        width: 24px;
        height: 24px;
        -webkit-mask: var(--icon) center / contain no-repeat;
        mask: var(--icon) center / contain no-repeat;
        background: currentColor;
      }
    `,
  ];

  constructor() {
    super();
    this.open = false;
    this.heading = "";
    this.tape = false;
    this.master = false;
    this.cell = null;
    this.edit = undefined;
    this.updating = false;
    this.options = [];
  }

  #choose(target: SlotTarget | null) {
    this.dispatchEvent(new CustomEvent("choose", { detail: { target } }));
  }

  render() {
    const cell = this.cell;
    const keepsTape = (this.tape || this.master) && cell?.slot === 1;
    const update = cell?.update;
    return html`<oz-sheet .heading=${this.heading} .open=${this.open} @close=${() => this.dispatchEvent(new CustomEvent("close"))}>
      <div class="stack">
        ${
          this.tape
            ? html`<p class="note">
              <span class="xp">experimental</span>An effect on the tape track replaces TE's tape in the projects that
              select it (tape + this key).
            </p>`
            : null
        }
        ${
          this.master
            ? html`<p class="note">
              <span class="xp">experimental</span>An effect on the master track replaces TE's chorus in the projects that
              select it (master + this key). P2 stays the OP-Z's master drive.
            </p>`
            : null
        }
        ${
          keepsTape
            ? html`<p class="note">
              Slot 1 keeps teenage engineering's ${this.master ? "chorus" : "tape"} so every project can go back to it.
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
              <b>${cell && cell.origin !== "empty" ? cell.name : "empty"}</b>
              <span class="sub">as it is now · ${cell ? ORIGIN_LABEL[cell.origin] : "empty"}${update ? ` · v${update.from}` : ""}</span>
            </button>
          </li>
          ${
            keepsTape
              ? null
              : this.options.map((e) => {
                  const guide = documented([e], import.meta.env.DEV).length > 0;
                  const here = cell?.plugId === e.manifest.plug.id;
                  const picked = this.edit?.kind === "engine" && this.edit.entry.manifest.name === e.manifest.name;
                  const status = here ? (update ? `update v${update.from} → v${update.to}` : "in this slot now") : "";
                  return html`<li class=${guide ? "with-guide" : ""}>
                    <button
                      class="option"
                      aria-pressed=${picked || (here && !this.edit && this.updating)}
                      @click=${() => this.#choose({ kind: "engine", entry: e })}
                    >
                      <b>${e.manifest.plug.name}</b>
                      <span class="sub">${e.manifest.summary}${e.label ? ` · ${e.label}` : ""}${status ? ` · ${status}` : ""}</span>
                      <span class="tag label">${e.manifest.kind}${e.sha256 === "demo" ? " · demo" : ""}</span>
                    </button>
                    ${
                      guide
                        ? html`<a class="guide" href="#/engines/${e.manifest.name}" aria-label="${e.manifest.plug.name} guide">
                          ${e.icon ? html`<span class="art" aria-hidden="true" style="--icon: ${iconMask(e.icon)}"></span>` : null}
                          <span class="label">guide</span>
                        </a>`
                        : null
                    }
                  </li>`;
                })
          }
        </ul>
        ${!keepsTape && this.options.length === 0 ? html`<p class="note">No curated engine for this track yet.</p>` : null}
      </div>
    </oz-sheet>`;
  }
}

customElements.define("oz-slot-picker", OzSlotPicker);
