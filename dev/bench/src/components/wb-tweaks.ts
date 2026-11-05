import type { TweakDef } from "@op-zoo/opz";
import { css, html, LitElement } from "lit";
import { StoreController } from "../../../../app/src/state/store.ts";
import { base } from "../../../../app/src/styles/shared.ts";
import { bench } from "../bench.ts";
import { bakeDiff, changedTweaks, formatTweak, type Snapshot } from "../model/tweaks.ts";
import { store } from "../state.ts";
import "./wb-knob.ts";

/**
 * Hidden tweak parameters of the engine (plug.json "tweaks") as knobs in four columns (in detents when a tweak has
 * labels or few steps), then reset, snapshots kept in this browser (keep, load, delete, export) and baking the values
 * into plug.json as the device's defaults (shown as a diff first, written only by its button).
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
      .row {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s2);
        align-items: center;
      }
      input[type="text"] {
        font: inherit;
        font-size: var(--text-sm);
        min-height: 36px;
        width: 11em;
        min-width: 0;
        flex: 1 1 8em;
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
      }
      li {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s1) var(--s2);
        align-items: center;
        border-top: 1px solid var(--rule);
        padding: var(--s1) 0;
      }
      li .grow {
        flex: 1;
        min-width: 8em;
      }
      details summary {
        cursor: pointer;
      }
      pre {
        margin: var(--s2) 0 0;
        padding: var(--s2);
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        background: var(--surface);
        font-family: var(--font-data);
        font-size: 0.8125rem;
        overflow: auto;
        max-height: 200px;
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

  #snapshot(s: Snapshot) {
    const when = new Date(s.at).toLocaleString();
    return html`<li>
      <span class="grow"><strong>${s.name}</strong> <span class="label">${when}</span></span>
      <button class="btn small" @click=${() => bench.applySnapshot(s)}>load</button>
      ${s.params ? html`<button class="btn small" @click=${() => bench.applySnapshot(s, true)}>load with knobs</button>` : ""}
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

  #keep(): void {
    bench.takeSnapshot(this.#name);
    const input = this.renderRoot.querySelector<HTMLInputElement>("input[type=text]");
    if (input) input.value = "";
    this.#name = "";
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
      <div class="grid">${defs.map((d) => this.#knob(d))}</div>
      <div class="row">
        <button class="btn small" @click=${() => bench.resetTweaks()} ?disabled=${!changes.length}>reset</button>
        <input
          type="text"
          placeholder="snapshot name"
          aria-label="snapshot name"
          @input=${(e: Event) => (this.#name = (e.target as HTMLInputElement).value)}
          @keydown=${(e: KeyboardEvent) => e.key === "Enter" && this.#keep()}
        />
        <button class="btn small" @click=${() => this.#keep()}>keep snapshot</button>
        <button class="btn small quiet" @click=${() => this.#download()} ?disabled=${!s.snapshots.length}>export</button>
      </div>
      ${s.snapshots.length ? html`<ul aria-label="snapshots">${s.snapshots.map((x) => this.#snapshot(x))}</ul>` : ""}
      ${
        changes.length
          ? html`<div class="row">
              <span class="dot yellow"></span>
              <span class="note">${changes.length} changed from plug.json</span>
              <button class="btn small" @click=${() => this.#copy(bakeDiff(defs, s.tweaks), "the diff")}>copy diff</button>
              <button
                class="btn small primary"
                ?disabled=${engine.template}
                title=${engine.template ? "SDK templates are not written to" : "then opz sim, golden, cycles: the device sound changes"}
                @click=${() => bench.bake()}
              >
                write plug.json
              </button>
            </div>
            <details>
              <summary class="label">the diff</summary>
              <pre>${bakeDiff(defs, s.tweaks)}</pre>
            </details>`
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
