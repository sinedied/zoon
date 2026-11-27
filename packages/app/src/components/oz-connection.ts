import { css, html, LitElement } from "lit";
import { capabilityNote, preferredWay, type Way } from "../services/platform.ts";
import { loadConnectWay, saveConnectWay } from "../services/prefs.ts";
import { app } from "../state/app.ts";
import { StoreController } from "../state/store.ts";
import { base } from "../styles/shared.ts";
import "./oz-sheet.ts";

/**
 * The connection status dot (the navbar; tap it for the sheet) and the one connection sheet the shell holds: a
 * usb / bluetooth switch (on the way used last), that way's steps and its connect button, the demo, disconnect.
 */
export class OzConnection extends LitElement {
  static properties = { sheet: { type: Boolean }, way: { state: true } };
  /** Render the sheet instead of the status dot (the shell renders exactly one). */
  declare sheet: boolean;
  /** The way the sheet shows. */
  declare way: Way;

  #state = new StoreController(this, app.store);

  static styles = [
    base,
    css`
      :host {
        display: inline-flex;
      }
      /* the status: a dot in a 44px target */
      .status {
        display: grid;
        place-items: center;
        width: var(--tap);
        height: var(--tap);
        margin-right: calc(-1 * var(--s3));
        padding: 0;
        border: 0;
        border-radius: 50%;
        background: none;
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
        transition: background var(--t-fast) var(--ease-out);
      }
      .status:hover {
        background: var(--surface-2);
      }
      .status .dot {
        width: 10px;
        height: 10px;
      }
      /* away: a hollow ring */
      .status .dot.off {
        background: transparent;
        box-shadow: inset 0 0 0 1.5px var(--ink-3);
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
      /* usb ◯ bluetooth: the backup strip's switch, a word on each side, the way in use in ink */
      .switch {
        align-self: start;
      }
      .switch span {
        color: var(--ink-3);
        transition: color var(--t-fast) var(--ease-out);
      }
      .switch span.on {
        color: var(--ink);
      }
      /* a tip for either way: a quiet fill, not a caution */
      .tip {
        margin: 0;
        max-width: 62ch;
        padding: var(--s3) var(--s4);
        border-radius: var(--radius-key);
        background: var(--surface-2);
        font-size: var(--text-sm);
        color: var(--ink-2);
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
    this.way = preferredWay(app.state.caps, loadConnectWay());
  }

  #label(): { text: string; tone: string } {
    const c = this.#state.value.connection;
    if (c.status === "on") return { text: c.via === "demo" ? "demo op-z" : `op-z over ${c.via}`, tone: "green" };
    if (c.status === "connecting") return { text: "connecting…", tone: "yellow" };
    if (c.status === "error") return { text: "not connected", tone: "red" };
    return { text: "not connected", tone: "off" };
  }

  #choose(way: Way) {
    this.way = way;
    saveConnectWay(way);
  }

  async #connect() {
    saveConnectWay(this.way);
    if (this.way === "usb") await app.connectUsb();
    else await app.connectBluetooth();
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
    if (!this.sheet) {
      return html`<button
        class="status ${c.status}"
        @click=${() => app.openConnect()}
        aria-haspopup="dialog"
        aria-label="connection: ${label.text}"
        title=${label.text}
      >
        <span class="dot ${label.tone}" aria-hidden="true"></span>
      </button>`;
    }
    return html`<oz-sheet
      .open=${s.connectOpen}
      heading=${c.status === "on" ? "connected" : "connect your op-z"}
      @close=${() => app.closeConnect()}
    >
      ${c.status === "on" ? this.#connected() : this.#ways()}
    </oz-sheet>`;
  }

  #ways() {
    const s = this.#state.value;
    const c = s.connection;
    const way = this.way;
    const note = capabilityNote(s.caps, way);
    const connecting = c.status === "connecting";
    const usable = way === "usb" ? s.caps.midi : s.caps.bluetooth;
    return html`<div class="ways">
      <section class="way">
        <label class="switch">
          <span class=${way === "usb" ? "on" : ""} aria-hidden="true">usb</span
          ><input
            type="checkbox"
            role="switch"
            aria-label="bluetooth"
            .checked=${way === "bluetooth"}
            ?disabled=${connecting}
            @change=${(e: Event) => this.#choose((e.target as HTMLInputElement).checked ? "bluetooth" : "usb")}
          /><span class=${way === "bluetooth" ? "on" : ""} aria-hidden="true">bluetooth</span>
        </label>
        <div class="way">
          ${way === "usb" ? this.#usbSteps() : this.#bluetoothSteps()}
          <p class="tip">Close teenage engineering's OP-Z app first, to avoid conflicts.</p>
          ${c.status === "error" && c.via === way ? html`<p class="note error" role="alert">${c.error}</p>` : null}
          ${note ? html`<p class="note warn">${note}</p>` : null}
          <div class="row">
            <button class="btn primary" ?disabled=${!usable || connecting} @click=${this.#connect}>
              ${connecting && c.via === way ? "connecting…" : `connect over ${way}`}
            </button>
          </div>
        </div>
      </section>
      <hr class="rule" />
      <section class="way">
        <h3>no op-z at hand?</h3>
        <div class="row"><button class="btn" ?disabled=${connecting} @click=${this.#demo}>try the demo op-z</button></div>
      </section>
    </div>`;
  }

  #usbSteps() {
    return html`<ol>
      <li>Switch the OP-Z on normally (not in disk mode).</li>
      <li>Plug it in with a USB-C data cable.</li>
    </ol>`;
  }

  #bluetoothSteps() {
    return html`<ol>
      <li>Switch the OP-Z on normally (not in disk mode).</li>
      <li>Press the Bluetooth button under the OP-Z, so its light flashes blue.</li>
      <li>Connect, then pick the OP-Z in the list.</li>
    </ol>`;
  }

  #connected() {
    const s = this.#state.value;
    return html`<div class="ways">
      <dl>
        <dt>device</dt>
        <dd>${s.connection.name}</dd>
        <dt>link</dt>
        <dd>${s.connection.via === "demo" ? "simulated" : `${s.connection.via} midi`}</dd>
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
