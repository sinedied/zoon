import { css, html, LitElement } from "lit";
import { restoreBackup } from "../flows/restore.ts";
import type { BackupRecord } from "../services/backup-db.ts";
import { formatBytes, formatDate } from "../services/files.ts";
import { app, KEEP_BACKUPS, message } from "../state/app.ts";
import { writeBlock } from "../state/slots.ts";
import { StoreController } from "../state/store.ts";
import { base } from "../styles/shared.ts";
import "./oz-sheet.ts";

type Mode = "actions" | "restore" | "rename" | "delete";

/**
 * The last backups kept in this browser, newest first. A row opens to restore it (the slots and the projects
 * picked, then the dock runs it), download its .zip, rename or delete it. Adding a .zip counts toward the ten kept.
 */
export class OzBackupsSheet extends LitElement {
  static properties = {
    open: { type: Boolean },
    openId: { state: true },
    mode: { state: true },
    slots: { state: true },
    projects: { state: true },
    label: { state: true },
  };
  declare open: boolean;
  /** The row opened. */
  declare openId: string | null;
  declare mode: Mode;
  declare slots: boolean;
  declare projects: number[];
  declare label: string;

  #state = new StoreController(this, app.store);

  static styles = [
    base,
    css`
      .stack {
        display: grid;
        gap: var(--s5);
      }
      /* the list runs right under the header and to the sheet's edges, like the slot picker's rows */
      ul {
        list-style: none;
        margin: calc(-1 * var(--s5)) calc(-1 * var(--s5)) 0;
        padding: 0;
      }
      li {
        --lit: color-mix(in srgb, var(--ink) 5%, var(--surface));
        position: relative;
        border-bottom: 1px solid var(--rule);
      }
      /* the open backup and its actions read as one block, over the hairlines around it */
      li.open {
        z-index: 1;
        background: var(--lit);
        border-bottom-color: var(--lit);
        box-shadow: 0 -1px 0 var(--lit);
      }
      .head {
        position: relative;
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto 16px;
        align-items: center;
        gap: 2px var(--s3);
        width: 100%;
        min-height: 64px;
        padding: var(--s3) var(--s5);
        border: 0;
        background: none;
        text-align: left;
        cursor: pointer;
        transition: background var(--t-fast) var(--ease-out);
        -webkit-tap-highlight-color: transparent;
      }
      .head:focus-visible {
        outline-offset: -2px;
      }
      @media (hover: hover) {
        li:not(.open) .head:hover {
          z-index: 1;
          background: var(--lit);
          box-shadow:
            0 -1px 0 var(--lit),
            0 1px 0 var(--lit);
        }
        /* a hovered row next to the open backup keeps the hairline between them, or the two would merge */
        li.open + li .head:hover {
          box-shadow: 0 1px 0 var(--lit);
        }
        li.open:has(+ li .head:hover) {
          border-bottom-color: var(--rule);
        }
        li:has(+ li.open) .head:hover {
          box-shadow: 0 -1px 0 var(--lit);
        }
        li:has(.head:hover) + li.open {
          box-shadow: none;
        }
      }
      .when {
        font-stretch: 87.5%;
        font-weight: 700;
        font-size: var(--text-md);
      }
      .what {
        grid-column: 1;
        font-size: var(--text-sm);
        color: var(--ink-2);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .meta {
        grid-row: 1 / span 2;
        grid-column: 2;
        display: grid;
        gap: 2px;
        justify-items: end;
      }
      .chev {
        grid-row: 1 / span 2;
        grid-column: 3;
        color: var(--ink-3);
        transition: rotate var(--t-fast) var(--ease-out);
      }
      [aria-expanded="true"] .chev {
        rotate: 90deg;
      }
      .tag {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-stretch: 75%;
        font-weight: 600;
        font-size: var(--text-xs);
        color: var(--ink-2);
      }
      .panel {
        display: grid;
        gap: var(--s4);
        padding: var(--s1) var(--s5) var(--s4);
        animation: open var(--t-med) var(--ease-out);
      }
      @keyframes open {
        from {
          opacity: 0;
          translate: 0 -4px;
        }
      }
      .row {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s2);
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
        width: 100%;
        height: 100%;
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
      input[type="text"] {
        flex: 1;
        min-width: 0;
        min-height: var(--tap);
        padding: 0 var(--s3);
        border: 1px solid var(--rule-strong);
        border-radius: var(--radius-key);
        background: var(--bg);
        color: var(--ink);
        font: inherit;
      }
      .empty {
        display: grid;
        gap: var(--s2);
      }
      .empty h3 {
        font-size: var(--text-lg);
      }
    `,
  ];

