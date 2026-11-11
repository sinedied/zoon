import { css, html, LitElement, type TemplateResult } from "lit";
import { app } from "../state/app.ts";
import { StoreController } from "../state/store.ts";
import { base } from "../styles/shared.ts";
import "./oz-logo.ts";
import "./oz-connection.ts";
import "./views/oz-backups-view.ts";
import "./views/oz-backup-detail.ts";
import "./views/oz-sounds-view.ts";
import "./views/oz-engines-view.ts";
import "./views/oz-device-view.ts";
import "./views/oz-about-view.ts";

type Route = { view: "backups" | "backup" | "sounds" | "engines" | "device" | "about"; id?: string };

function parseRoute(hash: string): Route {
  const [view, id] = hash.replace(/^#\/?/, "").split("/");
  if (view === "backups" && id) return { view: "backup", id: decodeURIComponent(id) };
  if (view === "engines") return id ? { view, id: decodeURIComponent(id) } : { view };
  if (view === "sounds" || view === "device" || view === "about") return { view };
  return { view: "backups" };
}

const NAV: Array<{ view: Route["view"]; label: string; icon: TemplateResult }> = [
  {
    view: "backups",
    label: "backups",
    icon: html`<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2" /><path d="M12 8v7m-3-3l3 3 3-3" /></svg>`,
  },
  {
    view: "sounds",
    label: "sounds",
    icon: html`<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="18" height="12" rx="2" /><path d="M8 6v7m4-7v7m4-7v7" /></svg>`,
  },
  {
    view: "engines",
    label: "engines",
    icon: html`<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="3" /><path d="M3.5 12H9m6 0h5.5" /></svg>`,
  },
  {
    view: "device",
    label: "device",
    icon: html`<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="7" width="20" height="10" rx="2" /><circle cx="7" cy="12" r="2" /><path d="M12 12h6" /></svg>`,
  },
  {
    view: "about",
    label: "about",
    icon: html`<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7.5v.5" /></svg>`,
  },
];

export class OzApp extends LitElement {
  static properties = { route: { state: true } };
  declare route: Route;

  #state = new StoreController(this, app.store);

  static styles = [
    base,
    css`
      :host {
        display: block;
        min-height: 100dvh;
      }
      .frame {
        display: grid;
        grid-template-rows: auto 1fr auto;
        grid-template-areas: "top" "main" "nav";
        min-height: 100dvh;
      }
      .top {
        grid-area: top;
        position: sticky;
        top: 0;
        z-index: 5;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--s3);
        padding: calc(var(--s3) + env(safe-area-inset-top)) var(--s4) var(--s3);
        background: color-mix(in srgb, var(--bg) 88%, transparent);
        backdrop-filter: blur(10px);
        border-bottom: 1px solid var(--rule);
      }
      .top a {
        color: inherit;
        text-decoration: none;
        display: inline-flex;
        min-height: var(--tap);
        align-items: center;
      }
      main {
        grid-area: main;
        padding: var(--s5) var(--s4) var(--s7);
        width: 100%;
        max-width: 1120px;
        margin: 0 auto;
      }
      nav {
        grid-area: nav;
        position: sticky;
        bottom: 0;
        z-index: 5;
        display: grid;
        grid-template-columns: repeat(5, 1fr);
        background: var(--surface);
        border-top: 1px solid var(--rule);
        padding-bottom: env(safe-area-inset-bottom);
      }
      nav a {
        display: grid;
        justify-items: center;
        gap: 2px;
        padding: var(--s2) 0 var(--s2);
        min-height: 56px;
        color: var(--ink-3);
        text-decoration: none;
        font-stretch: 75%;
        font-weight: 600;
        font-size: var(--text-xs);
        letter-spacing: 0.03em;
        position: relative;
        -webkit-tap-highlight-color: transparent;
      }
      nav a[aria-current="page"] {
        color: var(--ink);
      }
      nav a[aria-current="page"]::before {
        content: "";
        position: absolute;
        top: -1px;
        left: 30%;
        right: 30%;
        height: 2px;
        background: var(--ink);
      }
      nav svg {
        width: 24px;
        height: 24px;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.5;
        stroke-linecap: round;
        stroke-linejoin: round;
      }
      .rail-logo,
      .rail-conn {
        display: none;
      }
      .toast {
        position: fixed;
        left: 50%;
        top: calc(72px + env(safe-area-inset-top));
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
      @keyframes pop {
        from {
          opacity: 0;
          transform: translate(-50%, -8px);
        }
      }

      @media (min-width: 900px) {
        .frame {
          grid-template-columns: 208px 1fr;
          grid-template-rows: 1fr;
          grid-template-areas: "nav main";
        }
        .top {
          display: none;
        }
        nav {
          position: sticky;
          top: 0;
          bottom: auto;
          height: 100dvh;
          display: flex;
          flex-direction: column;
          align-items: stretch;
          gap: 2px;
          padding: var(--s5) var(--s3);
          border-top: 0;
          border-right: 1px solid var(--rule);
          background: var(--bg);
        }
        .rail-logo {
          display: flex;
          padding: 0 var(--s3) var(--s5);
          color: inherit;
          text-decoration: none;
        }
        .rail-conn {
          display: flex;
          margin-top: auto;
          padding: 0 var(--s2);
        }
        nav a {
          display: flex;
          align-items: center;
          gap: var(--s3);
          min-height: var(--tap);
          padding: 0 var(--s3);
          border-radius: var(--radius-key);
          font-size: var(--text-sm);
          font-stretch: 87.5%;
        }
        nav a:hover {
          background: var(--surface-2);
          color: var(--ink);
        }
        nav a[aria-current="page"] {
          background: var(--surface);
          box-shadow: inset 0 0 0 1px var(--rule);
        }
        nav a[aria-current="page"]::before {
          display: none;
        }
        nav svg {
          width: 20px;
          height: 20px;
        }
        main {
          padding: var(--s7) var(--s6) var(--s8);
        }
        .toast {
          top: auto;
          left: auto;
          bottom: var(--s5);
          right: var(--s5);
          transform: none;
          animation-name: rise;
        }
        @keyframes rise {
          from {
            opacity: 0;
            transform: translateY(8px);
          }
        }
      }
    `,
  ];

  constructor() {
    super();
    this.route = parseRoute(location.hash);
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
    scrollTo({ top: 0 });
  };

  #view() {
    switch (this.route.view) {
      case "backup":
        return html`<oz-backup-detail .backupId=${this.route.id ?? ""}></oz-backup-detail>`;
      case "sounds":
        return html`<oz-sounds-view></oz-sounds-view>`;
      case "engines":
        return html`<oz-engines-view .engine=${this.route.id ?? ""}></oz-engines-view>`;
      case "device":
        return html`<oz-device-view></oz-device-view>`;
      case "about":
        return html`<oz-about-view></oz-about-view>`;
      default:
        return html`<oz-backups-view></oz-backups-view>`;
    }
  }

  render() {
    const current = this.route.view === "backup" ? "backups" : this.route.view;
    const toast = this.#state.value.toast;
    return html`<div class="frame">
      <header class="top">
        <a href="#/backups"><oz-logo size="24"></oz-logo></a>
        <oz-connection></oz-connection>
      </header>
      <main>${this.#view()}</main>
      <nav aria-label="sections">
        <a class="rail-logo" href="#/backups" aria-label="op-zoo home"><oz-logo size="28"></oz-logo></a>
        ${NAV.map(
          (n) =>
            html`<a href="#/${n.view}" aria-current=${n.view === current ? "page" : "false"}>${n.icon}<span>${n.label}</span></a>`,
        )}
        <div class="rail-conn"><oz-connection></oz-connection></div>
      </nav>
      <oz-connection sheet></oz-connection>
      ${
        toast
          ? html`<div class="toast" role="status"><span class="dot ${toast.tone === "ok" ? "green" : toast.tone === "error" ? "red" : "blue"}"></span>${toast.text}</div>`
          : null
      }
    </div>`;
  }
}

customElements.define("oz-app", OzApp);
