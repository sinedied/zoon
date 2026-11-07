import { StoreController } from "@op-zoo/app/state/store.ts";
import { base } from "@op-zoo/app/styles/shared.ts";
import { css, html, LitElement } from "lit";
import { bench } from "../bench.ts";
import { store } from "../state.ts";

/**
 * What went wrong, plainly (the nav bar's checks popover): the build (compiler output, a missing WebAssembly
 * toolchain), the engine refused or crashed in the browser, the host model's ABI checks (the same errors and warnings
 * opzsim reports) and the engine contract's findings.
 */
export class WbLog extends LitElement {
  #state = new StoreController(this, store);

  static styles = [
    base,
    css`
      :host {
        display: grid;
        gap: var(--s2);
      }
      .status {
        display: flex;
        align-items: center;
        gap: var(--s2);
        flex-wrap: wrap;
      }
      pre {
        margin: 0;
        padding: var(--s2);
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        background: var(--surface);
        font-family: var(--font-data);
        font-size: 0.8125rem;
        white-space: pre-wrap;
        max-height: 260px;
        overflow: auto;
      }
      pre.error {
        border-color: var(--red);
      }
    `,
  ];

  render() {
    const s = this.#state.value;
    const b = s.build;
    const meter = bench.meter;
    const errors = meter?.errors ?? 0;
    const warnings = meter?.warnings ?? 0;
    const buildLine = s.building
      ? html`<span class="dot yellow"></span> building…`
      : !b
        ? html`<span class="dot"></span> not built yet`
        : b.ok
          ? html`<span class="dot green"></span> build ${b.version}: ok`
          : b.missing
            ? html`<span class="dot red"></span> no WebAssembly toolchain`
            : html`<span class="dot red"></span> the build failed: the last good build keeps playing`;
    return html`
      <div class="status" role="status">${buildLine}</div>
      ${
        b?.missing
          ? html`<p class="note error">
            ${b.missing}. On macOS: <code>brew install llvm lld wasi-libc wasi-runtimes</code>, then save a file or
            reload.
          </p>`
          : ""
      }
      ${b?.log ? html`<pre class=${b.ok ? "" : "error"} aria-label="build output">${b.log}</pre>` : ""}
      ${s.loaded && !s.loaded.ok && !s.loaded.crashed ? html`<p class="note error">${s.loaded.error}</p>` : ""}
      ${
        s.crash
          ? html`<p class="note error">
            The engine crashed in the browser: ${s.crash}. On an OP-Z this reboots the unit.
            ${s.loaded?.crashed ? "The last good build keeps playing." : ""} Fix it and save; run
            <code>npm run opz -- sim</code> and <code>crashcheck</code>.
          </p>`
          : ""
      }
      ${
        s.benchError
          ? html`<p class="note error">
            The bench hit an error (${s.benchError.message}): not your engine.
            ${
              s.benchError.stopped
                ? "It kept happening, so the bench stopped reloading the engine: save a file or reload the page."
                : "The bench loaded the engine again with the current sound."
            }
          </p>`
          : ""
      }
      <div class="status">
        <span class="dot ${errors ? "red" : warnings ? "yellow" : "green"}"></span>
        ABI checks: ${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}
      </div>
      ${s.abiLog ? html`<pre class=${errors ? "error" : ""} aria-label="host log">${s.abiLog}</pre>` : ""}
      <div class="status">
        <span class="dot ${s.contract.length ? "yellow" : meter?.probes ? "green" : ""}"></span>
        engine contract:
        ${s.contract.length ? `${s.contract.length} problem${s.contract.length === 1 ? "" : "s"}` : meter?.probes ? "kept" : "play a few notes to check"}
      </div>
      ${
        s.contract.length
          ? html`<ul class="note warn" aria-label="engine contract">
            ${s.contract.map((m) => html`<li>${m}</li>`)}
          </ul>`
          : ""
      }
    `;
  }
}

customElements.define("wb-log", WbLog);

declare global {
  interface HTMLElementTagNameMap {
    "wb-log": WbLog;
  }
}
