import type { TweakDef } from "@op-zoo/opz";
import { css, html, LitElement } from "lit";
import { StoreController } from "../../../../app/src/state/store.ts";
import { base } from "../../../../app/src/styles/shared.ts";
import { bench } from "../bench.ts";
import { changedTweaks, defaultSnapshotName, formatTweak, type Snapshot } from "../model/tweaks.ts";
import { store } from "../state.ts";
import "./wb-knob.ts";

/**
 * Hidden tweak parameters of the engine (plug.json "tweaks") as knobs in four columns (in detents when a tweak has
 * labels or few steps), then one action line that keeps its place whatever happens: the snapshots menu (kept in this
 * browser: click one to load it, × to delete it, + to keep the current tweaks under a name), reset, how many tweaks
 * differ from plug.json and "save as defaults", which writes the values into plug.json as the tweaks' defaults (the
 * device build's constants).
 */
export class WbTweaks extends LitElement {
  static properties = { naming: { state: true } };
  /** The snapshots menu's name field is open. */
  declare naming: boolean;

  #state = new StoreController(this, store);

  constructor() {
    super();
    this.naming = false;
  }

  static styles = [
    base,
    css`
      :host {
        display: grid;
        gap: var(--s3);
        align-content: start;
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        row-gap: var(--s3);
        justify-items: center;
      }
      wb-knob {
        width: min(100%, 92px);
      }
      /* one action line that never changes size with the state: the page doesn't jump */
      .row {
        display: flex;
        flex-wrap: nowrap;
        gap: var(--s2);
        align-items: center;
        height: 30px;
        min-width: 0;
      }
      .row .grow {
        flex: 1;
      }
      .mini {
        font: inherit;
        font-size: var(--text-xs);
        height: 28px;
        min-height: 28px;
        padding: 0 var(--s2);
        border-radius: var(--radius-key);
      }
      .snap {
        display: inline-flex;
        align-items: center;
        gap: var(--s2);
        max-width: 13em;
        min-width: 0;
        flex: 0 1 auto;
        justify-content: space-between;
        font-weight: 600;
      }
      .snap .name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .snap svg,
      .menu .add svg {
        width: 10px;
        height: 10px;
        flex: none;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.6;
        stroke-linecap: round;
        stroke-linejoin: round;
      }
      .changes {
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }
      .changes.none,
      .defaults:disabled {
        opacity: 0.5;
      }
      .defaults {
        font: inherit;
        font-size: var(--text-xs);
        font-weight: 600;
        padding: 0 var(--s1);
        height: 28px;
        border: 0;
        background: none;
        color: var(--ink-2);
        text-decoration: underline;
        text-decoration-color: var(--rule);
        text-underline-offset: 3px;
        cursor: pointer;
        white-space: nowrap;
      }
      .defaults:hover:not(:disabled) {
        color: var(--ink);
        text-decoration-color: currentColor;
      }
      .defaults:disabled {
        cursor: default;
        text-decoration: none;
      }
      #snapshots {
        position: fixed;
        inset: auto;
        margin: 0;
        width: min(260px, calc(100vw - 32px));
        padding: var(--s1);
        border: 1px solid var(--rule);
        border-radius: 10px;
        background: var(--surface);
        color: var(--ink);
        box-shadow: 0 12px 32px -12px rgb(0 0 0 / 0.35);
        font-size: var(--text-sm);
      }
      .menu ul {
        list-style: none;
        margin: 0;
        padding: 0;
        max-height: 240px;
        overflow: auto;
      }
      .menu li {
        display: flex;
        align-items: center;
        border-radius: var(--radius-key);
      }
      .menu li:hover,
      .menu li.current {
        background: var(--surface-2);
      }
      .menu .item,
      .menu .x,
      .menu .add {
        font: inherit;
        color: inherit;
        border: 0;
        background: none;
        cursor: pointer;
        min-height: 32px;
        border-radius: var(--radius-key);
      }
      .menu .item {
        flex: 1;
        min-width: 0;
        text-align: left;
        padding: 0 var(--s2);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .menu .x {
        width: 32px;
        color: var(--ink-3);
        font-size: 1rem;
      }
      .menu .x:hover {
        color: var(--red);
      }
      .menu .empty {
        padding: var(--s2);
        color: var(--ink-3);
        font-size: var(--text-xs);
      }
      .menu .add {
        display: flex;
        align-items: center;
        gap: var(--s2);
        width: 100%;
        padding: 0 var(--s2);
        border-top: 1px solid var(--rule);
        border-radius: 0 0 var(--radius-key) var(--radius-key);
        color: var(--ink-2);
      }
      .menu .add:hover {
        color: var(--ink);
      }
      .menu form {
        display: flex;
        gap: var(--s1);
        padding: var(--s1);
        border-top: 1px solid var(--rule);
      }
      .menu input {
        flex: 1;
        min-width: 0;
        font: inherit;
        font-size: var(--text-xs);
        height: 28px;
        padding: 0 var(--s2);
        border: 1px solid var(--rule-strong);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink);
      }
    `,
  ];

