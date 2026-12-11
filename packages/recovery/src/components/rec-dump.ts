import { StoreController } from "@zoon/app/state/store.ts";
import { base } from "@zoon/app/styles/shared.ts";
import type { DumpStage } from "@zoon/core/firmware/full-dump.ts";
import { css, html, LitElement, nothing, type TemplateResult } from "lit";
import { chooseDisk, connectAndRead, type RunState, retry, run, save, startAgain } from "../run.ts";

type RowState = "" | "run" | "done" | "stop" | "none";

const STAGES: ReadonlyArray<{ id: DumpStage; name: string; desc: string }> = [
  { id: "stats-before", name: "stats before", desc: "the flash's write counter" },
  { id: "listing", name: "listing", desc: "every file and folder, with sizes" },
  { id: "files", name: "files", desc: "every listed file, its size checked" },
  { id: "reread", name: "re-read", desc: "the OS files again, compared" },
  { id: "stats-after", name: "stats after", desc: "the write counter again" },
];

/** The OP-Z's 16 steps: the dump's one progress lights them left to right, once. */
const LIGHTS = 16;

/** The print on the OP-Z's screen key, as oz-opz draws it. */
const SCREEN_ICON = html`<svg viewBox="-7.05 13.9 14.4 9.05" aria-hidden="true"><path d="M-6.05 14.9h12.4v7.05h-12.4Z" /></svg>`;

const mb = (bytes: number) => (bytes / 1e6).toFixed(1);
const kb = (bytes: number) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : `${mb(bytes)} MB`);

function rowState(s: RunState, i: number): RowState {
  const { phase, progress, dump } = s;
  if (phase === "done") return "done";
  if (phase === "stopped" && dump?.error) {
    const at = STAGES.findIndex((r) => r.id === dump.error?.stage);
    return i < at ? "done" : i === at ? "stop" : "none";
  }
  if (phase !== "reading" || !progress) return "";
  const at = STAGES.findIndex((r) => r.id === progress.stage);
  if (i < at || (progress.value >= 1 && i === at)) return "done";
  return i === at ? "run" : "";
}

/**
 * The full dump, as the zip it makes: the OP-Z disk (step 1), the console's five parts (step 2), then the zip line
 * with its 16 step lights and the save. The next thing to do is always the one ink key.
 */
export class RecDump extends LitElement {
  #state = new StoreController(this, run);

