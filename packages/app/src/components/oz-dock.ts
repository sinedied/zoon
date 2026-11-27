import { css, html, LitElement } from "lit";
import { applyPending, pendingSummary } from "../flows/sounds.ts";
import { app } from "../state/app.ts";
import { StoreController } from "../state/store.ts";
import { base } from "../styles/shared.ts";

/** The OP-Z's 16 steps: the job's progress lights them left to right, once. */
const LIGHTS = 16;

/**
 * Docked at the bottom: what runs on the OP-Z now (16 step lights filled once, the phase in plain words, the percent),
 * then its result; under it, the slot changes picked and the one tap that applies them. Writes light yellow (will
 * change), backups green (kept); every light goes green when it is done, the one it stopped on red.
 */
export class OzDock extends LitElement {
  static properties = { changes: { type: Boolean } };
  /** Show the pending slot changes (the device page). */
  declare changes: boolean;

  #state = new StoreController(this, app.store);

  static styles = [
    base,
    css`
      :host {
        display: block;
        position: fixed;
        left: 0;
        right: 0;
        bottom: 0;
        z-index: 6;
        pointer-events: none;
      }
      .dock {
        max-width: 1120px;
        margin: 0 auto;
        padding: 0 var(--s4);
      }
      .panel {
        pointer-events: auto;
        background: var(--surface);
        border: 1px solid var(--rule);
        border-bottom: 0;
        border-radius: 14px 14px 0 0;
        box-shadow: var(--shadow-sheet);
        padding-bottom: env(safe-area-inset-bottom);
        animation: up var(--t-med) var(--ease-out);
        overflow: hidden;
      }
      /* the changes' yellow line on top runs straight to the edges */
      .panel.flat {
        border-radius: 0;
      }
      @media (max-width: 599px) {
        .dock {
          padding: 0;
        }
        .panel {
          border-left: 0;
          border-right: 0;
        }
      }
      @keyframes up {
        from {
          translate: 0 100%;
        }
      }

      /* ── the job ── */
      .job {
        display: grid;
        gap: var(--s2) var(--s3);
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: center;
        padding: var(--s3) var(--s4);
      }
      .job + .changes {
        border-top: 1px solid var(--rule);
      }
      .line {
        display: flex;
        align-items: baseline;
        gap: var(--s2);
        min-width: 0;
        font-size: var(--text-sm);
      }
      .line strong {
        flex: none;
        font-stretch: 87.5%;
      }
      .line .dot {
        align-self: center;
      }
      .phase {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--ink-2);
      }
      .pct {
        font-stretch: 87.5%;
        font-weight: 700;
        font-size: var(--text-sm);
        min-width: 4ch;
        text-align: right;
      }
      .close {
        width: 36px;
        height: 36px;
        min-height: 0;
        padding: 0;
        margin: -6px -6px -6px 0;
        border-radius: 50%;
      }
      ol {
        grid-column: 1 / -1;
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        grid-template-columns: repeat(${LIGHTS}, minmax(0, 1fr));
        gap: 3px;
      }
      ol li {
        height: 8px;
        border-radius: 2px;
        background: var(--key-off);
        transition: background var(--t-med) var(--ease-out);
      }
      /* grouped by four, as the OP-Z's steps */
      ol li:nth-child(4n):not(:last-child) {
        margin-right: 5px;
      }
      .writes ol li.on {
        background: var(--yellow-fill);
      }
      .keeps ol li.on,
      .done ol li.on {
        background: var(--green-fill);
      }
      .running ol li.lead {
        background: var(--yellow-fill);
        animation: blink 0.9s steps(2, jump-none) infinite;
      }
      .running.keeps ol li.lead {
        background: var(--green-fill);
      }
      .error ol li.lead {
        background: var(--red-fill);
      }
      .notes,
      .error-text {
        grid-column: 1 / -1;
        display: grid;
        gap: var(--s1);
        margin: 0;
        padding: 0;
        list-style: none;
        font-size: var(--text-sm);
        max-width: 68ch;
      }
      .notes li {
        padding-left: 24px;
        background: var(--warn-sign) no-repeat 0 0.16em / 16px 16px;
      }
      .error-text {
        color: var(--red);
      }
      @keyframes blink {
        50% {
          opacity: 0.35;
        }
      }

      /* ── the changes picked ── */
      .changes {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: var(--s2) var(--s3);
        padding: var(--s3) var(--s4);
        box-shadow: inset 0 2px 0 0 var(--yellow-fill);
      }
      .changes strong {
        display: inline-flex;
        align-items: center;
        gap: var(--s2);
        font-stretch: 87.5%;
        font-size: var(--text-sm);
      }
      .changes div {
        display: flex;
        gap: var(--s2);
        margin-left: auto;
      }
      @media (prefers-reduced-motion: reduce) {
        .running ol li.lead {
          animation: none;
        }
      }
    `,
  ];