  #knob(d: TweakDef) {
    const value = this.#state.value.tweaks[d.name] ?? d.default;
    const changed = value !== d.default;
    const title = `${d.description ? `${d.description}\n` : ""}plug.json default: ${formatTweak(d, d.default)}`;
    const step = d.step && d.step > 0 ? d.step : 1;
    const labels = d.labels && d.labels.length === Math.round((d.max - d.min) / step) + 1 ? d.labels : null;
    const set = (v: number) => bench.setTweak(d.name, labels ? d.min + v * step : v);
    return labels
      ? html`<wb-knob
          title=${title}
          .options=${labels}
          .value=${Math.round((value - d.min) / step)}
          .reset=${Math.round((d.default - d.min) / step)}
          .label=${d.name.replace(/_/g, " ")}
          .changed=${changed}
          @change=${(e: CustomEvent<number>) => set(e.detail)}
        ></wb-knob>`
      : html`<wb-knob
          title=${title}
          .min=${d.min}
          .max=${d.max}
          .step=${step}
          .value=${value}
          .reset=${d.default}
          .label=${d.name.replace(/_/g, " ")}
          .display=${formatTweak(d, value)}
          .changed=${changed}
          @change=${(e: CustomEvent<number>) => set(e.detail)}
        ></wb-knob>`;
  }

  /** The snapshot last loaded or kept, shown on the menu's button. */
  #current = "";

  /** The snapshots menu opens under its button. */
  #place = (e: Event) => {
    const t = e as ToggleEvent;
    if (t.newState !== "open") {
      this.naming = false;
      return;
    }
    const button = this.renderRoot.querySelector<HTMLElement>(".snap");
    const pop = e.target as HTMLElement;
    if (!button) return;
    const r = button.getBoundingClientRect();
    pop.style.top = `${r.bottom + 4}px`;
    pop.style.left = `${Math.max(16, Math.min(r.left, innerWidth - Math.min(260, innerWidth - 32) - 16))}px`;
  };

  #close(): void {
    this.renderRoot.querySelector<HTMLElement>("#snapshots")?.hidePopover();
  }

  #load(snap: Snapshot): void {
    bench.applySnapshot(snap);
    this.#current = snap.name;
    this.#close();
  }

  #delete(snap: Snapshot): void {
    bench.deleteSnapshot(snap);
    if (this.#current === snap.name) this.#current = "";
    this.requestUpdate();
  }

  #keep(e: Event): void {
    e.preventDefault();
    const input = this.renderRoot.querySelector<HTMLInputElement>("#snapshot-name");
    const name = (input?.value ?? "").trim() || defaultSnapshotName(this.#state.value.snapshots);
    bench.takeSnapshot(name);
    this.#current = name;
    this.naming = false;
    this.#close();
  }

  updated(): void {
    if (this.naming) this.renderRoot.querySelector<HTMLInputElement>("#snapshot-name")?.focus();
  }

  render() {
    const s = this.#state.value;
    const engine = bench.engine;
    const defs = engine?.manifest.tweaks ?? [];
    if (!engine) return html``;
    if (!defs.length) {
      return html`<p class="note">
        No tweaks: list hidden parameters in plug.json <code>"tweaks"</code> and read them with
        <code>opz_tweak(OPZ_TWEAK_NAME)</code> (dev/sdk/README.md § Tweaks).
      </p>`;
    }
    const n = changedTweaks(defs, s.tweaks).length;
    const current = s.snapshots.some((x) => x.name === this.#current) ? this.#current : "";
    return html`
      <div class="grid">${defs.map((d) => this.#knob(d))}</div>
      <div class="row" role="group" aria-label="tweak actions">
        <button
          class="btn mini snap"
          popovertarget="snapshots"
          aria-haspopup="true"
          aria-label=${`snapshots${current ? `: ${current}` : ""}`}
          title="the tweaks kept in this browser: load, delete, or keep the current ones"
        >
          <span class="name">${current || "snapshots"}</span>
          <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 3.5 L5 7 L8.5 3.5" /></svg>
        </button>
        <div id="snapshots" class="menu" popover @beforetoggle=${this.#place}>
          ${
            s.snapshots.length
              ? html`<ul aria-label="snapshots">
                  ${s.snapshots.map(
                    (x) => html`<li class=${x.name === current ? "current" : ""}>
                      <button class="item" title=${new Date(x.at).toLocaleString()} @click=${() => this.#load(x)}>${x.name}</button>
                      <button class="x" aria-label=${`delete ${x.name}`} title="delete" @click=${() => this.#delete(x)}>×</button>
                    </li>`,
                  )}
                </ul>`
              : html`<p class="empty">No snapshot yet.</p>`
          }
          ${
            this.naming
              ? html`<form @submit=${(e: Event) => this.#keep(e)}>
                  <input
                    id="snapshot-name"
                    aria-label="snapshot name"
                    maxlength="40"
                    .value=${defaultSnapshotName(s.snapshots)}
                    @keydown=${(e: KeyboardEvent) => {
                      if (e.key === "Escape") {
                        e.stopPropagation();
                        this.naming = false;
                      }
                    }}
                  />
                  <button class="btn mini primary" type="submit">keep</button>
                </form>`
              : html`<button class="add" aria-label="new snapshot" @click=${() => (this.naming = true)}>
                  <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M5 1.5 V8.5 M1.5 5 H8.5" /></svg>
                  keep these tweaks
                </button>`
          }
        </div>
        <button
          class="btn mini"
          @click=${() => {
            bench.resetTweaks();
            this.#current = "";
          }}
          ?disabled=${!n}
        >
          reset
        </button>
        <span class="grow"></span>
        <span class="changes label ${n ? "" : "none"}">${n} change${n === 1 ? "" : "s"}</span>
        <button
          class="defaults"
          ?disabled=${!n || engine.template}
          title=${
            engine.template
              ? "SDK templates are not written to"
              : "write these values into plug.json as the tweaks' defaults: the constants the device build uses (then run opz sim, golden and cycles)"
          }
          @click=${() => bench.bake()}
        >
          save as defaults
        </button>
      </div>
    `;
  }
}

customElements.define("wb-tweaks", WbTweaks);

declare global {
  interface HTMLElementTagNameMap {
    "wb-tweaks": WbTweaks;
  }
}