  static styles = [
    base,
    css`
      :host {
        display: block;
        max-width: 760px;
      }
      h1 {
        font-size: var(--text-3xl);
      }
      .lede {
        margin-top: var(--s2);
        color: var(--ink-2);
        max-width: 62ch;
      }
      .cant {
        margin-top: var(--s5);
        font-size: var(--text-md);
      }
      .before {
        margin-top: var(--s5);
        max-width: 62ch;
      }
      kbd {
        display: inline-block;
        padding: 0 7px;
        margin: 0 1px;
        border: 1px solid var(--rule);
        border-bottom-width: 2px;
        border-radius: 5px;
        background: var(--surface);
        font: inherit;
        font-stretch: 75%;
        font-weight: 700;
        font-size: 0.8125rem;
        letter-spacing: 0.04em;
        line-height: 1.5;
        vertical-align: 1px;
      }
      kbd svg {
        width: 14px;
        height: 9px;
        margin-right: 5px;
        vertical-align: -0.04em;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.7;
      }

      /* a step of the dump: its number, its name, the browser's question, its action; then its rows */
      section {
        margin-top: var(--s7);
      }
      .head {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        align-items: center;
        gap: var(--s1) var(--s3);
        padding-bottom: var(--s3);
        border-bottom: 1px solid var(--rule-strong);
      }
      .num {
        display: grid;
        place-items: center;
        width: 28px;
        height: 28px;
        border-radius: 50%;
        border: 1px solid var(--rule-strong);
        font-stretch: 87.5%;
        font-weight: 700;
        font-size: var(--text-sm);
        transition:
          background var(--t-med) var(--ease-out),
          color var(--t-med) var(--ease-out);
      }
      .next .num {
        background: var(--key);
        border-color: var(--key);
        color: var(--key-ink);
      }
      .head h2 {
        font-size: var(--text-xl);
      }
      .ask {
        grid-column: 2;
        color: var(--ink-3);
        font-size: var(--text-sm);
      }
      .head .btn {
        grid-column: 3;
        grid-row: 1 / span 2;
      }
      .head .error {
        grid-column: 2 / -1;
        color: var(--red);
        font-size: var(--text-sm);
      }

      ol {
        list-style: none;
        margin: 0;
        padding: 0;
      }
      .row {
        display: grid;
        grid-template-columns: 8px 8.5rem minmax(0, 1fr) auto;
        align-items: center;
        gap: 0 var(--s3);
        min-height: var(--tap);
        padding: var(--s2) 0;
        border-bottom: 1px solid var(--rule);
      }
      .mark {
        width: 8px;
        height: 8px;
        border-radius: 2px;
        background: var(--key-off);
        transition: background var(--t-med) var(--ease-out);
      }
      .row[data-s="run"] .mark {
        background: var(--green-fill);
        animation: blink 0.9s steps(2, jump-none) infinite;
      }
      .row[data-s="done"] .mark {
        background: var(--green-fill);
      }
      .row[data-s="stop"] .mark {
        background: var(--red-fill);
      }
      .row[data-s="none"] .mark {
        background: transparent;
        box-shadow: inset 0 0 0 1px var(--rule);
      }
      .name {
        font-stretch: 87.5%;
        font-weight: 600;
      }
      .row[data-s="none"] .name {
        color: var(--ink-3);
      }
      .desc {
        min-width: 0;
        color: var(--ink-3);
        font-size: var(--text-sm);
      }
      .val {
        font-size: var(--text-sm);
        text-align: right;
        white-space: nowrap;
        animation: in var(--t-med) var(--ease-out);
      }
      .ok {
        color: var(--green);
        font-weight: 600;
      }
      .bad,
      .row[data-s="stop"] .val {
        color: var(--red);
        font-weight: 600;
      }
      .row[data-s="none"] .val {
        color: var(--ink-3);
      }
      .sub {
        grid-column: 2 / -1;
        padding-top: 2px;
        font-size: var(--text-sm);
        color: var(--ink-3);
      }
      .sub .data {
        color: var(--ink-2);
        overflow-wrap: anywhere;
      }
      .now {
        display: flex;
        justify-content: space-between;
        gap: var(--s3);
        color: var(--ink-2);
      }
      .now .data {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .now span:last-child {
        flex: none;
      }
      .sub.error,
      .sub.error .data {
        color: var(--red);
      }

      /* the zip: the dump's last line, its 16 step lights the one progress of the whole read */
      .zip {
        margin-top: var(--s7);
        padding-top: var(--s4);
        border-top: 1px solid var(--rule-strong);
        display: grid;
        gap: var(--s3);
      }
      .zline {
        display: flex;
        align-items: baseline;
        gap: var(--s3);
        min-width: 0;
      }
      .zline .label {
        flex: none;
        white-space: nowrap;
      }
      .zline .data {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .size {
        color: var(--ink-3);
        font-size: var(--text-sm);
        white-space: nowrap;
      }
      .pct {
        margin-left: auto;
        font-stretch: 87.5%;
        font-weight: 700;
        font-size: var(--text-sm);
        min-width: 4ch;
        text-align: right;
      }
      .lights {
        display: grid;
        grid-template-columns: repeat(${LIGHTS}, minmax(0, 1fr));
        gap: 3px;
      }
      .lights li {
        height: 8px;
        border-radius: 2px;
        background: var(--key-off);
        transition: background var(--t-med) var(--ease-out);
      }
      .lights li.on {
        background: var(--green-fill);
      }
      .lights li.lead {
        background: var(--green-fill);
        animation: blink 0.9s steps(2, jump-none) infinite;
      }
      .lights li.halt {
        background: var(--red-fill);
      }
      .foot {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: var(--s3) var(--s4);
        padding-top: var(--s2);
      }
      .acts {
        display: flex;
        gap: var(--s2);
        margin-left: auto;
      }

      @keyframes blink {
        50% {
          opacity: 0.35;
        }
      }
      @keyframes in {
        from {
          opacity: 0;
        }
      }
      @media (max-width: 599px) {
        .row {
          grid-template-columns: 8px minmax(0, 1fr) auto;
          padding: var(--s3) 0;
        }
        .desc {
          grid-column: 2 / -1;
          grid-row: 2;
        }
        .head {
          grid-template-columns: auto minmax(0, 1fr);
        }
        .head .btn {
          grid-column: 1 / -1;
          grid-row: 3;
          justify-self: end;
          margin-top: var(--s2);
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .lights li.lead,
        .row[data-s="run"] .mark {
          animation: none;
        }
      }
    `,
  ];

