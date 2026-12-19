import { css, html, LitElement } from "lit";
import { COMMUNITY_URL } from "../services/community.ts";
import { loadDisclaimerAccepted, loadUnlocked, saveDisclaimerAccepted, saveUnlocked } from "../services/prefs.ts";
import { app, type Toast } from "../state/app.ts";
import { player } from "../state/player.ts";
import { StoreController } from "../state/store.ts";
import { base } from "../styles/shared.ts";
import { navIcons } from "./icons.ts";
import type { OzIntro } from "./oz-intro.ts";
import "./oz-connection.ts";
import "./oz-dock.ts";
import "./oz-player.ts";
import "./oz-intro.ts";
import "./oz-logo.ts";
import "./oz-sheet.ts";
import "./views/oz-about-view.ts";
import "./views/oz-device-view.ts";
import "./views/oz-engines-view.ts";
import "./views/oz-samples-view.ts";

type Route = { view: "device" | "engines" | "samples" | "about"; id?: string };

/** Where "take me out" goes: a search engine that doesn't track. */
const OUT_URL = "https://duckduckgo.com/";

function parseRoute(hash: string): Route {
  const [view, id] = hash.replace(/^#\/?/, "").split("/");
  if (view === "engines") return id ? { view, id: decodeURIComponent(id) } : { view };
  if (view === "about") return { view };
  if (view === "samples") return { view };
  return { view: "device" };
}

/** A toast's dot: the Dial Rule's colour for its tone. */
const TOAST_DOTS: Record<Toast["tone"], string> = { ok: "green", info: "blue", warn: "yellow", error: "red" };

const NAV: Array<{ view: Route["view"]; href: string; label: string }> = [
  { view: "device", href: "#/", label: "device" },
  { view: "engines", href: "#/engines", label: "engines" },
  { view: "samples", href: "#/samples", label: "samples" },
  { view: "about", href: "#/about", label: "about" },
];

/**
 * The shell. On a first visit: the intro alone, until "enter" is pressed, then the wordmark flies into the navbar.
 * Entered: the navbar (wordmark, device, engines, samples and about, the connection chip), the page, the dock at the
 * bottom, and once per browser the disclaimer.
 */
export class OzApp extends LitElement {
  static properties = {
    route: { state: true },
    unlocked: { state: true },
    intro: { state: true },
    flying: { state: true },
    disclaimer: { state: true },
  };
  declare route: Route;
  /** The intro was entered (now or on an earlier visit). */
  declare unlocked: boolean;
  /** The intro is on screen. */
  declare intro: boolean;
  /** The wordmark is on its way to the navbar: the navbar's own stays hidden until it lands. */
  declare flying: boolean;
  declare disclaimer: boolean;

  #state = new StoreController(this, app.store);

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
        min-height: var(--tap);
        color: inherit;
        text-decoration: none;
        -webkit-tap-highlight-color: transparent;
      }
      .flying .home oz-logo {
        visibility: hidden;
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
        -webkit-tap-highlight-color: transparent;
        transition: color var(--t-fast) var(--ease-out);
      }
      nav a:hover {
        color: var(--ink);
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
      nav .icon {
        display: none;
      }
      main {
        width: 100%;
        max-width: 1120px;
        margin: 0 auto;
        padding: var(--s5) var(--s4) calc(var(--s7) + var(--dock-h, 0px) + var(--player-h, 0px));
      }
      .toast {
        position: fixed;
        left: 50%;
        top: calc(68px + env(safe-area-inset-top));
        transform: translateX(-50%);
        z-index: 20;
        display: inline-flex;
        align-items: center;
        gap: var(--s2);
        max-width: calc(100vw - 32px);
        padding: var(--s3) var(--s4);
        border-radius: var(--radius-key);
        background: var(--key);
        color: var(--key-ink);
        font-size: var(--text-sm);
        font-weight: 600;
        box-shadow: 0 10px 30px -12px rgb(0 0 0 / 0.5);
        animation: pop var(--t-med) var(--ease-out);
      }
      .toast .dot {
        flex: none;
      }
      .toast button {
        flex: none;
        min-height: 28px;
        margin-left: var(--s2);
        padding: 0 var(--s3);
        border: 1px solid color-mix(in srgb, var(--key-ink) 45%, transparent);
        border-radius: var(--radius-key);
        background: transparent;
        color: var(--key-ink);
        font-stretch: 87.5%;
        font-weight: 600;
        font-size: var(--text-sm);
        cursor: pointer;
      }
      .toast button:hover {
        background: color-mix(in srgb, var(--key-ink) 14%, transparent);
      }
      @keyframes pop {
        from {
          opacity: 0;
          transform: translate(-50%, -8px);
        }
      }
      .shell {
        animation: in 520ms var(--ease-out) both;
      }
      .from-intro .shell {
        animation-delay: 260ms;
      }
      @keyframes in {
        from {
          opacity: 0;
        }
      }
      .disclaimer {
        display: grid;
        gap: var(--s4);
        max-width: 60ch;
      }
      .disclaimer p {
        color: var(--ink);
      }
      .disclaimer p:first-child {
        font-size: var(--text-md);
      }
      .disclaimer .note {
        font-size: inherit;
        max-width: none;
      }
      .disclaimer a {
        color: var(--ink);
        text-decoration: underline;
        text-decoration-thickness: 1px;
        text-underline-offset: 0.18em;
      }
      @media (min-width: 900px) {
        .bar {
          padding: 0 var(--s6);
          gap: var(--s6);
        }
        nav a {
          font-size: var(--text-md);
        }
        main {
          padding: var(--s6) var(--s6) calc(var(--s8) + var(--dock-h, 0px) + var(--player-h, 0px));
        }
      }
      /* four labels and the status just fit a phone: tighter gaps and tabs, the open one's bar following */
      @media (max-width: 419px) {
        .bar {
          gap: var(--s2);
        }
        nav {
          gap: 0;
        }
        nav a {
          padding: 0 6px;
        }
        nav a[aria-current="page"]::after {
          left: 6px;
          right: 6px;
        }
      }
      /* the labels don't fit: the tabs become icons, their labels left to screen readers and tooltips */
      @media (max-width: 369px) {
        .bar {
          gap: var(--s2);
        }
        nav a {
          justify-content: center;
          min-width: var(--tap);
        }
        nav .icon {
          display: block;
        }
        nav .text {
          position: absolute;
          width: 1px;
          height: 1px;
          overflow: hidden;
          clip-path: inset(50%);
          white-space: nowrap;
        }
      }
    `,
  ];

  constructor() {
    super();
    this.route = parseRoute(location.hash);
    this.unlocked = loadUnlocked();
    this.intro = !this.unlocked;
    this.flying = false;
    this.disclaimer = this.unlocked && !loadDisclaimerAccepted();
  }

  connectedCallback(): void {
    super.connectedCallback();
    addEventListener("hashchange", this.#onHash);
    void app.init();
  }

  disconnectedCallback(): void {
    removeEventListener("hashchange", this.#onHash);
    super.disconnectedCallback();
  }

  #onHash = () => {
    this.route = parseRoute(location.hash);
    if (this.route.view !== "engines") player.close();
    scrollTo({ top: 0 });
  };

  #enter = async () => {
    saveUnlocked();
    this.flying = true;
    this.unlocked = true;
    await this.updateComplete;
    const target = this.renderRoot.querySelector(".home oz-logo")?.getBoundingClientRect() ?? null;
    await this.renderRoot.querySelector<OzIntro>("oz-intro")?.leave(target);
    this.intro = false;
    this.flying = false;
    this.disclaimer = !loadDisclaimerAccepted();
  };

  #accept = () => {
    saveDisclaimerAccepted();
    this.disclaimer = false;
  };

  #onDockSize = (e: CustomEvent<number>) => {
    this.style.setProperty("--dock-h", `${Math.ceil(e.detail)}px`);
  };

  #onPlayerSize = (e: CustomEvent<number>) => {
    this.style.setProperty("--player-h", `${Math.ceil(e.detail)}px`);
  };

  #view() {
    if (this.route.view === "engines") return html`<oz-engines-view .engine=${this.route.id ?? ""}></oz-engines-view>`;
    if (this.route.view === "about") return html`<oz-about-view></oz-about-view>`;
    if (this.route.view === "samples") return html`<oz-samples-view></oz-samples-view>`;
    return html`<oz-device-view></oz-device-view>`;
  }

  /** The first time the community engines are turned on in this browser: what they are, before they are listed. */
  #communityNotice() {
    return html`<oz-sheet
      heading="community engines"
      .open=${this.#state.value.communityNotice}
      @close=${() => app.dismissCommunityNotice()}
    >
      <div class="disclaimer">
        <p>
          Community engines are made by other OP-Z users and shared through
          <a href=${COMMUNITY_URL} target="_blank" rel="noreferrer">zoon-community</a>.
        </p>
        <p>
          Each one passed zoon's automated checks (crash check, CPU budget, its own memory slot, its binary built from
          its source) and a review, and its author played it on an OP-Z. They are built and tested by their authors
          themselves: use them at your own risk.
        </p>
      </div>
      <button slot="actions" class="btn quiet" @click=${() => app.dismissCommunityNotice()}>cancel</button>
      <button slot="actions" class="btn primary" autofocus @click=${() => app.acceptCommunity()}>show them</button>
    </oz-sheet>`;
  }

  #disclaimer() {
    return html`<oz-sheet heading="before you start" .open=${this.disclaimer} .dismissible=${false}>
      <div class="disclaimer">
        <p>
          zoon is an independent, unofficial project. It isn't made, endorsed or supported by teenage engineering.
        </p>
        <p>
          It comes as is, with no warranty. You use it at your own risk: its author can't be held responsible for lost
          projects or samples, or for anything that happens to your OP-Z.
        </p>
        <p>
          <strong>
            Before changing anything, backup your projects and samples: switch the OP-Z on while holding
            track (content mode) and copy its disk to your computer.
          </strong>
        </p>
      </div>
      <a slot="actions" class="btn quiet" href=${OUT_URL} rel="noreferrer">take me out</a>
      <button slot="actions" class="btn primary" autofocus @click=${this.#accept}>I understand</button>
    </oz-sheet>`;
  }

  render() {
    // One template for both states, so entering keeps the same oz-intro, which then flies its wordmark.
    return html`${this.unlocked ? this.#shell() : null}${
      this.intro ? html`<oz-intro @enter=${this.#enter}></oz-intro>` : null
    }`;
  }

  #shell() {
    const toast = this.#state.value.toast;
    const current = this.route.view;
    return html`<div class="${this.flying ? "flying" : ""} ${this.intro ? "from-intro" : ""}">
      <header class="top">
        <div class="bar">
          <a class="home" href="#/" aria-label="zoon home"><oz-logo size="22"></oz-logo></a>
          <nav aria-label="sections">
            ${NAV.map(
              (n) =>
                html`<a href=${n.href} title=${n.label} aria-current=${n.view === current ? "page" : "false"}
                  >${navIcons[n.view]}<span class="text">${n.label}</span></a
                >`,
            )}
          </nav>
          <oz-connection></oz-connection>
        </div>
      </header>
      <div class="shell">
        <main>${this.#view()}</main>
      </div>
      <oz-player @player-size=${this.#onPlayerSize}></oz-player>
      <oz-dock .changes=${current === "device"} @dock-size=${this.#onDockSize}></oz-dock>
      <oz-connection sheet></oz-connection>
      ${this.#disclaimer()} ${this.#communityNotice()}
      ${
        toast
          ? html`<div class="toast" role="status">
              <span class="dot ${TOAST_DOTS[toast.tone]}"></span>${toast.text}
              ${
                toast.action
                  ? html`<button
                      @click=${() => {
                        app.dismissToast();
                        toast.action!.run();
                      }}
                    >
                      ${toast.action.label}
                    </button>`
                  : null
              }
            </div>`
          : null
      }
    </div>`;
  }
}

customElements.define("oz-app", OzApp);
