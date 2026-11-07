import { css, html, LitElement } from "lit";
import { capabilityNote } from "../services/platform.ts";
import { app } from "../state/app.ts";
import { StoreController } from "../state/store.ts";
import { base } from "../styles/shared.ts";
import "./oz-sheet.ts";

/**
 * The connection chip (top bar on phones, rail on wide screens) and the one connection sheet the shell holds:
 * connect over USB, try the demo, disconnect.
 */
export class OzConnection extends LitElement {
  static properties = { sheet: { type: Boolean } };
  /** Render the sheet instead of the chip (the shell renders exactly one). */
  declare sheet: boolean;

  #state = new StoreController(this, app.store);

  static styles = [
    base,
    css`
      :host {
        display: inline-flex;
      }
      .chip {
        display: inline-flex;
        align-items: center;
        gap: var(--s2);
        min-height: 36px;
        padding: 0 var(--s3);
        border: 1px solid var(--rule);
        border-radius: var(--radius-round);
        background: var(--surface);
        cursor: pointer;
        font-stretch: 87.5%;
        font-weight: 600;
        font-size: var(--text-sm);
        text-transform: lowercase;
        white-space: nowrap;
        max-width: 60vw;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .chip:hover {
        border-color: var(--ink-3);
      }
      .connecting .dot {
        animation: blink 0.9s steps(2, jump-none) infinite;
      }
      .ways {
        display: grid;
        gap: var(--s5);
      }
      .way {
        display: grid;
        gap: var(--s3);
      }
      .way h3 {
        font-size: var(--text-md);
      }
      ol {
        margin: 0;
        padding: 0;
        list-style: none;
        counter-reset: n;
        display: grid;
        gap: var(--s2);
      }
      ol li {
        counter-increment: n;
        display: grid;
        grid-template-columns: 22px 1fr;
        font-size: var(--text-sm);
        color: var(--ink-2);
      }
      ol li::before {
        content: counter(n);
        font-weight: 700;
        color: var(--ink);
      }
      .row {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s2);
      }
      dl {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: var(--s2) var(--s4);
        margin: 0;
      }
      dt {
        font-stretch: 75%;
        font-weight: 600;
        font-size: var(--text-xs);
        color: var(--ink-3);
        text-transform: lowercase;
        align-self: center;
      }
      dd {
        margin: 0;
      }
      @keyframes blink {
        50% {
          opacity: 0.3;
        }
      }
    `,
  ];

  constructor() {
    super();
    this.sheet = false;
  }

  #label(): { text: string; tone: string } {
    const c = this.#state.value.connection;
    if (c.status === "on") return { text: c.via === "demo" ? "demo op-z" : "op-z · usb", tone: "green" };
    if (c.status === "connecting") return { text: "connecting…", tone: "yellow" };
    if (c.status === "error") return { text: "not connected", tone: "red" };
    return { text: "connect", tone: "" };
  }

  async #usb() {
    await app.connectUsb();
    if (app.state.connection.status === "on") app.closeConnect();
  }

  async #demo() {
    await app.connectDemo();
    app.closeConnect();
  }

  render() {
    const s = this.#state.value;
    const c = s.connection;
    const label = this.#label();
    const note = capabilityNote(s.caps);
    if (!this.sheet) {
      return html`<button
        class="chip ${c.status}"
        @click=${() => app.openConnect()}
        aria-haspopup="dialog"
        aria-label="connection: ${label.text}"
      >
        <span class="dot ${label.tone}" aria-hidden="true"></span>${label.text}
      </button>`;
    }
    return html`<oz-sheet
      .open=${s.connectOpen}
      heading=${c.status === "on" ? "connected" : "connect your op-z"}
      @close=${() => app.closeConnect()}
    >
      ${c.status === "on" ? this.#connected() : this.#ways(note)}
    </oz-sheet>`;
  }

  #ways(note: string | null) {
    const s = this.#state.value;
    const c = s.connection;
    return html`<div class="ways">
      <section class="way">
        <h3>over usb</h3>
        <ol>
          <li>Switch the OP-Z on normally (not in disk mode).</li>
          <li>Plug it in with a USB-C data cable.</li>
          <li>Close teenage engineering's OP-Z app: two apps at once break both.</li>
        </ol>
        ${c.status === "error" && c.via === "usb" ? html`<p class="note error" role="alert">${c.error}</p>` : null}
        ${note ? html`<p class="note warn">${note}</p>` : null}
        <div class="row">
          <button class="btn primary" ?disabled=${!s.caps.midi || c.status === "connecting"} @click=${this.#usb}>
            ${c.status === "connecting" && c.via === "usb" ? "connecting…" : "connect over usb"}
          </button>
        </div>
      </section>
      <hr class="rule" />
      <section class="way">
        <h3>no op-z at hand?</h3>
        <p class="note">
          The demo OP-Z runs inside this page. Back up, restore and change sounds without touching a real device.
        </p>
        <div class="row">
          <button class="btn" @click=${this.#demo}>try the demo op-z</button>
        </div>
      </section>
    </div>`;
  }

  #connected() {
    const s = this.#state.value;
    const d = s.device;
    return html`<div class="ways">
      <dl>
        <dt>device</dt>
        <dd>${s.connection.name}</dd>
        <dt>link</dt>
        <dd>${s.connection.via === "demo" ? "simulated in this page" : "usb midi"}</dd>
        <dt>open project</dt>
        <dd>${d?.active ? `project ${d.active.project} · pattern ${d.active.pattern}` : "unknown"}</dd>
        <dt>plugs</dt>
        <dd>${d ? `${d.settings.plugsFile.plugs.length} registered` : "—"}</dd>
      </dl>
      <div class="row">
        <button class="btn" ?disabled=${app.busy} @click=${() => app.readDevice()}>read again</button>
        <button
          class="btn quiet"
          ?disabled=${app.busy}
          @click=${async () => {
            await app.disconnect();
            app.closeConnect();
          }}
        >
          disconnect
        </button>
      </div>
    </div>`;
  }
}

customElements.define("oz-connection", OzConnection);
