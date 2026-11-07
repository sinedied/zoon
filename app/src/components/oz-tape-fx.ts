import { type CatalogEntry, TRACKS } from "@op-zoo/core";
import { css, html, LitElement } from "lit";
import { executeTape, type PreparedTape, prepareTapeFx, prepareTapeRevert, tapeLines } from "../flows/sounds.ts";
import { fitsTrack } from "../services/catalog.ts";
import { formatDate } from "../services/files.ts";
import { app, message } from "../state/app.ts";
import { StoreController } from "../state/store.ts";
import { base } from "../styles/shared.ts";
import type { KeyCell } from "./oz-slot-keys.ts";
import "./oz-sheet.ts";
import "./oz-steps.ts";

type Stage = "choose" | "preparing" | "review" | "running" | "done" | "error";

/**
 * Tape → FX per project (experimental): an effect plays the tape role in one project only. Reads which projects use
 * what from the newest backup; every change runs safety backup → plan → review → write + read back.
 */
export class OzTapeFx extends LitElement {
  static properties = {
    tapeCells: { attribute: false },
    catalog: { attribute: false },
    project: { state: true },
    stage: { state: true },
    prepared: { state: true },
    error: { state: true },
  };
  declare tapeCells: KeyCell[];
  declare catalog: CatalogEntry[];
  declare project: number | null;
  declare stage: Stage;
  declare prepared: PreparedTape | null;
  declare error: string;

  #state = new StoreController(this, app.store);
  /** Changes made since the newest backup: project → effect plug id, or null when back to tape. */
  #changed = new Map<number, number | null>();

  static styles = [
    base,
    css`
      :host {
        display: grid;
        gap: var(--s3);
        padding-top: var(--s5);
        border-top: 1px solid var(--rule);
      }
      h2 {
        font-size: var(--text-lg);
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s3);
      }
      .xp {
        display: inline-flex;
        padding: 2px var(--s2);
        border: 1px solid var(--yellow);
        border-radius: var(--radius-round);
        color: var(--yellow);
        font-stretch: 75%;
        font-weight: 700;
        font-size: var(--text-xs);
      }
      .list {
        list-style: none;
        margin: 0;
        padding: 0;
        border-top: 1px solid var(--rule);
      }
      .list li {
        display: grid;
        grid-template-columns: 2.2em 1fr auto;
        align-items: center;
        gap: var(--s3);
        min-height: 52px;
        border-bottom: 1px solid var(--rule);
      }
      .list b {
        font-size: var(--text-lg);
        font-stretch: 87.5%;
      }
      .stack {
        display: grid;
        gap: var(--s4);
      }
      .options {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: var(--s2);
      }
      .option {
        display: grid;
        gap: 2px;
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
      .sub {
        font-size: var(--text-sm);
        color: var(--ink-2);
      }
      ul.plain {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: var(--s2);
      }
      ul.plain li {
        display: flex;
        gap: var(--s2);
        align-items: baseline;
        font-size: var(--text-sm);
      }
    `,
  ];

  constructor() {
    super();
    this.tapeCells = [];
    this.catalog = [];
    this.project = null;
    this.stage = "choose";
    this.prepared = null;
    this.error = "";
  }

