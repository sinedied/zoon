import { css, html, LitElement } from "lit";
import { gridFromManifest } from "../../flows/restore.ts";
import type { BackupRecord } from "../../services/backup-db.ts";
import { formatBytes, formatDate } from "../../services/files.ts";
import { app } from "../../state/app.ts";
import { StoreController } from "../../state/store.ts";
import { base } from "../../styles/shared.ts";
import "../oz-restore-sheet.ts";
import "../oz-sheet.ts";
import "../oz-slot-grid.ts";

/** One backup: what it holds (slots, projects, samples, engines, files) and what you can do with it. */
export class OzBackupDetail extends LitElement {
  static properties = {
    backupId: { type: String },
    restoring: { state: true },
    deleting: { state: true },
    renaming: { state: true },
  };
  declare backupId: string;
  declare restoring: boolean;
  declare deleting: boolean;
  declare renaming: boolean;

  #state = new StoreController(this, app.store);

  static styles = [
    base,
    css`
      :host {
        display: grid;
        gap: var(--s6);
        max-width: 880px;
      }
      .back {
        display: inline-flex;
        align-items: center;
        gap: var(--s2);
        min-height: var(--tap);
        color: var(--ink-2);
        text-decoration: none;
        font-weight: 600;
        font-size: var(--text-sm);
        width: fit-content;
      }
      header {
        display: grid;
        gap: var(--s3);
      }
      h1 {
        font-size: var(--text-3xl);
      }
      .label-line {
        font-size: var(--text-lg);
        color: var(--ink-2);
      }
      .meta {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s2) var(--s4);
      }
      .meta span {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s2);
      }
      section {
        display: grid;
        gap: var(--s3);
        min-width: 0;
      }
      h2 {
        font-size: var(--text-lg);
      }
      .projects {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        grid-template-columns: repeat(5, minmax(0, 1fr));
        gap: var(--s2);
      }
      .projects li {
        display: grid;
        gap: 2px;
        padding: var(--s3);
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        background: var(--surface);
      }
      .projects li.empty {
        background: transparent;
      }
      .projects b {
        font-size: var(--text-xl);
        font-stretch: 87.5%;
        line-height: 1;
      }
      .projects .label {
        line-height: 1.2;
      }
      .tape {
        color: var(--green);
      }
      @media (max-width: 520px) {
        .projects {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }
      ul.plain {
        list-style: none;
        margin: 0;
        padding: 0;
        border-top: 1px solid var(--rule);
      }
      ul.plain li {
        display: flex;
        justify-content: space-between;
        gap: var(--s3);
        padding: var(--s2) 0;
        border-bottom: 1px solid var(--rule);
        font-size: var(--text-sm);
      }
      details summary {
        cursor: pointer;
        min-height: var(--tap);
        display: flex;
        align-items: center;
        font-weight: 600;
      }
      .files li span:first-child {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .rename {
        display: flex;
        gap: var(--s2);
        flex-wrap: wrap;
      }
      input[type="text"] {
        font: inherit;
        font-size: var(--text-md);
        min-height: var(--tap);
        padding: 0 var(--s3);
        border: 1px solid var(--rule-strong);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink);
        flex: 1;
        min-width: 12ch;
      }
      .missing {
        display: grid;
        gap: var(--s3);
      }
    `,
  ];

  constructor() {
    super();
    this.backupId = "";
    this.restoring = false;
    this.deleting = false;
    this.renaming = false;
  }

