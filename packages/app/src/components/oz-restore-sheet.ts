import { css, html, LitElement } from "lit";
import { executeRestore, gridFromManifest, type PreparedRestore, prepareRestore, replan } from "../flows/restore.ts";
import type { BackupRecord } from "../services/backup-db.ts";
import { app, message } from "../state/app.ts";
import { StoreController } from "../state/store.ts";
import { base } from "../styles/shared.ts";
import "./oz-sheet.ts";
import "./oz-slot-grid.ts";
import "./oz-steps.ts";

type Stage = "choose" | "preparing" | "review" | "running" | "done" | "error";

/** Restore one backup onto the connected OP-Z: choose parts → baseline + plan → review the diff → run. */
export class OzRestoreSheet extends LitElement {
  static properties = {
    record: { attribute: false },
    open: { type: Boolean },
    stage: { state: true },
    slots: { state: true },
    projects: { state: true },
    prepared: { state: true },
    error: { state: true },
  };
  declare record: BackupRecord | null;
  declare open: boolean;
  declare stage: Stage;
  declare slots: boolean;
  declare projects: number[];
  declare prepared: PreparedRestore | null;
  declare error: string;

  #state = new StoreController(this, app.store);

  static styles = [
    base,
    css`
      .stack {
        display: grid;
        gap: var(--s5);
      }
      fieldset {
        border: 0;
        margin: 0;
        padding: 0;
        display: grid;
        gap: var(--s2);
      }
      legend {
        margin-bottom: var(--s2);
      }
      label.check {
        display: flex;
        align-items: center;
        gap: var(--s3);
        min-height: var(--tap);
        cursor: pointer;
      }
      input[type="checkbox"] {
        width: 20px;
        height: 20px;
        accent-color: var(--ink);
        margin: 0;
      }
      .projects {
        display: grid;
        grid-template-columns: repeat(5, minmax(0, 1fr));
        gap: var(--s2);
      }
      .projects label {
        display: grid;
        place-items: center;
        min-height: var(--tap);
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        cursor: pointer;
        font-weight: 700;
        position: relative;
      }
      .projects input {
        position: absolute;
        opacity: 0;
        inset: 0;
        margin: 0;
        cursor: pointer;
      }
      .projects label:has(input:checked) {
        background: var(--key);
        border-color: var(--key);
        color: var(--key-ink);
      }
      .projects label:has(input:focus-visible) {
        outline: 2px solid var(--focus);
        outline-offset: 2px;
      }
      .projects small {
        font-size: 10px;
        font-weight: 600;
        font-stretch: 75%;
        opacity: 0.8;
      }
      .summary {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        border-top: 1px solid var(--rule-strong);
        border-bottom: 1px solid var(--rule);
      }
      .summary div {
        padding: var(--s3) 0;
        display: grid;
        gap: 2px;
      }
      .summary b {
        font-size: var(--text-2xl);
        font-stretch: 87.5%;
        line-height: 1;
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
      ul.plain .dot {
        transform: translateY(-1px);
      }
      h3 {
        font-size: var(--text-md);
        margin-bottom: var(--s2);
      }
    `,
  ];

  constructor() {
    super();
    this.record = null;
    this.open = false;
    this.stage = "choose";
    this.slots = true;
    this.projects = [];
    this.prepared = null;
    this.error = "";
  }

  willUpdate(changed: Map<string, unknown>): void {
    if (changed.has("open") && this.open && this.record) {
      this.stage = "choose";
      this.slots = true;
      this.projects = this.record.manifest.summary.projects.map((p) => p.n);
      this.prepared = null;
      this.error = "";
    } else if ((changed.has("slots") || changed.has("projects")) && this.stage === "review") {
      this.#replan();
    }
  }

