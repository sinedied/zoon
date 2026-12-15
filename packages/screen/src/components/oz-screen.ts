import "@zoon/app/components/oz-logo.ts";
import { base } from "@zoon/app/styles/shared.ts";
import { css, html, LitElement, nothing } from "lit";
import { type ScreenStatus, store } from "../state/live.ts";
import "./views/oz-debug.ts";
import "./views/oz-faithful.ts";
import "./views/oz-dashboard.ts";
import "./views/oz-twin.ts";
import "./views/oz-stage.ts";

/** The four concepts, then the raw view every concept is checked against. */
const CONCEPTS = [
  { key: "faithful", name: "faithful", hint: "one screen, following the device as TE's app does" },
  { key: "dashboard", name: "dashboard", hint: "every track at once" },
  { key: "twin", name: "twin", hint: "the OP-Z drawn, its screen above it" },
  { key: "stage", name: "stage", hint: "huge, for across the room" },
  { key: "raw", name: "raw", hint: "every byte, the frames: the debug view" },
] as const;
type ConceptKey = (typeof CONCEPTS)[number]["key"];

function conceptFromUrl(): ConceptKey {
  const c = new URLSearchParams(location.search).get("concept");
  return CONCEPTS.some((x) => x.key === c) ? (c as ConceptKey) : "faithful";
}

const STATUS: Record<ScreenStatus, string> = {
  idle: "not connected",
  opening: "opening the link",
  connecting: "saying hello",
  waiting: "waiting for the OP-Z to end its last session",
  loading: "reading the project",
  live: "live",
  closed: "closed",
  error: "stopped",
};

/**
 * The screen's shell: the wordmark, the concepts as tabs (`?concept=`), the link and its state, then the concept.
 * Before a link: one panel to connect over USB, Bluetooth or to the demo.
 */
export class OzScreen extends LitElement {
  static properties = { concept: { state: true } };
  declare concept: ConceptKey;
  private readonly onChange = () => this.requestUpdate();
  private readonly onPop = () => {
    this.concept = conceptFromUrl();
  };

  constructor() {
    super();
    this.concept = conceptFromUrl();
  }

  override connectedCallback(): void {
    super.connectedCallback();
    store.addEventListener("change", this.onChange);
    addEventListener("popstate", this.onPop);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    store.removeEventListener("change", this.onChange);
    removeEventListener("popstate", this.onPop);
  }

  private pick(key: ConceptKey): void {
    this.concept = key;
    const url = new URL(location.href);
    url.searchParams.set("concept", key);
    history.pushState(null, "", url);
  }

  static styles = [
    base,
    css`
      :host {
        display: flex;
        flex-direction: column;
        min-height: 100dvh;
      }
      header {
        position: sticky;
        top: 0;
        z-index: 2;
        display: flex;
        align-items: center;
        gap: var(--s4);
        padding: var(--s2) var(--s4);
        padding-top: max(var(--s2), env(safe-area-inset-top));
        background: var(--bg);
        border-bottom: 1px solid var(--rule);
      }
      .brand {
        display: flex;
        align-items: baseline;
        gap: var(--s2);
        flex: none;
      }
      .brand .label {
        font-size: var(--text-sm);
      }
      nav {
        display: flex;
        gap: 2px;
        overflow-x: auto;
        scrollbar-width: none;
        flex: 1;
        min-width: 0;
      }
      nav button {
        flex: none;
        height: 36px;
        padding: 0 var(--s3);
        border: 0;
        border-radius: var(--radius-key);
        background: none;
        cursor: pointer;
        font-stretch: 87.5%;
        font-weight: 600;
        color: var(--ink-3);
      }
      nav button:hover {
        color: var(--ink);
      }
      nav button[aria-current="page"] {
        background: var(--key);
        color: var(--key-ink);
      }
      nav button.raw {
        margin-left: var(--s2);
      }
      .link {
        display: flex;
        align-items: center;
        gap: var(--s2);
        flex: none;
        font-stretch: 87.5%;
        color: var(--ink-2);
        font-size: var(--text-sm);
      }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: var(--radius-round);
        background: var(--key-off);
        flex: none;
      }
      .dot.live {
        background: var(--green-fill);
      }
      .dot.busy {
        background: var(--blue-fill);
        animation: blink 0.9s steps(2, jump-none) infinite;
      }
      .dot.error {
        background: var(--red-fill);
      }
      @keyframes blink {
        50% {
          opacity: 0.25;
        }
      }
      main {
        flex: 1;
        display: flex;
        flex-direction: column;
        min-height: 0;
      }
      main > * {
        flex: 1;
      }
      .connect {
        flex: 1;
        display: grid;
        place-content: center;
        gap: var(--s5);
        padding: var(--s6) var(--s4);
        max-width: 34rem;
        margin: 0 auto;
      }
      .connect h1 {
        font-size: var(--text-3xl);
      }
      .connect p {
        color: var(--ink-2);
        max-width: 60ch;
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s2);
      }
      .error {
        color: var(--red);
      }
      .hint {
        font-size: var(--text-sm);
        color: var(--ink-3);
      }
      @media (max-width: 720px) {
        header {
          flex-wrap: wrap;
          row-gap: var(--s1);
        }
        nav {
          order: 3;
          flex-basis: 100%;
        }
        .link {
          margin-left: auto;
        }
      }
    `,
  ];