  get #record(): BackupRecord | undefined {
    return this.#state.value.backups.find((b) => b.id === this.backupId);
  }

  async #rename(e: Event) {
    e.preventDefault();
    const input = (e.target as HTMLFormElement).querySelector("input") as HTMLInputElement;
    await app.rename(this.backupId, input.value);
    this.renaming = false;
  }

  async #delete() {
    await app.remove(this.backupId);
    this.deleting = false;
    location.hash = "#/backups";
  }

  render() {
    const s = this.#state.value;
    const r = this.#record;
    if (!r) {
      return html`<a class="back" href="#/backups">← backups</a>
        <div class="missing">
          <h1>not here</h1>
          <p class="note">${s.backupsLoaded ? "This backup isn't in this browser (deleted, or kept in another browser)." : "Reading stored backups…"}</p>
        </div>`;
    }
    const m = r.manifest;
    const slot1 = (track: number) =>
      m.summary.tracks.find((t) => t.index === track)?.cells.find((c) => c.slot === 1)?.plugId ?? null;
    const tapeSlot1 = slot1(10);
    const masterSlot1 = slot1(11);
    return html`
      <a class="back" href="#/backups">← backups</a>
      <header>
        <h1>${formatDate(r.createdAt)}</h1>
        ${
          this.renaming
            ? html`<form class="rename" @submit=${this.#rename}>
              <input type="text" .value=${r.label} maxlength="60" placeholder="a name, like 'before the gig'" aria-label="backup name" autofocus />
              <button class="btn primary" type="submit">save</button>
              <button class="btn quiet" type="button" @click=${() => (this.renaming = false)}>cancel</button>
            </form>`
            : r.label
              ? html`<p class="label-line">${r.label}</p>`
              : null
        }
        <div class="meta label">
          <span><span class="dot ${r.kind === "full" ? "blue" : ""}"></span>${r.kind} backup${r.auto ? " · automatic" : ""}</span>
          <span>${formatBytes(r.size)}</span>
          ${m.active ? html`<span>project ${m.active.project} was open</span>` : null}
          <span>${m.app}</span>
        </div>
      </header>

      <div class="actions">
        <button class="btn primary" @click=${() => (this.restoring = true)}>restore…</button>
        <button class="btn" @click=${() => app.exportBackup(r, "download")}>download .zip</button>
        ${s.caps.shareFiles ? html`<button class="btn" @click=${() => app.exportBackup(r, "share")}>share</button>` : null}
        <button class="btn quiet" @click=${() => (this.renaming = true)}>rename</button>
        <button class="btn quiet danger" @click=${() => (this.deleting = true)}>delete</button>
      </div>

      <section aria-labelledby="sl">
        <h2 id="sl">sound slots</h2>
        <oz-slot-grid .tracks=${gridFromManifest(m)}></oz-slot-grid>
      </section>

      <section aria-labelledby="pr">
        <h2 id="pr">projects</h2>
        <ul class="projects">
          ${m.summary.projects.map((p) => {
            const tapeFx = tapeSlot1 !== null && p.tapePlugIds.some((id) => id !== tapeSlot1 && id !== 0);
            const masterFx =
              masterSlot1 !== null && (p.masterPlugIds ?? []).some((id) => id !== masterSlot1 && id !== 0);
            return html`<li class=${p.usedPatterns.length ? "" : "empty"}>
              <b>${p.n}</b>
              <span class="label">${p.usedPatterns.length ? `${p.usedPatterns.length} of 16 patterns` : "empty"}</span>
              ${tapeFx ? html`<span class="label tape">tape → fx</span>` : null}
              ${masterFx ? html`<span class="label tape">master → fx</span>` : null}
            </li>`;
          })}
        </ul>
      </section>

      ${
        m.summary.userSamples.length
          ? html`<section aria-labelledby="sa">
            <h2 id="sa">your samples</h2>
            <ul class="plain">
              ${m.summary.userSamples.map(
                (u) => html`<li>
                  <span>${u.path.split("/").pop()}</span>
                  <span class="label">${u.slot ? `${TRACKS_SHORT[u.slot.track]} ${u.slot.slot}` : "in no slot"}${r.kind === "full" ? "" : " · audio not in a quick backup"}</span>
                </li>`,
              )}
            </ul>
          </section>`
          : null
      }
      ${
        m.summary.engines.length
          ? html`<section aria-labelledby="en">
            <h2 id="en">zoon engines kept</h2>
            <ul class="plain">
              ${m.summary.engines.map((e) => html`<li><span>${e.name}</span><span class="label">plug ${e.plugId} · v${e.version}</span></li>`)}
            </ul>
          </section>`
          : null
      }

      <details>
        <summary>${m.files.length} files</summary>
        <ul class="plain files">
          ${m.files.map((f) => html`<li><span class="data">${f.path}</span><span class="label">${formatBytes(f.size)} · ${f.sha256.slice(0, 8)}</span></li>`)}
        </ul>
      </details>

      <oz-restore-sheet .record=${r} .open=${this.restoring} @close=${() => (this.restoring = false)}></oz-restore-sheet>
      <oz-sheet heading="delete this backup?" .open=${this.deleting} @close=${() => (this.deleting = false)}>
        <p class="note">It is removed from this browser for good. Downloaded copies are not affected.</p>
        <button slot="actions" class="btn quiet" @click=${() => (this.deleting = false)}>keep it</button>
        <button slot="actions" class="btn danger primary" @click=${this.#delete}>delete</button>
      </oz-sheet>
    `;
  }
}

const TRACKS_SHORT = [
  "kick",
  "snare",
  "perc",
  "sample",
  "bass",
  "lead",
  "arp",
  "chord",
  "fx 1",
  "fx 2",
  "tape",
  "master",
];

customElements.define("oz-backup-detail", OzBackupDetail);