  #close = () => {
    if (this.stage === "preparing" || this.stage === "running") return;
    this.open = false;
    this.dispatchEvent(new CustomEvent("close"));
  };

  #toggleProject(n: number) {
    this.projects = this.projects.includes(n)
      ? this.projects.filter((p) => p !== n)
      : [...this.projects, n].sort((a, b) => a - b);
  }

  async #prepare() {
    if (!this.record) return;
    if (app.state.connection.status !== "on") {
      app.openConnect();
      return;
    }
    this.stage = "preparing";
    try {
      this.prepared = await prepareRestore(app, this.record, { slots: this.slots, projects: this.projects });
      this.stage = "review";
    } catch (e) {
      this.error = message(e);
      this.stage = "error";
    }
  }

  #replan() {
    if (!this.prepared) return;
    this.prepared = replan(this.prepared, { slots: this.slots, projects: this.projects });
  }

  async #run() {
    if (!this.prepared) return;
    this.stage = "running";
    const ok = await executeRestore(app, this.prepared);
    if (!ok) this.error = app.state.job?.error ?? "The restore stopped.";
    this.stage = ok ? "done" : "error";
  }

  #choose() {
    const r = this.record!;
    const connected = this.#state.value.connection.status === "on";
    return html`<div class="stack">
      <p class="note">
        ${
          this.#state.value.safetyBackup
            ? "First op-zoo backs up the OP-Z as it is now, then shows exactly what this restore would change."
            : "The safety backup is off (Device page): op-zoo reads only the slot map and plug list, then shows what this restore would change. Every project you pick ends up as the backup's copy."
        }
        Nothing is written until you say yes.
      </p>
      <fieldset>
        <legend class="label">put back</legend>
        <label class="check"
          ><input type="checkbox" .checked=${this.slots} @change=${(e: Event) => (this.slots = (e.target as HTMLInputElement).checked)} />
          the sound selection (every slot of every track)</label
        >
      </fieldset>
      <fieldset>
        <legend class="label">and these projects</legend>
        <div class="projects">
          ${r.manifest.summary.projects.map(
            (p) => html`<label
              ><input type="checkbox" .checked=${this.projects.includes(p.n)} @change=${() => this.#toggleProject(p.n)} aria-label="project ${p.n}" />${p.n}<small
                >${p.usedPatterns.length ? `${p.usedPatterns.length} pat` : "empty"}</small
              ></label
            >`,
          )}
        </div>
      </fieldset>
      ${r.kind === "full" ? html`<p class="note">This is a full backup: the audio of your samples is restored from the Device tab (disk mode, computer only). This step restores what goes over USB.</p>` : null}
    </div>
    <button slot="actions" class="btn quiet" @click=${this.#close}>cancel</button>
    <button slot="actions" class="btn primary" ?disabled=${!this.slots && this.projects.length === 0} @click=${() => this.#prepare()}>
      ${connected ? "check what changes" : "connect first"}
    </button>`;
  }

  #review() {
    const p = this.prepared!;
    const plan = p.plan;
    const changedProjects = plan.projects.filter((x) => x.changed);
    const nothing = plan.slotChanges.length === 0 && changedProjects.length === 0 && plan.engines.length === 0;
    return html`<div class="stack">
      <div class="summary">
        <div><b>${plan.slotChanges.length}</b><span class="label">slots change</span></div>
        <div><b>${changedProjects.length}</b><span class="label">projects change</span></div>
        <div><b>${plan.engines.length}</b><span class="label">engines to install</span></div>
      </div>
      ${
        nothing
          ? html`<p class="note">The OP-Z already matches this backup for what you picked. Nothing to write.</p>`
          : null
      }
      ${plan.slotChanges.length ? html`<section><h3>sound slots</h3><oz-slot-grid only-changed .tracks=${gridFromManifest(p.record.manifest, plan)}></oz-slot-grid></section>` : null}
      ${
        changedProjects.length
          ? html`<section>
            <h3>projects</h3>
            <ul class="plain">
              ${changedProjects.map(
                (x) => html`<li>
                  <span class="dot yellow"></span>project ${x.n} is replaced by the backup's copy${x.isActive ? html` · <strong>open on the OP-Z now, written last</strong>` : ""}
                </li>`,
              )}
            </ul>
          </section>`
          : null
      }
      ${
        plan.engines.length
          ? html`<section>
            <h3>engines</h3>
            <ul class="plain">
              ${plan.engines.map((e) => html`<li><span class="dot green"></span>${e.manifest.plug.name} (${e.manifest.name} v${e.manifest.engine_version})</li>`)}
            </ul>
          </section>`
          : null
      }
      ${
        plan.warnings.length || plan.blocked.length
          ? html`<ul class="plain">
            ${plan.blocked.map((w) => html`<li><span class="dot red"></span><span class="note error">${w}</span></li>`)}
            ${plan.warnings.map((w) => html`<li><span class="dot yellow"></span><span class="note">${w}</span></li>`)}
          </ul>`
          : null
      }
      ${
        p.safety
          ? html`<p class="note">Safety backup saved: ${p.safety.createdAt.slice(11, 16)}, listed as auto. It puts everything back if you change your mind.</p>`
          : html`<p class="note warn">No safety backup (turned off on the Device page). The projects were not compared first: each one you picked ends up as the backup's copy.</p>`
      }
    </div>
    <button slot="actions" class="btn quiet" @click=${this.#close}>cancel</button>
    <button slot="actions" class="btn" @click=${() => {
      this.stage = "choose";
    }}>change selection</button>
    <button slot="actions" class="btn primary" ?disabled=${nothing || plan.blocked.length > 0} @click=${() => this.#run()}>restore</button>`;
  }

  #progress() {
    const job = this.#state.value.job;
    return html`<div class="stack">
      <oz-steps .steps=${job?.steps ?? []} .phase=${job?.phase ?? ""}></oz-steps>
      <p class="note">Keep the OP-Z connected and switched on.</p>
    </div>`;
  }

  #result() {
    const ok = this.stage === "done";
    const job = this.#state.value.job;
    return html`<div class="stack">
      ${job && job.kind !== "backup" ? html`<oz-steps .steps=${job.steps} .phase=${job.phase}></oz-steps>` : null}
      ${
        ok
          ? html`<p><span class="dot green"></span> Restored and read back: the OP-Z matches the backup for what you picked.</p>`
          : html`<p class="note error" role="alert">${this.error}</p>
            ${
              this.prepared?.safety
                ? html`<p class="note">The safety backup is in your list (auto): restore it to go back to how the OP-Z was.</p>`
                : this.prepared
                  ? html`<p class="note">No safety backup was made: restore a backup of your own to go back.</p>`
                  : this.#state.value.safetyBackup
                    ? html`<p class="note">The safety backup may not exist: restore it to go back to how the OP-Z was.</p>`
                    : null
            }`
      }
    </div>
    <button slot="actions" class="btn primary" @click=${this.#close}>done</button>`;
  }

  render() {
    const body = (() => {
      switch (this.stage) {
        case "choose":
          return this.#choose();
        case "preparing":
          return this.#progress();
        case "review":
          return this.#review();
        case "running":
          return this.#progress();
        default:
          return this.#result();
      }
    })();
    const heading =
      this.stage === "preparing"
        ? this.#state.value.safetyBackup
          ? "safety backup first"
          : "reading the op-z"
        : this.stage === "review"
          ? "review the changes"
          : this.stage === "running"
            ? "restoring"
            : this.stage === "done"
              ? "restored"
              : this.stage === "error"
                ? "restore stopped"
                : "restore";
    return html`<oz-sheet .open=${this.open} heading=${heading} .dismissible=${this.stage !== "preparing" && this.stage !== "running"} @close=${this.#close}
      >${body}</oz-sheet
    >`;
  }
}

customElements.define("oz-restore-sheet", OzRestoreSheet);
