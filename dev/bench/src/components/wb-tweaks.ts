import { StoreController } from "@op-zoo/app/state/store.ts";
import { base } from "@op-zoo/app/styles/shared.ts";
import type { TweakDef } from "@op-zoo/core";
import { css, html, LitElement } from "lit";
import { bench } from "../bench.ts";
import { changedTweaks, defaultSnapshotName, formatTweak, type Snapshot, snapshotName } from "../model/tweaks.ts";
import { store } from "../state.ts";
import { anchorPopover } from "./popover.ts";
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
        /* room for "9 changes": "1 change" mustn't move the buttons on a phone */
        min-width: 4.2em;
        text-align: right;
      }
      .changes.none {
        opacity: 0.5;
      }
      .defaults {
        flex: none;
        white-space: nowrap;
      }
      /* "will change": the presets' write cue */
      .defaults:not(:disabled) {
        border-color: var(--yellow-fill);
      }
      /* the snapshots menu: the engines menu's sheet (surface, hairline, 10 px radius, shadow) */
      #snapshots {
        position: fixed;
        inset: auto;
        margin: 0;
        height: auto;
        width: min(240px, calc(100vw - 32px));
        padding: 0;
        overflow: hidden;
        border: 1px solid var(--rule);
        border-radius: 10px;
        background: var(--surface);
        color: var(--ink);
        box-shadow: 0 12px 32px -12px rgb(0 0 0 / 0.35);
      }
      .menu .group {
        display: block;
        padding: 10px var(--s3) var(--s1);
      }
      .menu ul {
        list-style: none;
        margin: 0;
        padding: var(--s1);
        max-height: 252px;
        overflow: auto;
      }
      .menu li {
        display: flex;
        align-items: center;
        height: 36px;
        padding-right: var(--s2);
        border-radius: var(--radius-key);
      }
      .menu li:hover {
        background: var(--surface-2);
      }
      .menu .item {
        display: flex;
        align-items: center;
        gap: var(--s2);
        flex: 1;
        min-width: 0;
        height: 100%;
        padding: 0 0 0 var(--s3);
        border: 0;
        border-radius: var(--radius-key);
        background: none;
        color: inherit;
        font: inherit;
        font-weight: 500;
        font-size: var(--text-sm);
        text-transform: lowercase;
        text-align: left;
        cursor: pointer;
      }
      .menu .item:focus-visible {
        outline: 2px solid var(--focus);
        outline-offset: -2px;
      }
      .menu .item .name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .menu .mark {
        width: 8px;
        height: 8px;
        flex: none;
        border-radius: 50%;
      }
      /* the current snapshot: the blue dot and a heavier name, nothing else */
      .menu li.current .item {
        font-weight: 600;
      }
      .menu li.current .mark {
        background: var(--blue-fill);
      }
      .menu .x {
        display: grid;
        place-items: center;
        flex: none;
        width: 24px;
        height: 24px;
        padding: 0;
        border: 0;
        border-radius: var(--radius-key);
        background: none;
        color: var(--ink-3);
        cursor: pointer;
      }
      .menu .x svg {
        width: 9px;
        height: 9px;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.6;
        stroke-linecap: round;
      }
      .menu .x:hover {
        color: var(--red);
      }
      /* × only on the row under the pointer, or the one the keyboard is on; always on a touch screen */
      @media (hover: hover) {
        .menu .x {
          visibility: hidden;
        }
        .menu li:hover .x,
        .menu li:has(:focus-visible) .x {
          visibility: visible;
        }
      }
      .menu .empty {
        margin: 0;
        padding: var(--s1) var(--s3) var(--s3);
        color: var(--ink-3);
        font-size: var(--text-sm);
      }
      .menu .foot {
        display: flex;
        align-items: center;
        gap: var(--s2);
        height: 40px;
        padding: 0 var(--s3);
        border-top: 1px solid var(--rule);
      }
      .menu .add {
        display: flex;
        align-items: center;
        gap: var(--s2);
        flex: 1;
        height: 100%;
        padding: 0;
        border: 0;
        background: none;
        color: var(--ink-2);
        font: inherit;
        font-stretch: 87.5%;
        font-weight: 600;
        font-size: 0.8125rem;
        text-transform: lowercase;
        cursor: pointer;
      }
      .menu .add:hover {
        color: var(--ink);
      }
      .menu form {
        display: contents;
      }
      .menu input {
        flex: 1;
        min-width: 0;
        box-sizing: border-box;
        height: 28px;
        padding: 0 var(--s2);
        border: 1px solid var(--rule-strong);
        border-radius: var(--radius-key);
        background: var(--bg);
        color: var(--ink);
        font: inherit;
        font-weight: 500;
        font-size: 0.8125rem;
        text-transform: lowercase;
      }
      .menu input:focus-visible {
        outline: none;
        border-color: var(--ink-2);
      }
      .menu .keep {
        flex: none;
        box-sizing: border-box;
        height: 28px;
        padding: 0 10px;
        border: 1px solid var(--yellow-fill);
        border-radius: var(--radius-key);
        background: transparent;
        color: var(--ink);
        font: inherit;
        font-stretch: 87.5%;
        font-weight: 600;
        font-size: 0.8125rem;
        text-transform: lowercase;
        cursor: pointer;
      }
      .menu .keep:hover {
        background: var(--surface-2);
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
  /** The engine `#current` belongs to: another engine's snapshot of the same name is not it. */
  #engineId: string | null = null;

  willUpdate(): void {
    const id = this.#state.value.engineId;
    if (id === this.#engineId) return;
    this.#engineId = id;
    this.#current = "";
  }

  /** The snapshots menu opens under its button. */
  #place = (e: Event) => {
    const t = e as ToggleEvent;
    if (t.newState !== "open") {
      this.naming = false;
      return;
    }
    anchorPopover(e.target as HTMLElement, this.renderRoot.querySelector<HTMLElement>(".snap"), "left");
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
    const name = snapshotName(input?.value ?? "") || defaultSnapshotName(this.#state.value.snapshots);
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
          <span class="group label" aria-hidden="true">snapshots</span>
          ${
            s.snapshots.length
              ? html`<ul aria-label="snapshots">
                  ${s.snapshots.map(
                    (x) => html`<li class=${x.name === current ? "current" : ""}>
                      <button
                        class="item"
                        aria-current=${x.name === current ? "true" : "false"}
                        title=${new Date(x.at).toLocaleString()}
                        @click=${() => this.#load(x)}
                      >
                        <span class="mark" aria-hidden="true"></span><span class="name">${x.name}</span>
                      </button>
                      <button class="x" aria-label=${`delete ${x.name}`} title="delete" @click=${() => this.#delete(x)}>
                        <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 2 L8 8 M8 2 L2 8" /></svg>
                      </button>
                    </li>`,
                  )}
                </ul>`
              : html`<p class="empty">no snapshots yet</p>`
          }
          <div class="foot">
            ${
              this.naming
                ? html`<form @submit=${(e: Event) => this.#keep(e)}>
                    <input
                      id="snapshot-name"
                      aria-label="snapshot name"
                      maxlength="40"
                      autocomplete="off"
                      .value=${defaultSnapshotName(s.snapshots)}
                      @input=${(e: Event) => {
                        const input = e.target as HTMLInputElement;
                        const at = input.selectionStart;
                        input.value = input.value.toLowerCase();
                        input.setSelectionRange(at, at);
                      }}
                      @keydown=${(e: KeyboardEvent) => {
                        if (e.key === "Escape") {
                          e.stopPropagation();
                          this.naming = false;
                        }
                      }}
                    />
                    <button class="keep" type="submit">keep</button>
                  </form>`
                : html`<button class="add" aria-label="new snapshot" @click=${() => (this.naming = true)}>
                    <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M5 1.5 V8.5 M1.5 5 H8.5" /></svg>
                    keep these tweaks
                  </button>`
            }
          </div>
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
          class="btn mini defaults"
          ?disabled=${!n}
          title="write these values into plug.json as the tweaks' defaults: the constants the device build uses (then run opz sim, golden and cycles)"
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
