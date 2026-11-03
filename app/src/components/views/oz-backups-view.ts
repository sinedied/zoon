import { css, html, LitElement } from "lit";
import { formatBytes, formatDate } from "../../services/files.ts";
import { app } from "../../state/app.ts";
import { StoreController } from "../../state/store.ts";
import { base } from "../../styles/shared.ts";
import "../oz-steps.ts";

/** Home: the device panel with the one-tap backup key, and the library of backups kept in this browser. */
export class OzBackupsView extends LitElement {
  #state = new StoreController(this, app.store);

  static styles = [
    base,
    css`
      :host {
        display: grid;
        gap: var(--s6);
      }
      @media (min-width: 900px) {
        :host {
          grid-template-columns: minmax(300px, 380px) 1fr;
          align-items: start;
          gap: var(--s7);
        }
        .panel {
          position: sticky;
          top: var(--s7);
        }
      }

      .panel {
        display: grid;
        gap: var(--s5);
        padding: var(--s5);
        background: var(--surface);
        border: 1px solid var(--rule);
        border-radius: 10px;
      }
      .status {
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        gap: var(--s3);
      }
      .status strong {
        font-stretch: 87.5%;
        font-size: var(--text-md);
      }
      .status .dot {
        margin-right: var(--s2);
        transform: translateY(-1px);
      }
      .key-wrap {
        display: grid;
        justify-items: center;
        gap: var(--s3);
        padding: var(--s3) 0 var(--s1);
      }
      .key {
        width: 136px;
        height: 136px;
        border-radius: 50%;
        border: 0;
        background: var(--key);
        color: var(--key-ink);
        font-stretch: 87.5%;
        font-weight: 700;
        font-size: var(--text-lg);
        letter-spacing: -0.01em;
        cursor: pointer;
        box-shadow:
          0 1px 0 rgb(255 255 255 / 0.08) inset,
          0 6px 14px -6px rgb(0 0 0 / 0.45),
          0 0 0 6px var(--surface-2);
        transition:
          transform var(--t-fast) var(--ease-out),
          box-shadow var(--t-fast) var(--ease-out),
          opacity var(--t-fast);
        -webkit-tap-highlight-color: transparent;
      }
      .key:hover:not(:disabled) {
        box-shadow:
          0 1px 0 rgb(255 255 255 / 0.08) inset,
          0 8px 18px -6px rgb(0 0 0 / 0.5),
          0 0 0 6px var(--rule);
      }
      .key:active:not(:disabled) {
        transform: scale(0.97);
        box-shadow:
          0 1px 0 rgb(255 255 255 / 0.05) inset,
          0 2px 6px -3px rgb(0 0 0 / 0.5),
          0 0 0 6px var(--rule);
      }
      .key:disabled {
        cursor: progress;
        opacity: 0.85;
      }
      .key.off {
        background: transparent;
        color: var(--ink);
        box-shadow: inset 0 0 0 2px var(--ink);
      }
      .key-note {
        font-size: var(--text-sm);
        color: var(--ink-2);
        text-align: center;
        max-width: 30ch;
      }
      .result {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s2) var(--s3);
        font-size: var(--text-sm);
      }
      .result a {
        color: inherit;
        font-weight: 600;
      }
      .more {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s2);
        border-top: 1px solid var(--rule);
        padding-top: var(--s4);
      }

      .library {
        display: grid;
        gap: var(--s4);
        min-width: 0;
      }
      h1 {
        font-size: var(--text-2xl);
      }
      h1 small {
        font-size: var(--text-md);
        color: var(--ink-3);
        font-weight: 600;
        margin-left: var(--s2);
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
        border-top: 1px solid var(--rule-strong);
      }
      li a {
        display: grid;
        grid-template-columns: 1fr auto 16px;
        align-items: center;
        gap: var(--s1) var(--s3);
        min-height: 64px;
        padding: var(--s3) var(--s1);
        border-bottom: 1px solid var(--rule);
        color: inherit;
        text-decoration: none;
        transition: background var(--t-fast) var(--ease-out);
      }
      li a:hover {
        background: var(--surface);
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
        text-align: right;
        display: grid;
        gap: 2px;
        justify-items: end;
      }
      .chev {
        grid-row: 1 / span 2;
        grid-column: 3;
        color: var(--ink-3);
      }
      .tag {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-stretch: 75%;
        font-weight: 600;
        font-size: var(--text-xs);
        text-transform: lowercase;
        color: var(--ink-2);
      }
      .empty {
        display: grid;
        gap: var(--s3);
        padding: var(--s6) 0;
        border-top: 1px solid var(--rule-strong);
      }
      .empty h2 {
        font-size: var(--text-lg);
      }
      .storage {
        font-size: var(--text-xs);
        color: var(--ink-3);
      }
    `,
  ];

