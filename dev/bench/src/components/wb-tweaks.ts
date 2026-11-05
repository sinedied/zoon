import type { TweakDef } from "@op-zoo/opz";
import { css, html, LitElement } from "lit";
import { StoreController } from "../../../../app/src/state/store.ts";
import { base } from "../../../../app/src/styles/shared.ts";
import { bench } from "../bench.ts";
import { changedTweaks, formatTweak, type Snapshot } from "../model/tweaks.ts";
import { store } from "../state.ts";
import "./wb-knob.ts";

/**
 * Hidden tweak parameters of the engine (plug.json "tweaks") as knobs in four columns (in detents when a tweak has
 * labels or few steps), then two lines of actions that keep their place whatever happens: snapshots kept in this
 * browser (keep, load, delete, export), and reset or "save as defaults", which writes the values into plug.json as
 * the tweaks' defaults (the device build's constants).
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
      /* the action lines never change size with the state: the page doesn't jump */
      .row {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s1) var(--s2);
        align-items: center;
        min-height: 30px;
      }
      .row .grow {
        flex: 1;
      }
      .mini,
      input[type="text"],
      select {
        font: inherit;
        font-size: var(--text-xs);
        height: 28px;
        min-height: 28px;
        border-radius: var(--radius-key);
      }
      .mini {
        padding: 0 var(--s2);
      }
      input[type="text"],
      select {
        min-width: 0;
        padding: 0 var(--s2);
        border: 1px solid var(--rule);
        background: var(--surface);
        color: var(--ink);
      }
      input[type="text"] {
        flex: 1 1 7em;
        max-width: 12em;
      }
      select {
        flex: 0 1 10em;
      }
      .changed {
        display: inline-flex;
        align-items: center;
        gap: var(--s1);
        white-space: nowrap;
      }
      .changed.none {
        opacity: 0.55;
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

  #selected = "";

  #snapshot(): Snapshot | undefined {
    return this.#state.value.snapshots.find((x) => x.name === this.#selected);
  }

  #delete(): void {
    const snap = this.#snapshot();
    if (!snap) return;
    bench.deleteSnapshot(snap);
    this.#selected = "";
    this.requestUpdate();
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
    this.#selected = this.#state.value.snapshots[0]?.name ?? "";
    const input = this.renderRoot.querySelector<HTMLInputElement>("input[type=text]");
    if (input) input.value = "";
    this.#name = "";
    this.requestUpdate();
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
    const snap = this.#snapshot();
    return html`
      <div class="grid">${defs.map((d) => this.#knob(d))}</div>
      <div class="row" aria-label="snapshots" role="group">
        <input
          type="text"
          placeholder="snapshot name"
          aria-label="snapshot name"
          @input=${(e: Event) => (this.#name = (e.target as HTMLInputElement).value)}
          @keydown=${(e: KeyboardEvent) => e.key === "Enter" && this.#keep()}
        />
        <button class="btn mini" @click=${() => this.#keep()}>keep</button>
        <select
          aria-label="snapshots"
          ?disabled=${!s.snapshots.length}
          @change=${(e: Event) => {
            this.#selected = (e.target as HTMLSelectElement).value;
            this.requestUpdate();
          }}
        >
          <option value="" ?selected=${!snap}>${s.snapshots.length ? `snapshots (${s.snapshots.length})` : "no snapshots"}</option>
          ${s.snapshots.map((x) => html`<option ?selected=${x === snap}>${x.name}</option>`)}
        </select>
        <button class="btn mini" ?disabled=${!snap} @click=${() => snap && bench.applySnapshot(snap)}>load</button>
        <button class="btn mini quiet danger" ?disabled=${!snap} @click=${() => this.#delete()}>delete</button>
        <button class="btn mini quiet" @click=${() => this.#download()} ?disabled=${!s.snapshots.length}>export</button>
      </div>
      <div class="row">
        <button class="btn mini" @click=${() => bench.resetTweaks()} ?disabled=${!changes.length}>reset</button>
        <span class="grow"></span>
        <span class="changed label ${changes.length ? "" : "none"}">
          <span class="dot ${changes.length ? "yellow" : ""}"></span>${changes.length} changed from plug.json
        </span>
        <button
          class="btn mini primary"
          ?disabled=${!changes.length || engine.template}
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