  #value(s: RunState, id: DumpStage, state: RowState): TemplateResult | string {
    const d = s.dump;
    if (state === "stop") return id === "files" && d ? `stopped at ${d.files.size + 1} of ${d.filesTotal}` : "stopped";
    if (state === "none") return "not read";
    if (!d) return "";
    if (id === "files" && state === "run" && s.progress?.bytesTotal) {
      return `${mb(s.progress.bytesDone ?? 0)} of ${mb(s.progress.bytesTotal)} MB`;
    }
    if (state !== "done") return "";
    switch (id) {
      case "stats-before":
        return `${d.pageWritesBefore ?? "?"} page writes`;
      case "listing":
        return d.listing ? `${d.listing.files.length} files · ${d.listing.folders.length} folders` : "";
      case "files":
        return `${d.files.size} files · ${mb(d.filesBytes)} MB`;
      case "reread":
        return d.rereadIdentical === false ? html`<span class="bad">different</span>` : "identical";
      case "stats-after": {
        const before = d.pageWritesBefore;
        const after = d.pageWritesAfter;
        if (before !== null && after === before) return html`${after} · <span class="ok">nothing written</span>`;
        return html`${after ?? "?"} · <span class="bad">${before === null || after === null ? "not compared" : `${after - before} pages written`}</span>`;
      }
    }
  }

  #sub(s: RunState, id: DumpStage, state: RowState) {
    const d = s.dump;
    if (!d) return nothing;
    if (state === "stop" && d.error) {
      const hint =
        id === "stats-before"
          ? "Is the OP-Z in update mode, with the OP-Z app closed? Then retry."
          : "Is the OP-Z still in update mode? Then retry.";
      const m = /^([^:]+): (.+)$/.exec(d.error.message);
      const what = m
        ? html`<span class="data">${m[1]}</span>: ${m[2]}`
        : d.error.message.replace(/^./, (c) => c.toUpperCase());
      return html`<p class="sub error">${what}. ${hint}</p>`;
    }
    if (id !== "files") return nothing;
    if (state === "run" && s.progress?.file) {
      return html`<p class="sub now">
        <span class="data">${s.progress.file}</span><span>${Math.min((s.progress.filesDone ?? 0) + 1, d.filesTotal)} of ${d.filesTotal}</span>
      </p>`;
    }
    if (state !== "done" && state !== "stop") return nothing;
    const os = d.os
      ? d.os.version
        ? `OS ${d.os.version}, a known build`
        : "OS not a known build"
      : "No OS files in the listing";
    const skipped = d.skipped.length
      ? html` · ${d.skipped.length} skipped:
          ${d.skipped.map((k, i) => html`${i ? ", " : ""}<span class="data">${k.name}</span> (${k.reason})`)}`
      : nothing;
    return html`<p class="sub">${os}${skipped}</p>`;
  }

  #lights(s: RunState) {
    const value = s.phase === "done" ? 1 : (s.progress?.value ?? 0);
    const on = Math.floor(value * LIGHTS + 1e-9);
    const running = s.phase === "reading" || s.phase === "connecting";
    return html`<ol class="lights" aria-hidden="true">
      ${Array.from({ length: LIGHTS }, (_, i) => {
        const lead = i === on && value < 1 && (running || s.phase === "stopped");
        const cls = i < on ? "on" : lead ? (s.phase === "stopped" ? "halt" : "lead") : "";
        return html`<li class=${cls}></li>`;
      })}
    </ol>`;
  }

  render() {
    const s = this.#state.value;
    const busy = s.phase === "connecting" || s.phase === "reading";
    const ended = s.phase === "done" || s.phase === "stopped";
    const next = !s.supported || busy ? "" : !s.disk ? "disk" : ended ? "" : "read";
    const value = s.phase === "done" ? 1 : (s.progress?.value ?? 0);
    const size = s.zip
      ? `${mb(s.zip.size)} MB`
      : s.disk && s.phase === "reading"
        ? `${mb(s.disk.bytes + (s.progress?.bytesDone ?? 0))} MB`
        : "";
    return html`
      <h1>full dump</h1>
      <p class="lede">Everything on your OP-Z, read in update mode and saved as one .zip.</p>
      ${
        s.supported
          ? nothing
          : html`<p class="note warn cant">
              This browser can't reach the OP-Z's update mode and its disk. Open this page in Chrome or Edge on a
              computer.
            </p>`
      }
      <p class="before">
        Switch the OP-Z off, then on while holding <kbd>${SCREEN_ICON}screen</kbd>. Plug it into this computer and keep the
        OP-Z app closed.
      </p>

      <section class=${next === "disk" ? "next" : ""} aria-labelledby="h1">
        <div class="head">
          <span class="num" aria-hidden="true">1</span>
          <h2 id="h1">the op-z disk</h2>
          <p class="ask">The browser asks for a folder: pick the disk named OP-Z.</p>
          ${
            ended
              ? nothing
              : html`<button
                  class="btn ${next === "disk" ? "primary" : s.disk ? "quiet" : ""}"
                  ?disabled=${!s.supported || busy}
                  @click=${chooseDisk}
                >
                  ${s.disk ? "pick again" : "pick the disk"}
                </button>`
          }
          ${s.diskError ? html`<p class="error" role="alert">${s.diskError}</p>` : nothing}
        </div>
        <ol>
          <li class="row" data-s=${s.disk ? "done" : ""}>
            <i class="mark"></i><span class="name">systeminfo</span
            ><span class="desc">logs, crash logs, version, serial</span
            ><span class="val">${s.disk ? `${s.disk.files.length} files · ${kb(s.disk.bytes)}` : ""}</span>
          </li>
        </ol>
      </section>

      <section class=${next === "read" ? "next" : ""} aria-labelledby="h2">
        <div class="head">
          <span class="num" aria-hidden="true">2</span>
          <h2 id="h2">the console</h2>
          <p class="ask">The browser asks for a port: pick OP_Z Boot.</p>
          ${
            ended
              ? nothing
              : html`<button
                  class="btn ${next === "read" ? "primary" : ""}"
                  ?disabled=${!s.supported || !s.disk || busy}
                  @click=${connectAndRead}
                >
                  connect and read
                </button>`
          }
          ${s.consoleError ? html`<p class="error" role="alert">${s.consoleError}</p>` : nothing}
        </div>
        <ol>
          ${STAGES.map((r, i) => {
            const state = rowState(s, i);
            return html`<li class="row" data-s=${state}>
              <i class="mark"></i><span class="name">${r.name}</span><span class="desc">${r.desc}</span
              ><span class="val">${this.#value(s, r.id, state)}</span>${this.#sub(s, r.id, state)}
            </li>`;
          })}
        </ol>
      </section>

      <section class="zip" aria-label="zip file">
        <div class="zline">
          <span class="label">zip file</span><span class="data">${s.name}.zip</span><span class="size">${size}</span
          ><span class="pct" role="status" aria-live="polite">${Math.round(value * 100)}%</span>
        </div>
        ${this.#lights(s)}
        <div class="foot">
          <div class="acts">
            ${
              s.phase === "stopped"
                ? html`<button class="btn quiet" @click=${startAgain}>start again</button>
                    <button class="btn" ?disabled=${!s.zip} @click=${save}>save what was read</button>
                    <button class="btn primary" @click=${retry}>retry</button>`
                : html`<button class="btn ${s.phase === "done" ? "primary" : ""}" ?disabled=${!s.zip} @click=${save}>
                    save .zip
                  </button>`
            }
          </div>
        </div>
      </section>
    `;
  }
}

customElements.define("rec-dump", RecDump);
