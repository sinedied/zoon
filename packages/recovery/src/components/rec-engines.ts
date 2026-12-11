import { StoreController } from "@zoon/app/state/store.ts";
import { base } from "@zoon/app/styles/shared.ts";
import type { EngineEntry } from "@zoon/core/firmware/engines.ts";
import { CONSOLE_WRITES_PROVEN, STAGED_UPLOADS } from "@zoon/core/firmware/protocol.ts";
import { css, html, LitElement, nothing } from "lit";
import { check, clean, download, type EnginesState, engines, forgetPlan, stage } from "../engines.ts";
import { LIGHTS, recStyles, SCREEN_ICON } from "./rec-styles.ts";

const PLACE: Readonly<Record<string, string>> = { system: "system", user: "user", inbox: "inbox" };

function where(e: EngineEntry): string {
  const places = [...new Set(e.files.map((f) => PLACE[f.place]))];
  const registered = [...new Set(e.registered.map((g) => `slot ${g.memoryslot}`))];
  const plugs = [...new Set(e.plugs.map((p) => p.id))];
  return [
    places.length ? `files in ${places.join(", ")}` : "no file",
    registered.length ? `registered in ${registered.join(", ")}` : "not registered",
    plugs.length ? `plug${plugs.length > 1 ? "s" : ""} ${plugs.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * The engines tab: the check (update mode) lists the engines that are neither teenage engineering's nor zoon's, in
 * system/content/ (which a factory reset copies back) and user/. Then, as a last resort, the cleanup in two steps:
 * stage (normal mode) and clean (update mode). The next thing to do is always the one ink key.
 */
export class RecEngines extends LitElement {
  #state = new StoreController(this, engines);

  static styles = [
    base,
    recStyles,
    css`
      :host {
        display: block;
        max-width: 760px;
      }
      h1 {
        font-size: var(--text-3xl);
      }
      .lede,
      .before,
      .verdict,
      .intro {
        max-width: 62ch;
      }
      .lede {
        margin-top: var(--s2);
        color: var(--ink-2);
      }
      .cant,
      .before {
        margin-top: var(--s5);
      }
      .name {
        overflow-wrap: anywhere;
      }
      .data {
        overflow-wrap: anywhere;
      }
      .sub .note-line + .note-line {
        margin-top: 2px;
      }
      .row[data-k="unofficial"] .mark {
        background: var(--red-fill);
      }
      .row[data-k="zoon"] .mark,
      .row[data-k="official"] .mark {
        background: var(--green-fill);
      }
      .verdict {
        margin-top: var(--s4);
      }
      .list {
        margin-top: var(--s3);
        color: var(--red);
        font-size: var(--text-sm);
      }
      .list.warn {
        color: var(--ink-2);
      }
      .list li + li {
        margin-top: var(--s1);
      }
      .acts {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s2);
        justify-content: flex-end;
        margin-top: var(--s4);
      }
      .intro {
        margin-top: var(--s3);
        color: var(--ink-2);
      }
      .plan {
        list-style: none;
        margin: var(--s3) 0 0;
        padding: 0;
        font-size: var(--text-sm);
        color: var(--ink-2);
      }
      .plan li {
        padding: var(--s1) 0;
      }
      .progress {
        display: grid;
        gap: var(--s2);
        padding: var(--s3) 0;
      }
      .now {
        display: flex;
        justify-content: space-between;
        gap: var(--s3);
        font-size: var(--text-sm);
        color: var(--ink-2);
      }
      .now .data {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ok {
        color: var(--green);
        font-weight: 600;
      }
      .bad {
        color: var(--red);
        font-weight: 600;
      }
    `,
  ];

  #lights(value: number) {
    const on = Math.floor(value * LIGHTS + 1e-9);
    return html`<ol class="lights" aria-hidden="true">
      ${Array.from({ length: LIGHTS }, (_, i) => html`<li class=${i < on ? "on" : i === on && value < 1 ? "lead" : ""}></li>`)}
    </ol>`;
  }

  #progress(s: EnginesState) {
    return html`<div class="progress" role="status" aria-live="polite">
      <p class="now">
        <span class="data">${s.file ?? "connecting"}</span><span>${Math.round(s.progress * 100)}%</span>
      </p>
      ${this.#lights(s.progress)}
    </div>`;
  }

  #error(s: EnginesState, step: "check" | "stage" | "clean") {
    if (s.error?.step !== step) return nothing;
    return html`<p class="error" role="alert">${s.error.message}</p>`;
  }

  #engineRow(e: EngineEntry) {
    // the row's own line already says "not registered"
    const notes = e.notes.filter((n) => n !== "not registered");
    return html`<li class="row" data-k=${e.kind}>
      <i class="mark"></i><span class="name">${e.name}</span><span class="desc">${where(e)}</span
      ><span class="val">${e.kind}</span>
      ${notes.length ? html`<div class="sub">${notes.map((n) => html`<p class="note-line">${n}</p>`)}</div>` : nothing}
    </li>`;
  }

  #report(s: EnginesState) {
    const c = s.check;
    if (!c) return nothing;
    const r = c.report;
    if (!r) return nothing;
    const unofficial = r.engines.filter((e) => e.kind === "unofficial");
    const zoon = r.engines.filter((e) => e.kind === "zoon");
    const official = r.engines.filter((e) => e.kind === "official");
    const otherBuilds = official.filter((e) => e.notes.length);
    const unchanged = c.pageWritesBefore !== null && c.pageWritesBefore === c.pageWritesAfter;
    return html`
      <ol>
        <li class="row" data-s="done">
          <i class="mark"></i><span class="name">${c.serial ?? "your op-z"}</span
          ><span class="desc">OS ${c.os?.version ?? "not a known build"}</span
          ><span class="val">${unchanged ? html`<span class="ok">nothing written</span>` : html`<span class="bad">written to</span>`}</span>
        </li>
        ${unofficial.map((e) => this.#engineRow(e))}
        ${zoon.map((e) => this.#engineRow(e))}
        <li class="row" data-k="official">
          <i class="mark"></i><span class="name">official</span
          ><span class="desc">${official.length} engines of teenage engineering's${
            otherBuilds.length ? html` · another build: ${otherBuilds.map((e) => e.name).join(", ")}` : nothing
          }</span
          ><span class="val">kept</span>
        </li>
      </ol>
      <p class="verdict ${r.systemClean ? "note" : "note warn"}">
        ${
          unofficial.length === 0
            ? "No unofficial engine on this OP-Z."
            : r.systemClean
              ? "None of them is in system/content/: a factory reset clears them. Back up first, then factory reset: it's the safer way. The cleanup below works too."
              : "Some are in system/content/, which a factory reset copies back: a factory reset won't clear them. The cleanup below removes them."
        }
      </p>
      ${r.refusals.length ? html`<ul class="list">${r.refusals.map((x) => html`<li>${x}</li>`)}</ul>` : nothing}
      ${r.warnings.length ? html`<ul class="list warn">${r.warnings.map((x) => html`<li>${x}</li>`)}</ul>` : nothing}
      <div class="acts">
        ${s.checkZip ? html`<button class="btn" @click=${() => download(s.checkZip!)}>save check .zip</button>` : nothing}
      </div>
    `;
  }

  #cleanup(s: EnginesState) {
    const kept = s.plan;
    const done = s.clean && !s.clean.error;
    if (!kept && !done) return nothing;
    const proven = CONSOLE_WRITES_PROVEN || s.experimental;
    const staged = Boolean(kept?.stagedAt);
    return html`<section aria-labelledby="cleanup">
      <div class="head">
        <h2 id="cleanup">cleanup</h2>
        <p class="ask">A last resort: it edits the OP-Z's plug lists and keeps a copy of every file it changes.</p>
      </div>
      ${
        kept
          ? html`<ul class="plan">
              ${kept.plan.edits.map(
                (e) =>
                  html`<li>
                    <span class="data">${e.name}</span>: without
                    ${e.removedEngines.map((p) => p.replace(/^engines\/|\.engine$/g, "")).join(", ") || "no engine"}
                    ${e.removedPlugs.length ? html` (plugs ${e.removedPlugs.join(", ")})` : nothing}
                  </li>`,
              )}
              ${kept.plan.deletes.map((d) => html`<li>delete <span class="data">${d.name}</span></li>`)}
            </ul>`
          : nothing
      }
      <ol>
        <li class="row" data-s=${staged ? "done" : s.busy === "stage" ? "run" : ""}>
          <i class="mark"></i><span class="name">stage</span
          ><span class="desc">Switch the OP-Z off, then on normally. Keep the OP-Z app closed. It puts
            ${kept?.plan.edits.map((e, i) => html`${i ? " and " : ""}<span class="data">${STAGED_UPLOADS[e.registry]}</span>`)}
            on it.</span
          ><span class="val">
            ${
              staged || done
                ? html`<span class="ok">staged</span>`
                : html`<button
                    class="btn ${!s.busy && s.midiSupported ? "primary" : ""}"
                    ?disabled=${Boolean(s.busy) || !s.midiSupported || !kept?.plan.edits.length}
                    @click=${stage}
                  >
                    connect and stage
                  </button>`
            }
          </span>
          ${s.busy === "stage" ? html`<div class="sub">${this.#progress(s)}</div>` : nothing}
          ${s.error?.step === "stage" ? html`<p class="sub error" role="alert">${s.error.message}</p>` : nothing}
        </li>
        <li class="row" data-s=${done ? "done" : s.busy === "clean" ? "run" : s.clean?.error ? "stop" : ""}>
          <i class="mark"></i><span class="name">clean</span
          ><span class="desc">Switch it off, then on while holding <kbd>${SCREEN_ICON}screen</kbd>. The browser asks for a
            port: pick OP_Z Boot.</span
          ><span class="val">
            ${
              done
                ? html`<span class="ok">cleaned</span>`
                : html`<button
                    class="btn ${staged && proven && !s.busy ? "primary" : ""}"
                    ?disabled=${Boolean(s.busy) || !staged || !proven || !s.serialSupported}
                    @click=${clean}
                  >
                    connect and clean
                  </button>`
            }
          </span>
          ${s.busy === "clean" ? html`<div class="sub">${this.#progress(s)}</div>` : nothing}
          ${
            !proven && !done
              ? html`<p class="sub">
                  Not proven on a unit yet: the console's rename and delete are waiting for their hardware test.
                </p>`
              : s.experimental && !CONSOLE_WRITES_PROVEN && !done
                ? html`<p class="sub error">Experimental: the console's rename and delete aren't proven on a unit yet.</p>`
                : nothing
          }
          ${s.error?.step === "clean" ? html`<p class="sub error" role="alert">${s.error.message}</p>` : nothing}
        </li>
      </ol>
      ${
        s.clean
          ? html`<ul class="plan">
              ${s.clean.done.map((d) => html`<li class="ok">${d}</li>`)}
              ${s.clean.problems.map((p) => html`<li class="bad">unexpected: ${p}</li>`)}
            </ul>`
          : nothing
      }
      ${done ? html`<p class="verdict note">Done. Switch the OP-Z off with the knob, then on normally.</p>` : nothing}
      <div class="acts">
        ${kept && !s.busy ? html`<button class="btn quiet" @click=${forgetPlan}>forget this plan</button>` : nothing}
        ${
          s.cleanZip
            ? html`<button class="btn ${done ? "primary" : ""}" @click=${() => download(s.cleanZip!)}>
                save the files before the cleanup
              </button>`
            : nothing
        }
      </div>
    </section>`;
  }

  render() {
    const s = this.#state.value;
    const checking = s.busy === "check";
    const next = !s.busy && !s.check && !s.plan;
    return html`
      <h1>engines</h1>
      <p class="lede">
        The engines on your OP-Z that are neither teenage engineering's nor zoon's, read in update mode. A factory
        reset copies back what's in system/content/: the cleanup removes those too.
      </p>
      ${
        s.serialSupported
          ? nothing
          : html`<p class="note warn cant">This browser can't reach the OP-Z's update mode. Open this page in Chrome or Edge.</p>`
      }
      <p class="before">
        Switch the OP-Z off, then on while holding <kbd>${SCREEN_ICON}screen</kbd>. Plug it into this computer and keep the
        OP-Z app closed.
      </p>
      <section aria-labelledby="check">
        <div class="head">
          <h2 id="check">check</h2>
          <p class="ask">The browser asks for a port: pick OP_Z Boot. Nothing is written.</p>
          <button
            class="btn ${s.serialSupported && next ? "primary" : ""}"
            ?disabled=${!s.serialSupported || Boolean(s.busy)}
            @click=${check}
          >
            ${s.check ? "check again" : "connect and check"}
          </button>
          ${this.#error(s, "check")}
        </div>
        ${checking ? this.#progress(s) : this.#report(s)}
      </section>
      ${this.#cleanup(s)}
    `;
  }
}

customElements.define("rec-engines", RecEngines);