  constructor() {
    super();
    this.changes = false;
  }

  updated(): void {
    const panel = this.renderRoot.querySelector(".panel");
    this.dispatchEvent(
      new CustomEvent("dock-size", {
        detail: panel?.getBoundingClientRect().height ?? 0,
        bubbles: true,
        composed: true,
      }),
    );
  }

  #job() {
    const job = this.#state.value.job;
    if (!job) return null;
    const lit = job.status === "done" ? LIGHTS : Math.floor(job.progress * LIGHTS);
    const lead = job.status === "done" ? -1 : Math.min(lit, LIGHTS - 1);
    const tone = job.kind === "backup" ? "keeps" : "writes";
    const pct = Math.floor(job.progress * 100);
    return html`<section class="job ${job.status} ${tone}" aria-label=${job.title}>
      <div class="line" role="status" aria-live="polite">
        ${
          job.status === "running"
            ? html`<strong>${job.title}</strong><span class="phase">${job.phase}</span>`
            : html`<span class="dot ${job.status === "done" ? "green" : "red"}" aria-hidden="true"></span
              ><strong>${job.phase}</strong>`
        }
      </div>
      ${
        job.status === "running"
          ? html`<span class="pct" aria-label="${pct} percent">${pct}%</span>`
          : html`<button class="btn quiet close" aria-label="dismiss" @click=${() => app.clearJob()}>
            <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true">
              <path d="M4 4l10 10M14 4L4 14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
            </svg>
          </button>`
      }
      <ol aria-hidden="true">
        ${Array.from({ length: LIGHTS }, (_, i) => html`<li class="${i < lit ? "on" : ""} ${i === lead ? "lead" : ""}"></li>`)}
      </ol>
      ${job.status === "error" ? html`<p class="error-text" role="alert">${job.error}</p>` : null}
      ${job.notes.length ? html`<ul class="notes">${job.notes.map((n) => html`<li>${n}</li>`)}</ul>` : null}
    </section>`;
  }

  #changes() {
    const s = this.#state.value;
    const summary = this.changes ? pendingSummary(s, app.catalog) : "";
    if (!summary) return null;
    const running = s.job?.status === "running";
    return html`<section class="changes" aria-label="pending changes">
      <strong><span class="dot yellow" aria-hidden="true"></span>${summary}</strong>
      <div>
        <button class="btn quiet" ?disabled=${running} @click=${() => app.resetPending()}>reset to current</button>
        <button class="btn primary" ?disabled=${running} @click=${() => applyPending(app)}>
          ${s.connection.status === "on" ? "apply" : "connect to apply"}
        </button>
      </div>
    </section>`;
  }

  render() {
    const job = this.#job();
    const changes = this.#changes();
    if (!job && !changes) return null;
    return html`<div class="dock"><div class="panel ${job ? "" : "flat"}">${job}${changes}</div></div>`;
  }
}

customElements.define("oz-dock", OzDock);