  constructor() {
    super();
    this.open = false;
    this.openId = null;
    this.mode = "actions";
    this.slots = true;
    this.projects = [];
    this.label = "";
  }

  willUpdate(changed: Map<string, unknown>): void {
    if (changed.has("open") && this.open) {
      this.openId = null;
      this.mode = "actions";
    }
  }

  get #demo(): boolean {
    return this.#state.value.connection.via === "demo";
  }

  #close = () => {
    this.open = false;
    this.dispatchEvent(new CustomEvent("close"));
  };

  #toggle(record: BackupRecord) {
    this.openId = this.openId === record.id ? null : record.id;
    this.mode = "actions";
  }

  #startRestore(record: BackupRecord) {
    this.slots = true;
    this.projects = record.manifest.summary.projects.map((p) => p.n);
    this.mode = "restore";
  }

  #toggleProject(n: number) {
    this.projects = this.projects.includes(n)
      ? this.projects.filter((p) => p !== n)
      : [...this.projects, n].sort((a, b) => a - b);
  }

  #restore(record: BackupRecord) {
    if (app.state.connection.status !== "on") {
      app.openConnect();
      return;
    }
    this.#close();
    void restoreBackup(app, record, { slots: this.slots, projects: this.projects });
  }

  async #rename(record: BackupRecord) {
    try {
      await app.rename(record.id, this.label);
      this.mode = "actions";
    } catch (e) {
      app.toast(`Not renamed: ${message(e)}`, "error");
    }
  }

  async #delete(record: BackupRecord) {
    await app.remove(record.id);
    this.openId = null;
  }

  #panel(r: BackupRecord) {
    const s = this.#state.value;
    const busy = s.job?.status === "running";
    const blocked = writeBlock(s);
    switch (this.mode) {
      case "restore": {
        const projects = r.manifest.summary.projects;
        return html`<div class="panel">
          <fieldset>
            <legend class="label">put back on the OP-Z</legend>
            <label class="check"
              ><input type="checkbox" .checked=${this.slots} @change=${(e: Event) => (this.slots = (e.target as HTMLInputElement).checked)} />
              the slots, and the zoon engines in them</label
            >
          </fieldset>
          ${
            projects.length
              ? html`<fieldset>
                <legend class="label">and these projects</legend>
                <div class="projects">
                  ${projects.map(
                    (p) => html`<label
                      ><input
                        type="checkbox"
                        .checked=${this.projects.includes(p.n)}
                        @change=${() => this.#toggleProject(p.n)}
                        aria-label="project ${p.n}"
                      />${p.n}<small>${p.usedPatterns.length ? `${p.usedPatterns.length} pat` : "empty"}</small></label
                    >`,
                  )}
                </div>
                <p class="note">Each project picked is replaced by the backup's copy.</p>
              </fieldset>`
              : html`<p class="note">This backup holds the slots only, no projects.</p>`
          }
          ${r.kind === "full" ? html`<p class="note">The samples' audio in it stays in the .zip: zoon puts back what goes over USB or Bluetooth.</p>` : null}
          ${blocked ? html`<p class="note warn" role="alert">${blocked}</p>` : null}
          <div class="row">
            <button
              class="btn primary"
              ?disabled=${busy || blocked !== null || (!this.slots && this.projects.length === 0)}
              @click=${() => this.#restore(r)}
            >
              ${s.connection.status === "on" ? "restore" : "connect first"}
            </button>
            <button class="btn quiet" @click=${() => (this.mode = "actions")}>cancel</button>
          </div>
        </div>`;
      }
      case "rename":
        return html`<form
          class="panel"
          @submit=${(e: Event) => {
            e.preventDefault();
            void this.#rename(r);
          }}
        >
          <div class="row">
            <label class="visually-hidden" for="name">name</label>
            <input
              id="name"
              type="text"
              maxlength="60"
              placeholder="before the gig"
              .value=${this.label}
              @input=${(e: Event) => (this.label = (e.target as HTMLInputElement).value)}
            />
            <button class="btn primary" type="submit">save</button>
            <button class="btn quiet" type="button" @click=${() => (this.mode = "actions")}>cancel</button>
          </div>
        </form>`;
      case "delete":
        return html`<div class="panel">
          <p class="note">Delete this backup from the browser? A downloaded copy stays where it is.</p>
          <div class="row">
            <button class="btn danger primary" @click=${() => this.#delete(r)}>delete</button>
            <button class="btn quiet" @click=${() => (this.mode = "actions")}>keep it</button>
          </div>
        </div>`;
      default:
        return html`<div class="panel">
          <div class="row">
            <button class="btn" ?disabled=${busy} @click=${() => this.#startRestore(r)}>restore…</button>
            <button class="btn" @click=${() => app.downloadBackup(r)}>download .zip</button>
            <button
              class="btn quiet"
              @click=${() => {
                this.label = r.label;
                this.mode = "rename";
              }}
            >
              rename
            </button>
            <button class="btn quiet danger" @click=${() => (this.mode = "delete")}>delete</button>
          </div>
        </div>`;
    }
  }

  #list() {
    const s = this.#state.value;
    if (!s.backupsLoaded) return html`<p class="note">Reading stored backups…</p>`;
    if (s.backups.length === 0) {
      return html`<div class="empty">
        <h3>${this.#demo ? "No demo backup yet" : "Nothing kept yet"}</h3>
        <p class="note">
          A backup holds which plug sits in every slot, the zoon engines among them, and your 10 projects when you ask
          for them. It stays in this browser and downloads as one .zip.
        </p>
      </div>`;
    }
    return html`<ul>
      ${s.backups.map((r) => {
        const expanded = this.openId === r.id;
        const projects = r.manifest.summary.projects.length > 0;
        return html`<li class=${expanded ? "open" : ""}>
          <button class="head" aria-expanded=${expanded} @click=${() => this.#toggle(r)}>
            <span class="when">${formatDate(r.createdAt)}</span>
            <span class="what">${r.label || (projects ? usedLine(r.manifest.summary.projects) : "slots")}</span>
            <span class="meta">
              <span class="tag"
                ><span class="dot ${r.kind === "full" ? "blue" : ""}"></span>${r.kind === "full" ? "full" : projects ? "with projects" : "slots only"}</span
              >
              <span class="tag">${formatBytes(r.size)}</span>
            </span>
            <svg class="chev" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.5" />
            </svg>
          </button>
          ${expanded ? this.#panel(r) : null}
        </li>`;
      })}
    </ul>`;
  }

  render() {
    return html`<oz-sheet heading=${this.#demo ? "demo backups" : "backups"} .open=${this.open} @close=${this.#close}>
      <div class="stack">
        ${this.#list()}
        ${
          this.#demo
            ? html`<p class="note warn">Demo OP-Z backups are gone after a refresh.</p>`
            : html`<p class="note">
              zoon keeps your last ${KEEP_BACKUPS} backups in this browser: a new one replaces the oldest. Download the
              ones you want to keep longer.
            </p>`
        }
      </div>
      <button slot="actions" class="btn" @click=${() => app.importBackup()}>add a .zip</button>
      <button slot="actions" class="btn primary" @click=${this.#close}>done</button>
    </oz-sheet>`;
  }
}

function usedLine(projects: { usedPatterns: number[] }[]): string {
  const used = projects.filter((p) => p.usedPatterns.length > 0).length;
  return `slots and 10 projects, ${used} with patterns`;
}

customElements.define("oz-backups-sheet", OzBackupsSheet);
