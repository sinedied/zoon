import { StoreController } from "@op-zoo/app/state/store.ts";
import { base } from "@op-zoo/app/styles/shared.ts";
import type { ColumnDef, TableDef } from "@op-zoo/core";
import { css, html, LitElement } from "lit";
import { bench } from "../bench.ts";
import { changedCells, changedInRow } from "../model/tables.ts";
import { formatTweak } from "../model/tweaks.ts";
import { store } from "../state.ts";
import "./wb-knob.ts";

/**
 * The engine's tables (plug.json "tables", read with opz_table()): for each table the row it shows (a "key" table
 * follows the drum key played; a menu and arrows pick any row), that row's columns as knobs (in detents when a column
 * has labels), then one action line: reset the row or the table, how many cells differ from plug.json, and "save as
 * defaults", which writes the tables and the tweaks into plug.json (the device build's constants).
 */
export class WbTables extends LitElement {
  #state = new StoreController(this, store);

  static styles = [
    base,
    css`
      :host {
        display: grid;
        gap: var(--s5);
        align-content: start;
      }
      .table {
        display: grid;
        gap: var(--s3);
      }
      .bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s2);
        min-width: 0;
      }
      .bar h3 {
        margin: 0;
      }
      .bar .grow {
        flex: 1;
      }
      .hint {
        color: var(--ink-3);
        font-size: var(--text-xs);
      }
      select {
        font: inherit;
        font-weight: 600;
        font-size: var(--text-sm);
        text-transform: lowercase;
        height: 28px;
        max-width: 16em;
        padding: 0 var(--s2);
        border: 1px solid var(--rule-strong);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink);
      }
      select:focus-visible {
        outline: 2px solid var(--focus);
        outline-offset: 1px;
      }
      .mini {
        font: inherit;
        font-size: var(--text-xs);
        height: 28px;
        min-height: 28px;
        padding: 0 var(--s2);
        border-radius: var(--radius-key);
      }
      .arrow {
        width: 28px;
        padding: 0;
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(84px, 1fr));
        row-gap: var(--s3);
        justify-items: center;
      }
      wb-knob {
        width: min(100%, 92px);
      }
      .changes {
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
        min-width: 4.2em;
        text-align: right;
      }
      .changes.none {
        opacity: 0.5;
      }
      .defaults:not(:disabled) {
        border-color: var(--yellow-fill);
      }
    `,
  ];

  #knob(t: TableDef, row: number, col: number, c: ColumnDef) {
    const s = this.#state.value;
    const def = t.values[row]?.[col] ?? c.min;
    const value = s.tables[t.name]?.[row]?.[col] ?? def;
    const changed = value !== def;
    const title = `${c.description ? `${c.description}\n` : ""}plug.json: ${formatTweak(c, def)}`;
    const step = c.step && c.step > 0 ? c.step : 1;
    const labels = c.labels && c.labels.length === Math.round((c.max - c.min) / step) + 1 ? c.labels : null;
    const set = (v: number) => bench.setCell(t.name, row, col, labels ? c.min + v * step : v);
    return labels
      ? html`<wb-knob
          title=${title}
          .options=${labels}
          .value=${Math.round((value - c.min) / step)}
          .reset=${Math.round((def - c.min) / step)}
          .label=${c.name.replace(/_/g, " ")}
          .changed=${changed}
          @change=${(e: CustomEvent<number>) => set(e.detail)}
        ></wb-knob>`
      : html`<wb-knob
          title=${title}
          .min=${c.min}
          .max=${c.max}
          .step=${step}
          .value=${value}
          .reset=${def}
          .label=${c.name.replace(/_/g, " ")}
          .display=${formatTweak(c, value)}
          .changed=${changed}
          @change=${(e: CustomEvent<number>) => set(e.detail)}
        ></wb-knob>`;
  }

  #table(t: TableDef) {
    const s = this.#state.value;
    const row = Math.min(s.tableRows[t.name] ?? 0, t.rows.length - 1);
    const inRow = changedInRow(t, s.tables, row);
    const label = (i: number) => `${i + 1} · ${t.rows[i]}`;
    const follows =
      t.follow !== "key"
        ? ""
        : bench.isTapeMode
          ? "follows the tape key"
          : bench.isFxMode
            ? "follows the key selector"
            : "follows the key played";
    return html`<div class="table" role="group" aria-label=${`table ${t.name}`}>
      <div class="bar">
        <h3 class="label">${t.name}</h3>
        <button
          class="btn mini arrow"
          aria-label="previous row"
          ?disabled=${row <= 0}
          @click=${() => bench.setTableRow(t.name, row - 1)}
        >
          ‹
        </button>
        <select
          aria-label=${`${t.name} row`}
          .value=${String(row)}
          @change=${(e: Event) => bench.setTableRow(t.name, Number((e.target as HTMLSelectElement).value))}
        >
          ${t.rows.map((_, i) => html`<option value=${i} ?selected=${i === row}>${label(i)}</option>`)}
        </select>
        <button
          class="btn mini arrow"
          aria-label="next row"
          ?disabled=${row >= t.rows.length - 1}
          @click=${() => bench.setTableRow(t.name, row + 1)}
        >
          ›
        </button>
        <span class="hint">${follows}${t.description ? ` ${follows ? "· " : ""}${t.description}` : ""}</span>
        <span class="grow"></span>
        <button class="btn mini" ?disabled=${!inRow} @click=${() => bench.resetTable(t.name, row)}>reset row</button>
        <button class="btn mini" ?disabled=${!changedCells([t], s.tables)} @click=${() => bench.resetTable(t.name)}>
          reset table
        </button>
      </div>
      <div class="grid">${t.columns.map((c, j) => this.#knob(t, row, j, c))}</div>
    </div>`;
  }

  render() {
    const s = this.#state.value;
    const defs = bench.engine?.manifest.tables ?? [];
    if (!defs.length) return html``;
    const n = changedCells(defs, s.tables);
    return html`
      ${defs.map((t) => this.#table(t))}
      <div class="bar" role="group" aria-label="table actions">
        <span class="grow"></span>
        <span class="changes label ${n ? "" : "none"}">${n} change${n === 1 ? "" : "s"}</span>
        <button
          class="btn mini defaults"
          ?disabled=${!n}
          title="write the tables (and the tweaks) into plug.json: the constants the device build uses (then run opz sim, golden and cycles)"
          @click=${() => bench.bake()}
        >
          save as defaults
        </button>
      </div>
    `;
  }
}

customElements.define("wb-tables", WbTables);

declare global {
  interface HTMLElementTagNameMap {
    "wb-tables": WbTables;
  }
}