  #press = async () => {
    if (app.state.connection.status !== "on") {
      app.openConnect();
      return;
    }
    await app.backupNow();
  };

  #panel() {
    const s = this.#state.value;
    const c = s.connection;
    const on = c.status === "on";
    const job = s.job;
    const running = job?.status === "running";
    const showJob = job && job.kind === "backup";
    const tone = on ? "green" : c.status === "error" ? "red" : c.status === "connecting" ? "yellow" : "";
    return html`<section class="panel" aria-label="device">
      <div class="status">
        <strong
          ><span class="dot ${tone}"></span>${on ? c.name : c.status === "connecting" ? "connecting…" : "no op-z connected"}</strong
        >
        <span class="label">${s.device?.active ? `project ${s.device.active.project} open` : on ? "" : "usb · midi"}</span>
      </div>
      <div class="key-wrap">
        <button class="key ${on ? "" : "off"}" ?disabled=${running} @click=${this.#press} aria-describedby="key-note">
          ${running && job?.kind === "backup" ? "backing up" : on ? "back up" : "connect"}
        </button>
        <p class="key-note" id="key-note">
          ${
            on
              ? "Sound selection and all 10 projects, kept in this browser."
              : c.status === "error"
                ? c.error
                : "Plug the OP-Z in over USB-C, or try the demo."
          }
        </p>
      </div>
      ${
        showJob
          ? html`<oz-steps .steps=${job.steps} .phase=${job.status === "error" ? (job.error ?? "") : job.phase}></oz-steps>
            ${
              job.status !== "running"
                ? html`<div class="result">
                  ${
                    job.status === "done" && job.backupId
                      ? html`<span class="dot green"></span><span>Backup saved.</span>
                        <a href="#/backups/${encodeURIComponent(job.backupId)}">open it</a>`
                      : html`<span class="dot red"></span><span>Nothing was saved; the OP-Z was only read.</span>`
                  }
                  <button class="btn quiet small" @click=${() => app.clearJob()}>dismiss</button>
                </div>`
                : null
            }`
          : null
      }
      <div class="more">
        <a class="btn small" href="#/device">full backup with samples</a>
        <button class="btn small quiet" @click=${() => app.importBackup()}>add a .zip</button>
      </div>
    </section>`;
  }

  #library() {
    const s = this.#state.value;
    const list = s.backups;
    return html`<section class="library" aria-labelledby="lib">
      <h1 id="lib">backups${list.length ? html`<small>${list.length}</small>` : null}</h1>
      ${
        !s.backupsLoaded
          ? html`<p class="note">Reading stored backups…</p>`
          : list.length === 0
            ? html`<div class="empty">
              <h2>Nothing kept yet</h2>
              <p class="note">
                A backup holds what sits in every sound slot and your 10 projects. It stays in this browser and can be
                downloaded or shared as one .zip. Restoring it later shows exactly what will change first.
              </p>
            </div>`
            : html`<ul>
              ${list.map(
                (b) => html`<li>
                  <a href="#/backups/${encodeURIComponent(b.id)}">
                    <span class="when">${formatDate(b.createdAt)}</span>
                    <span class="what"
                      >${b.label || (b.auto ? "automatic, before a change" : usedLine(b.manifest.summary.projects))}</span
                    >
                    <span class="meta">
                      <span class="tag"
                        ><span class="dot ${b.kind === "full" ? "blue" : ""}"></span>${b.kind}${b.auto ? " · auto" : ""}</span
                      >
                      <span class="tag">${formatBytes(b.size)}</span>
                    </span>
                    <svg class="chev" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                      <path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.5" />
                    </svg>
                  </a>
                </li>`,
              )}
            </ul>`
      }
      ${
        s.usage
          ? html`<p class="storage">
            ${formatBytes(s.usage.used)} used in this browser${
              s.usage.persisted
                ? " · kept even when space runs low"
                : " · the browser may clear it when space runs low: download the ones that matter"
            }
          </p>`
          : null
      }
    </section>`;
  }

  render() {
    return html`${this.#panel()}${this.#library()}`;
  }
}

function usedLine(projects: { usedPatterns: number[] }[]): string {
  const used = projects.filter((p) => p.usedPatterns.length > 0).length;
  return `${used} of 10 projects with patterns`;
}

customElements.define("oz-backups-view", OzBackupsView);
