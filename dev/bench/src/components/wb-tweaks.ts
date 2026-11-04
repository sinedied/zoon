import type { TweakDef } from "@op-zoo/opz";
import { css, html, LitElement } from "lit";
import { StoreController } from "../../../../app/src/state/store.ts";
import { base } from "../../../../app/src/styles/shared.ts";
import { bench } from "../bench.ts";
import { bakeDiff, changedTweaks, formatTweak, type Snapshot } from "../model/tweaks.ts";
import { store } from "../state.ts";

/**
 * Hidden tweak parameters of the engine (plug.json "tweaks"): live sliders, snapshots in this browser, export, and
 * baking the values into plug.json as the device's defaults (shown as a diff first, written only by its button).
 */
export class WbTweaks extends LitElement {
  #state = new StoreController(this, store);
  #name = "";

  static styles = [
    base,
    css`
      :host {
        display: grid;
        gap: var(--s3);
      }
      .list {
        display: grid;
        gap: var(--s2);
      }
      .tweak {
        display: grid;
        grid-template-columns: minmax(110px, 160px) 1fr 96px;
        align-items: center;
        gap: var(--s2);
      }
      .tweak .name {
        font-family: var(--font-data);
        font-size: 0.8125rem;
      }
      .tweak .changed {
        box-shadow: inset 3px 0 0 var(--yellow-fill);
        padding-left: 6px;
      }
      .tweak small {
        grid-column: 1 / -1;
        color: var(--ink-3);
        margin-top: -6px;
      }
      input[type="range"] {
        width: 100%;
        accent-color: var(--ink);
      }
      .value {
        text-align: right;
      }
      .row {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s2);
        align-items: center;
      }
      input[type="text"] {
        font: inherit;
        min-height: 36px;
        padding: 0 var(--s2);
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink);
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: var(--s1);
      }
      li {
        display: flex;
        gap: var(--s2);
        align-items: center;
        border-top: 1px solid var(--rule);
        padding-top: var(--s1);
      }
      li .grow {
        flex: 1;
      }
      pre {
        margin: 0;
        padding: var(--s2);
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        background: var(--surface-2);
        font-family: var(--font-data);
        font-size: 0.8125rem;
        overflow: auto;
        max-height: 200px;
      }
    `,
  ];

  #slider(d: TweakDef) {
    const value = this.#state.value.tweaks[d.name] ?? d.default;
    const changed = value !== d.default;
    return html`<label class="tweak">
      <span class="name ${changed ? "changed" : ""}" title=${changed ? `plug.json default: ${d.default}` : ""}
        >${d.name}</span
      >
      <input
        type="range"
        min=${d.min}
        max=${d.max}
        step=${d.step ?? 1}
        .value=${String(value)}
        aria-label=${d.name}
        @input=${(e: Event) => bench.setTweak(d.name, Number((e.target as HTMLInputElement).value))}
        @dblclick=${() => bench.setTweak(d.name, d.default)}
      />
      <span class="value data">${formatTweak(d, value)}</span>
      ${d.description ? html`<small>${d.description}</small>` : ""}
    </label>`;
  }

  #snapshot(s: Snapshot) {
    const when = new Date(s.at).toLocaleString();
    return html`<li>
      <span class="grow"><strong>${s.name}</strong> <span class="label">${when}</span></span>
      <button class="btn small" @click=${() => bench.applySnapshot(s)}>apply</button>
      ${
        s.params
          ? html`<button class="btn small" @click=${() => bench.applySnapshot(s, true)}>apply with knobs</button>`
          : ""
      }
      <button class="btn small quiet danger" aria-label=${`delete ${s.name}`} @click=${() => bench.deleteSnapshot(s)}>
        delete
      </button>
    </li>`;
  }

  async #copy(text: string, what: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      store.set({ notice: `${what} copied` });
    } catch {
      store.set({ notice: `could not copy ${what}` });
    }
  }

  #download(): void {
    const s = this.#state.value;
    const blob = new Blob([bench.exportSnapshots()], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${(s.engineId ?? "engine").replace(/\W+/g, "-")}-snapshots.json`;
    a.click();
    URL.revokeObjectURL(a.href);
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
    const changes = changedTweaks(defs, s.tweaks);
    return html`
      <div class="list">${defs.map((d) => this.#slider(d))}</div>
      <div class="row">
        <button class="btn small" @click=${() => bench.resetTweaks()} ?disabled=${!changes.length}>
          reset to plug.json
        </button>
        <input
          type="text"
          placeholder="snapshot name"
          aria-label="snapshot name"
          @input=${(e: Event) => (this.#name = (e.target as HTMLInputElement).value)}
        />
        <button class="btn small" @click=${() => bench.takeSnapshot(this.#name)}>keep snapshot</button>
        <button class="btn small quiet" @click=${() => this.#download()} ?disabled=${!s.snapshots.length}>
          export snapshots
        </button>
      </div>
      ${s.snapshots.length ? html`<ul aria-label="snapshots">${s.snapshots.map((x) => this.#snapshot(x))}</ul>` : ""}
      ${
        changes.length
          ? html`<div>
            <p class="label">bake into plug.json (the device's constants)</p>
            <pre>${bakeDiff(defs, s.tweaks)}</pre>
            <div class="row">
              <button class="btn small" @click=${() => this.#copy(bakeDiff(defs, s.tweaks), "the diff")}>copy diff</button>
              <button
                class="btn small primary"
                ?disabled=${engine.template}
                title=${engine.template ? "SDK templates are not written to" : ""}
                @click=${() => bench.bake()}
              >
                write plug.json
              </button>
              <span class="note">then opz sim, golden, cycles: the device sound changes</span>
            </div>
          </div>`
          : ""
      }
    `;
  }
}

customElements.define("wb-tweaks", WbTweaks);

declare global {
  interface HTMLElementTagNameMap {
    "wb-tweaks": WbTweaks;
  }
}
