import { css, html, LitElement } from "lit";
import { base } from "../styles/shared.ts";

export type CellOrigin = "te" | "user-sample" | "op-zoo" | "other" | "empty";

export interface GridCell {
  slot: number;
  name: string;
  origin: CellOrigin;
  /** Will change (restore/install plans). */
  changed?: boolean;
  /** Name before the change. */
  before?: string;
}

export interface GridTrack {
  index: number;
  label: string;
  cells: GridCell[];
}

export const ORIGIN_LABEL: Record<CellOrigin, string> = {
  te: "teenage engineering",
  "user-sample": "your sample",
  "op-zoo": "op-zoo engine",
  other: "other",
  empty: "empty",
};

/**
 * Every track's ten sound slots at a glance, as rows of keys. Read-only overview: tap a track to list the names.
 * Colour follows the dial meanings: blue your samples, green op-zoo, yellow will change.
 */
export class OzSlotGrid extends LitElement {
  static properties = {
    tracks: { attribute: false },
    expanded: { state: true },
    onlyChanged: { type: Boolean, attribute: "only-changed" },
  };
  declare tracks: GridTrack[];
  declare expanded: number | null;
  declare onlyChanged: boolean;

  static styles = [
    base,
    css`
      :host {
        display: block;
      }
      .legend {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s2) var(--s4);
        margin-bottom: var(--s3);
      }
      .legend span {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      .sw {
        width: 12px;
        height: 12px;
        border-radius: 3px;
        display: inline-block;
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
        border-top: 1px solid var(--rule);
      }
      li {
        border-bottom: 1px solid var(--rule);
      }
      button.row {
        all: unset;
        box-sizing: border-box;
        display: grid;
        grid-template-columns: 56px 1fr;
        align-items: center;
        gap: var(--s3);
        width: 100%;
        min-height: var(--tap);
        padding: var(--s2) 0;
        cursor: pointer;
      }
      button.row:focus-visible {
        outline: 2px solid var(--focus);
        outline-offset: -2px;
      }
      .track {
        font-stretch: 75%;
        font-weight: 700;
        font-size: var(--text-sm);
        text-transform: lowercase;
      }
      .keys {
        display: grid;
        grid-template-columns: repeat(10, minmax(0, 1fr));
        gap: 3px;
      }
      .k {
        height: 22px;
        border-radius: 4px;
        background: var(--key-off);
        position: relative;
        overflow: hidden;
        font-size: 10px;
        font-stretch: 75%;
        font-weight: 600;
        line-height: 22px;
        padding: 0 4px;
        color: var(--ink-2);
        white-space: nowrap;
        text-overflow: ellipsis;
      }
      .k.te {
        background: var(--key-off);
      }
      .k.user-sample {
        background: var(--blue-fill);
        color: #fff;
      }
      .k.op-zoo {
        background: var(--green-fill);
        color: #06140c;
      }
      .k.other {
        background: var(--ink-3);
        color: var(--surface);
      }
      .k.empty {
        background: transparent;
        box-shadow: inset 0 0 0 1px var(--rule);
      }
      .k.changed {
        box-shadow: 0 0 0 2px var(--yellow-fill);
      }
      .k .t {
        display: none;
      }
      @media (min-width: 900px) {
        .k {
          height: 26px;
          line-height: 26px;
        }
        .k .t {
          display: inline;
        }
      }
      .names {
        list-style: none;
        margin: 0 0 var(--s3) 0;
        padding: 0 0 0 calc(56px + var(--s3));
        display: grid;
        gap: 2px;
        border: 0;
      }
      .names li {
        border: 0;
        display: grid;
        grid-template-columns: 22px 1fr auto;
        gap: var(--s2);
        align-items: baseline;
        font-size: var(--text-sm);
      }
      .n {
        font-weight: 700;
        color: var(--ink-3);
        font-size: var(--text-xs);
      }
      .was {
        color: var(--ink-3);
        text-decoration: line-through;
        margin-right: var(--s2);
      }
      .o {
        font-stretch: 75%;
        font-size: var(--text-xs);
        color: var(--ink-3);
      }
    `,
  ];

  constructor() {
    super();
    this.tracks = [];
    this.expanded = null;
    this.onlyChanged = false;
  }

  render() {
    const tracks = this.onlyChanged ? this.tracks.filter((t) => t.cells.some((c) => c.changed)) : this.tracks;
    return html`
      <div class="legend label" aria-hidden="true">
        <span><i class="sw" style="background:var(--key-off)"></i>teenage engineering</span>
        <span><i class="sw" style="background:var(--blue-fill)"></i>your samples</span>
        <span><i class="sw" style="background:var(--green-fill)"></i>op-zoo</span>
        ${this.tracks.some((t) => t.cells.some((c) => c.changed)) ? html`<span><i class="sw" style="box-shadow:0 0 0 2px var(--yellow-fill)"></i>will change</span>` : null}
      </div>
      <ul>
        ${tracks.map((t) => {
          const open = this.expanded === t.index;
          return html`<li>
            <button
              class="row"
              aria-expanded=${open}
              @click=${() => (this.expanded = open ? null : t.index)}
              aria-label="${t.label}: ${t.cells.filter((c) => c.origin !== "empty").length} of 10 slots filled${t.cells.some((c) => c.changed) ? ", some will change" : ""}"
            >
              <span class="track">${t.label}</span>
              <span class="keys" aria-hidden="true">
                ${Array.from({ length: 10 }, (_, i) => {
                  const c = t.cells.find((x) => x.slot === i + 1);
                  return html`<span class="k ${c?.origin ?? "empty"} ${c?.changed ? "changed" : ""}" title=${c ? `${i + 1} · ${c.name}` : `${i + 1} · empty`}
                    ><span class="t">${c && c.origin !== "empty" ? c.name : ""}</span></span
                  >`;
                })}
              </span>
            </button>
            ${
              open
                ? html`<ul class="names">
                  ${Array.from({ length: 10 }, (_, i) => {
                    const c = t.cells.find((x) => x.slot === i + 1);
                    return html`<li>
                      <span class="n">${i + 1}</span>
                      <span>${c?.changed && c.before ? html`<span class="was">${c.before}</span>` : null}${c && c.origin !== "empty" ? c.name : "—"}</span>
                      <span class="o">${c ? ORIGIN_LABEL[c.origin] : ""}</span>
                    </li>`;
                  })}
                </ul>`
                : null
            }
          </li>`;
        })}
      </ul>
    `;
  }
}

customElements.define("oz-slot-grid", OzSlotGrid);
