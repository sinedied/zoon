import "@zoon/app/components/oz-logo.ts";
import { StoreController } from "@zoon/app/state/store.ts";
import { base } from "@zoon/app/styles/shared.ts";
import { css, html, LitElement, nothing } from "lit";
import { engines } from "../engines.ts";
import { type LinkState, run } from "../run.ts";
import "./rec-dump.ts";
import "./rec-engines.ts";

type Tool = "dump" | "engines";

/** The engines tab is local only for now: the dev server and local builds, never the published page (built in CI). */
export const ENGINES_TOOL = __APP_DEV__;

const toolOf = (hash: string): Tool => (ENGINES_TOOL && hash === "#engines" ? "engines" : "dump");

const LINK_LABEL: Record<LinkState, string> = {
  away: "not connected",
  connecting: "connecting",
  connected: "reading",
  error: "stopped",
};

/** The shell: the app's navbar (the wordmark back to the app, the tools as tabs, the console's dot), then the tool. */
export class RecApp extends LitElement {
  #state = new StoreController(this, run);
  #engines = new StoreController(this, engines);
  #tool: Tool = toolOf(location.hash);
  #onHash = () => {
    this.#tool = toolOf(location.hash);
    this.requestUpdate();
  };

  connectedCallback(): void {
    super.connectedCallback();
    addEventListener("hashchange", this.#onHash);
  }

  disconnectedCallback(): void {
    removeEventListener("hashchange", this.#onHash);
    super.disconnectedCallback();
  }

  static styles = [
    base,
    css`
      :host {
        display: block;
        min-height: 100dvh;
      }
      .top {
        position: sticky;
        top: 0;
        z-index: 5;
        background: var(--bg);
        border-bottom: 1px solid var(--rule);
        padding-top: env(safe-area-inset-top);
      }
      .bar {
        display: flex;
        align-items: center;
        gap: var(--s4);
        max-width: 1120px;
        margin: 0 auto;
        padding: 0 var(--s4);
        min-height: 56px;
      }
      .home {
        display: inline-flex;
        align-items: center;
        gap: var(--s3);
        min-height: var(--tap);
        color: inherit;
        text-decoration: none;
        -webkit-tap-highlight-color: transparent;
      }
      .home .label {
        padding-left: var(--s3);
        border-left: 1px solid var(--rule);
        font-size: var(--text-sm);
        letter-spacing: 0.02em;
        line-height: 22px;
      }
      nav {
        display: flex;
        align-self: stretch;
        gap: var(--s1);
        margin-right: auto;
      }
      nav a {
        position: relative;
        display: inline-flex;
        align-items: center;
        padding: 0 var(--s2);
        color: var(--ink-3);
        text-decoration: none;
        font-stretch: 87.5%;
        font-weight: 600;
        font-size: var(--text-sm);
        letter-spacing: 0.01em;
      }
      nav a[aria-current="page"] {
        color: var(--ink);
      }
      nav a[aria-current="page"]::after {
        content: "";
        position: absolute;
        left: var(--s2);
        right: var(--s2);
        bottom: -1px;
        height: 2px;
        background: var(--ink);
      }
      .status {
        display: grid;
        place-items: center;
        width: var(--tap);
        height: var(--tap);
        margin-right: calc(-1 * var(--s3));
      }
      .status i {
        width: 10px;
        height: 10px;
        border-radius: 50%;
        border: 1.5px solid var(--ink-3);
      }
      .status[data-s="connecting"] i {
        border: 0;
        background: var(--yellow-fill);
        animation: blink 0.9s steps(2, jump-none) infinite;
      }
      .status[data-s="connected"] i {
        border: 0;
        background: var(--green-fill);
      }
      .status[data-s="error"] i {
        border: 0;
        background: var(--red-fill);
      }
      @keyframes blink {
        50% {
          opacity: 0.35;
        }
      }
      main {
        max-width: 1120px;
        margin: 0 auto;
        padding: var(--s5) var(--s4) var(--s8);
      }
      @media (min-width: 900px) {
        .bar {
          padding: 0 var(--s6);
          gap: var(--s6);
        }
        main {
          padding: var(--s7) var(--s6) var(--s8);
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .status i {
          animation: none !important;
        }
      }
    `,
  ];

  render() {
    const tool = this.#tool;
    const link = tool === "engines" ? this.#engines.value.link : this.#state.value.link;
    const label = `${tool === "engines" && this.#engines.value.busy === "stage" ? "normal mode" : "update mode"}: ${LINK_LABEL[link]}`;
    const current = (t: Tool) => (t === tool ? "page" : undefined);
    return html`<header class="top">
        <div class="bar">
          <a class="home" href="../" title="zoon, the app" aria-label="zoon, the app">
            <oz-logo size="22"></oz-logo><span class="label" aria-hidden="true">recovery</span>
          </a>
          <nav aria-label="tools">
            <a href="#" aria-current=${current("dump") ?? nothing}>full dump</a
            >${ENGINES_TOOL ? html`<a href="#engines" aria-current=${current("engines") ?? nothing}>engines</a>` : nothing}
          </nav>
          <span class="status" data-s=${link} role="status" title=${label} aria-label=${label}><i></i></span>
        </div>
      </header>
      <main>${tool === "engines" ? html`<rec-engines></rec-engines>` : html`<rec-dump></rec-dump>`}</main>`;
  }
}

customElements.define("rec-app", RecApp);
