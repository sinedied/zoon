import "@zoon/app/components/oz-logo.ts";
import { base } from "@zoon/app/styles/shared.ts";
import { css, html, LitElement, nothing } from "lit";
import { type ScreenStatus, store } from "../state/live.ts";
import "./views/oz-debug.ts";
import "./views/oz-faithful.ts";
import "./views/oz-pages.ts";

/**
 * Two variations of the active track's overview (every parameter at once, as TE's app shows it), each filling the
 * screen, then the raw view they are checked against (it scrolls).
 */
const CONCEPTS = [
  { key: "faithful", name: "faithful", hint: "TE's overview, zoon's names and engine column" },
  { key: "pages", name: "pages", hint: "every page a row, every encoder a column" },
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
 * The screen's shell, the viewport's height exactly: a slim bar (the wordmark, the concepts as tabs `?concept=`, the
 * link and its state, full screen), then the concept, which fills the rest. Full screen (the button or F) hides the
 * bar and asks the browser for full screen where it can (not on an iPhone). Esc, the browser's own exit or the corner
 * button leave it. Before a link: one panel to connect over USB, Bluetooth or to the demo.
 */
export class OzScreen extends LitElement {
  static properties = { concept: { state: true }, full: { type: Boolean, reflect: true } };
  declare concept: ConceptKey;
  declare full: boolean;
  private readonly onChange = () => this.requestUpdate();
  private readonly onPop = () => {
    this.concept = conceptFromUrl();
  };
  private readonly onFullscreen = () => {
    if (!document.fullscreenElement && this.full) this.full = false;
  };
  private readonly onKey = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    const t = e.composedPath()[0];
    if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (e.key === "f" || e.key === "F") this.toggleFull();
    else if (e.key === "Escape" && this.full && !document.fullscreenElement) this.setFull(false);
  };

  constructor() {
    super();
    this.concept = conceptFromUrl();
    this.full = false;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    store.addEventListener("change", this.onChange);
    addEventListener("popstate", this.onPop);
    addEventListener("keydown", this.onKey);
    document.addEventListener("fullscreenchange", this.onFullscreen);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    store.removeEventListener("change", this.onChange);
    removeEventListener("popstate", this.onPop);
    removeEventListener("keydown", this.onKey);
    document.removeEventListener("fullscreenchange", this.onFullscreen);
  }

  private setFull(on: boolean): void {
    this.full = on;
    const el = document.documentElement;
    if (on && !document.fullscreenElement && el.requestFullscreen) el.requestFullscreen().catch(() => {});
    if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }

  private toggleFull(): void {
    this.setFull(!this.full);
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
        height: 100dvh;
        overflow: hidden;
      }
      header {
        flex: none;
        display: flex;
        align-items: center;
        gap: var(--s3);
        height: 36px;
        padding: 0 max(var(--s3), env(safe-area-inset-right)) 0 max(var(--s3), env(safe-area-inset-left));
        margin-top: env(safe-area-inset-top);
        background: var(--bg);
        border-bottom: 1px solid var(--rule);
        box-sizing: border-box;
      }
      :host([full]) header {
        display: none;
      }
      :host([full]) {
        --head-end: 36px;
      }
      .tool {
        display: grid;
        place-items: center;
        flex: none;
        width: 28px;
        height: 28px;
        padding: 0;
        border: 0;
        border-radius: var(--radius-key);
        background: none;
        color: var(--ink-3);
        cursor: pointer;
      }
      .tool:hover,
      .tool:focus-visible {
        color: var(--ink);
        background: var(--surface-2);
      }
      .tool svg {
        width: 16px;
        height: 16px;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.6;
      }
      .exit {
        position: fixed;
        z-index: 3;
        top: max(6px, env(safe-area-inset-top));
        right: max(6px, env(safe-area-inset-right));
        opacity: 0.45;
      }
      .exit:hover,
      .exit:focus-visible {
        opacity: 1;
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
        height: 28px;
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
        overflow: auto;
      }
      main > * {
        flex: 1;
        min-height: 0;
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
      .disc-icon {
        display: none;
      }
      @media (max-width: 720px) {
        .brand .label,
        .link .text,
        .link .disc {
          display: none;
        }
        .link .disc-icon {
          display: grid;
        }
        nav button {
          padding: 0 var(--s2);
        }
        header {
          gap: var(--s2);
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
      <span class=${`dot ${dot}`} title=${text}></span>
      <span class="text">${text}</span>
      ${
        store.link
          ? html`<button class="btn quiet small disc" @click=${() => store.disconnect()}>disconnect</button>
              <button class="tool disc-icon" title="disconnect" aria-label="disconnect" @click=${() => store.disconnect()}>
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
              </button>`
          : nothing
      }
    </div>`;
  }

  private view() {
    switch (this.concept) {
      case "pages":
        return html`<oz-pages></oz-pages>`;
      case "raw":
        return html`<oz-debug></oz-debug>`;
      default:
        return html`<oz-faithful></oz-faithful>`;
    }
  }

  private fullIcon(out: boolean) {
    // four corners pointing out (enter) or in (leave)
    const d = out ? "M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" : "M6 2v4H2M14 6h-4V2M10 14v-4h4M2 10h4v4";
    return html`<svg viewBox="0 0 16 16" aria-hidden="true"><path d=${d} /></svg>`;
  }

  render() {
    const linked = store.link !== null || store.status === "opening";
    if (this.full) {
      return html`<button class="tool exit" title="leave full screen (F, Esc)" aria-label="leave full screen" @click=${() => this.setFull(false)}>
          ${this.fullIcon(false)}
        </button>
        <main>${linked ? this.view() : this.connectPanel()}</main>`;
    }
    return html`<header>
        <div class="brand"><oz-logo size="18"></oz-logo><span class="label">screen</span></div>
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
        <button class="tool" title="full screen (F)" aria-label="full screen" @click=${() => this.setFull(true)}>
          ${this.fullIcon(true)}
        </button>
      </header>
      <main>${linked ? this.view() : this.connectPanel()}</main>`;
  }
}

customElements.define("oz-screen", OzScreen);