  #nameOf(id: number): string {
    return (
      this.tapeCells.find((c) => c.plugId === id)?.name ??
      this.catalog.find((e) => e.manifest.plug.id === id)?.manifest.plug.name ??
      `plug ${id}`
    );
  }

  #open(project: number) {
    this.project = project;
    this.stage = "choose";
    this.error = "";
  }

  async #start(project: number, fx: CatalogEntry | number | "revert") {
    if (app.state.connection.status !== "on") {
      app.openConnect();
      return;
    }
    this.project = project;
    this.stage = "preparing";
    this.error = "";
    try {
      this.prepared = fx === "revert" ? await prepareTapeRevert(app, project) : await prepareTapeFx(app, project, fx);
      this.stage = "review";
    } catch (e) {
      this.error = message(e);
      this.stage = "error";
    }
  }

  async #run() {
    if (!this.prepared) return;
    this.stage = "running";
    const plan = this.prepared.plan;
    const ok = await executeTape(app, this.prepared);
    if (ok) {
      const tapeSlot1 = this.tapeCells.find((c) => c.slot === 1)?.plugId ?? null;
      this.#changed.set(plan.project, plan.plugId === tapeSlot1 ? null : plan.plugId);
    }
    this.stage = ok ? "done" : "error";
    if (!ok) this.error = app.state.job?.error ?? "Stopped.";
  }

  #close = () => {
    if (this.stage === "preparing" || this.stage === "running") return;
    this.project = null;
    this.prepared = null;
    this.stage = "choose";
  };

  #sheetBody() {
    const job = this.#state.value.job;
    const project = this.project;
    switch (this.stage) {
      case "choose": {
        const onTape = this.tapeCells.filter((c) => c.slot > 1 && c.plugId !== null && c.origin !== "empty");
        const fx = this.catalog.filter((e) => fitsTrack(e, TRACKS[10]));
        return html`<div class="stack">
          <p class="note">Which effect plays the tape role in project ${project}?</p>
          <ul class="options">
            ${onTape.map(
              (c) => html`<li>
                <button class="option" @click=${() => this.#start(project!, c.plugId!)}>
                  <b>${c.name}</b><span class="sub">already on tape slot ${c.slot}</span>
                </button>
              </li>`,
            )}
            ${fx.map(
              (e) => html`<li>
                <button class="option" @click=${() => this.#start(project!, e)}>
                  <b>${e.manifest.plug.name}</b><span class="sub">${e.manifest.summary}</span>
                </button>
              </li>`,
            )}
          </ul>
          ${onTape.length + fx.length === 0 ? html`<p class="note">No effect available for the tape track yet.</p>` : null}
        </div>`;
      }
      case "preparing":
      case "running":
        return html`<oz-steps .steps=${job?.steps ?? []} .phase=${job?.phase ?? ""}></oz-steps>`;
      case "review": {
        const plan = this.prepared!.plan;
        return html`<div class="stack">
            <ul class="plain">
              ${tapeLines(plan, (id) => this.#nameOf(id)).map((line) => html`<li><span class="dot yellow"></span>${line}</li>`)}
              ${plan.warnings.map((w) => html`<li><span class="dot yellow"></span><span class="note">${w}</span></li>`)}
              ${plan.problems.map((p) => html`<li><span class="dot red"></span><span class="note error">${p}</span></li>`)}
            </ul>
            <p class="note">A safety backup was saved first (auto).</p>
          </div>
          <button slot="actions" class="btn quiet" @click=${this.#close}>cancel</button>
          <button slot="actions" class="btn primary" ?disabled=${plan.problems.length > 0} @click=${() => this.#run()}>apply</button>`;
      }
      case "done":
        return html`<p><span class="dot green"></span> Written and read back. Open project ${project} on the OP-Z to hear it.</p>
          <button slot="actions" class="btn primary" @click=${this.#close}>done</button>`;
      default:
        return html`<p class="note error" role="alert">${this.error}</p>
          <button slot="actions" class="btn primary" @click=${this.#close}>close</button>`;
    }
  }

  render() {
    const s = this.#state.value;
    const latest = s.backups[0];
    const tapeSlot1 = this.tapeCells.find((c) => c.slot === 1)?.plugId ?? null;
    return html`
      <h2 id="tp">tape → fx, per project <span class="xp">experimental</span></h2>
      <p class="note">
        Put an effect in place of teenage engineering's tape for one project; the other projects keep their tape.
        Patterns you never opened pick it up when you first open them.
      </p>
      ${
        !latest
          ? html`<p class="note">Back up first: op-zoo reads which projects use what from your newest backup.</p>`
          : html`<ul class="list" aria-labelledby="tp">
              ${latest.manifest.summary.projects.map((p) => {
                const recent = this.#changed.has(p.n);
                const fx = recent
                  ? (this.#changed.get(p.n) ?? undefined)
                  : p.tapePlugIds.find((id) => id !== 0 && id !== tapeSlot1);
                const open = s.device?.active?.project === p.n;
                return html`<li>
                  <b>${p.n}</b>
                  <span class="label"
                    >${fx ? html`<span class="dot green"></span> ${this.#nameOf(fx)}` : "tape"}${recent ? " · changed just now" : ""}${open ? " · open now" : ""}</span
                  >
                  ${
                    fx
                      ? html`<button class="btn small" ?disabled=${open} @click=${() => this.#start(p.n, "revert")}>back to tape</button>`
                      : html`<button class="btn small" ?disabled=${open} @click=${() => this.#open(p.n)}>use an fx…</button>`
                  }
                </li>`;
              })}
            </ul>
            <p class="label">
              from your backup of ${formatDate(latest.createdAt)} · to change the open project, switch the OP-Z to another one
            </p>`
      }
      <oz-sheet
        heading="tape · project ${this.project ?? ""}"
        .open=${this.project !== null}
        .dismissible=${this.stage !== "preparing" && this.stage !== "running"}
        @close=${this.#close}
        >${this.#sheetBody()}</oz-sheet
      >
    `;
  }
}

customElements.define("oz-tape-fx", OzTapeFx);
