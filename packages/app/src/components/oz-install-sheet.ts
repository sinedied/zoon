import type { CatalogLookup } from "@op-zoo/core";
import { css, html, LitElement } from "lit";
import { TRACK_LABELS } from "../flows/restore.ts";
import { executeInstall, type PreparedInstall, prepareInstall, type SlotEdit } from "../flows/sounds.ts";
import { app, message } from "../state/app.ts";
import { StoreController } from "../state/store.ts";
import { base } from "../styles/shared.ts";
import "./oz-sheet.ts";
import "./oz-steps.ts";

type Stage = "preparing" | "review" | "running" | "done" | "error";

/**
 * Applying slot changes: baseline (safety backup unless off) → plan → review (every slot before → after) → install +
 * one slot-map write, verified by the package. Opened with `start(edits)`; emits `applied` on success and `close`.
 */
export class OzInstallSheet extends LitElement {
  static properties = {
    stage: { state: true },
    prepared: { state: true },
    error: { state: true },
    restart: { state: true },
    open: { state: true },
  };
  declare stage: Stage;
  declare prepared: PreparedInstall | null;
  declare error: string;
  declare restart: boolean;
  declare open: boolean;

  #state = new StoreController(this, app.store);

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
      li {
        display: flex;
        gap: var(--s2);
        align-items: baseline;
        font-size: var(--text-sm);
      }
      s {
        color: var(--ink-3);
      }
    `,
  ];

  constructor() {
    super();
    this.stage = "preparing";
    this.prepared = null;
    this.error = "";
    this.restart = false;
    this.open = false;
  }

  async start(edits: SlotEdit[], catalog?: CatalogLookup): Promise<void> {
    this.open = true;
    this.stage = "preparing";
    this.error = "";
    this.prepared = null;
    try {
      this.prepared = await prepareInstall(app, edits, catalog);
      this.stage = "review";
    } catch (e) {
      this.error = message(e);
      this.stage = "error";
    }
  }

  async #apply() {
    if (!this.prepared) return;
    this.stage = "running";
    const result = await executeInstall(app, this.prepared);
    this.restart = result.restart;
    if (result.ok) {
      this.stage = "done";
      this.dispatchEvent(new CustomEvent("applied"));
    } else {
      this.error = app.state.job?.error ?? "The install stopped.";
      this.stage = "error";
    }
  }

  #close = () => {
    if (this.stage === "preparing" || this.stage === "running") return;
    this.open = false;
    this.dispatchEvent(new CustomEvent("close"));
  };

  #body() {
    const job = this.#state.value.job;
    const plan = this.prepared?.plan;
    switch (this.stage) {
      case "preparing":
      case "running":
        return html`<div class="stack">
          <oz-steps .steps=${job?.steps ?? []} .phase=${job?.phase ?? ""}></oz-steps>
          <p class="note">Keep the OP-Z connected and switched on.</p>
        </div>`;
      case "review":
        if (!plan) return null;
        return html`<div class="stack">
            <ul>
              ${plan.changes.map(
                (c) => html`<li>
                  <span class="dot yellow"></span>
                  <span><b>${TRACK_LABELS[c.track]} ${c.slot}</b> · <s>${c.before.name}</s> → ${c.after.name}</span>
                </li>`,
              )}
            </ul>
            ${
              plan.engines.length
                ? html`<p class="note">
                  Sends ${plan.engines.length} engine${plan.engines.length > 1 ? "s" : ""}: ${plan.engines.map((e) => e.manifest.name).join(", ")}.
                </p>`
                : null
            }
            ${
              plan.problems.length || plan.warnings.length
                ? html`<ul>
                  ${plan.problems.map((p) => html`<li><span class="dot red"></span><span class="note error">${p}</span></li>`)}
                  ${plan.warnings.map((w) => html`<li><span class="dot yellow"></span><span class="note">${w}</span></li>`)}
                </ul>`
                : null
            }
            ${
              this.prepared?.safety
                ? html`<p class="note">A safety backup of the OP-Z as it was is in your list (auto).</p>`
                : html`<p class="note warn">No safety backup (turned off on the Device page).</p>`
            }
          </div>
          <button slot="actions" class="btn quiet" @click=${this.#close}>cancel</button>
          <button slot="actions" class="btn primary" ?disabled=${plan.problems.length > 0 || plan.changes.length === 0} @click=${() => this.#apply()}>
            apply
          </button>`;
      case "done":
        return html`<div class="stack">
            <p><span class="dot green"></span> Installed and read back.</p>
            <p class="note ${this.restart ? "warn" : ""}">
              ${
                this.restart
                  ? "An engine already on the OP-Z got a new version: switch the OP-Z off and on so it loads."
                  : "On the OP-Z: hold the track key and tap a black key to pick a sound."
              }
            </p>
          </div>
          <button slot="actions" class="btn primary" @click=${this.#close}>done</button>`;
      default:
        return html`<p class="note error" role="alert">${this.error}</p>
          <button slot="actions" class="btn primary" @click=${this.#close}>close</button>`;
    }
  }

  render() {
    const heading = {
      preparing: this.#state.value.safetyBackup ? "safety backup first" : "reading the op-z",
      review: "review the changes",
      running: "installing",
      done: "done",
      error: "stopped",
    }[this.stage];
    return html`<oz-sheet
      .heading=${heading}
      .open=${this.open}
      .dismissible=${this.stage !== "preparing" && this.stage !== "running"}
      @close=${this.#close}
      >${this.#body()}</oz-sheet
    >`;
  }
}

customElements.define("oz-install-sheet", OzInstallSheet);