  private connectPanel() {
    return html`<section class="connect" aria-labelledby="connect-title">
      <h1 id="connect-title">the OP-Z's screen, away from it</h1>
      <p>
        Follows your OP-Z live: what it plays, every parameter named as its engine means it, zoon's engines included.
        It only reads.
      </p>
      <div class="actions">
        <button class="btn primary" @click=${() => store.connectUsb()}>connect over usb</button>
        <button class="btn" @click=${() => store.connectBluetooth()}>bluetooth</button>
        <button class="btn quiet" @click=${() => store.connectDemo()}>try the demo</button>
      </div>
      ${store.error ? html`<p class="error" role="alert">${store.error}</p>` : nothing}
      <p class="hint">
        One screen at a time: close teenage engineering's OP-Z app and zoon's other tabs first. Bluetooth: press the
        OP-Z's Bluetooth button (its light flashes blue).
      </p>
    </section>`;
  }

  private linkStatus() {
    const s = store.status;
    const m = store.model;
    const dot = s === "live" ? "live" : s === "error" ? "error" : s === "idle" ? "" : "busy";
    let text = STATUS[s];
    if (s === "loading" && m.transferParts) text = `reading the project (${m.transferParts} parts)`;
    if (s === "live" && store.link) {
      text = `${store.link.kind === "demo" ? "demo" : store.link.kind} · ${m.identity ? `OS ${m.identity.firmware}` : "live"}`;
    }
    return html`<div class="link" role="status">
      <span class=${`dot ${dot}`}></span>
      <span>${text}</span>
      ${store.link ? html`<button class="btn quiet small" @click=${() => store.disconnect()}>disconnect</button>` : nothing}
    </div>`;
  }

  private view() {
    switch (this.concept) {
      case "dashboard":
        return html`<oz-dashboard></oz-dashboard>`;
      case "twin":
        return html`<oz-twin></oz-twin>`;
      case "stage":
        return html`<oz-stage></oz-stage>`;
      case "raw":
        return html`<oz-debug></oz-debug>`;
      default:
        return html`<oz-faithful></oz-faithful>`;
    }
  }

  render() {
    const linked = store.link !== null || store.status === "opening";
    return html`<header>
        <div class="brand"><oz-logo size="22"></oz-logo><span class="label">screen</span></div>
        <nav aria-label="concepts">
          ${CONCEPTS.map(
            (c) =>
              html`<button
                class=${c.key}
                title=${c.hint}
                aria-current=${c.key === this.concept ? "page" : "false"}
                @click=${() => this.pick(c.key)}
              >
                ${c.name}
              </button>`,
          )}
        </nav>
        ${this.linkStatus()}
      </header>
      <main>${linked ? this.view() : this.connectPanel()}</main>`;
  }
}

customElements.define("oz-screen", OzScreen);
