import { css, html, LitElement } from "lit";
import { capabilityNote, preferredWay, type Way } from "../services/platform.ts";
import { loadConnectWay, saveConnectWay } from "../services/prefs.ts";
import { app } from "../state/app.ts";
import { StoreController } from "../state/store.ts";
import { base } from "../styles/shared.ts";
import "./oz-sheet.ts";

const WAYS: readonly Way[] = ["usb", "bluetooth"];

/**
 * The connection status dot (the navbar; tap it for the sheet) and the one connection sheet the shell holds: a
 * usb | bluetooth toggle (the way used last comes first), that way's steps and its connect button, the demo,
 * disconnect.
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
      /* usb | bluetooth: two of the OP-Z's keys, the lit one is the way shown */
      .toggle {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: var(--s1);
        max-width: 320px;
        margin-bottom: var(--s1);
      }
      .toggle button {
        min-height: var(--tap);
        padding: 0 var(--s3);
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink-2);
        font: inherit;
        font-stretch: 75%;
        font-weight: 700;
        font-size: var(--text-sm);
        cursor: pointer;
        transition:
          background var(--t-fast) var(--ease-out),
          border-color var(--t-fast) var(--ease-out),
          color var(--t-fast) var(--ease-out);
      }
      .toggle button:hover:not(:disabled) {
        border-color: var(--ink-3);
      }
      .toggle button[aria-selected="true"] {
        background: var(--key);
        border-color: var(--key);
        color: var(--key-ink);
      }
      .toggle button:disabled {
        cursor: default;
        opacity: 0.4;
      }
      .toggle button[aria-selected="true"]:disabled {
        opacity: 1;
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

  #choose(way: Way, focus = false) {
    this.way = way;
    saveConnectWay(way);
    if (focus) {
      void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLButtonElement>(`#way-${way}`)?.focus());
    }
  }

  /** Arrow keys move between the two ways, as in any tab list. */
  #toggleKey(event: KeyboardEvent) {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const to = event.key === "Home" ? 0 : event.key === "End" ? WAYS.length - 1 : null;
    if (step === 0 && to === null) return;
    event.preventDefault();
    const at = to ?? (WAYS.indexOf(this.way) + step + WAYS.length) % WAYS.length;
    this.#choose(WAYS[at], true);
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
        <div class="toggle" role="tablist" aria-label="connect over" @keydown=${this.#toggleKey}>
          ${WAYS.map(
            (w) => html`<button
              id="way-${w}"
              role="tab"
              aria-selected=${w === way}
              aria-controls="way-steps"
              tabindex=${w === way ? 0 : -1}
              ?disabled=${connecting && w !== way}
              @click=${() => this.#choose(w)}
            >
              ${w}
            </button>`,
          )}
        </div>
        <div class="way" id="way-steps" role="tabpanel" aria-labelledby="way-${way}">
          ${way === "usb" ? this.#usbSteps() : this.#bluetoothSteps()}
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
      <li>Close teenage engineering's OP-Z app to avoid conflicts.</li>
    </ol>`;
  }

  #bluetoothSteps() {
    return html`<ol>
      <li>Switch the OP-Z on normally (not in disk mode).</li>
      <li>Press the Bluetooth button under the OP-Z: its light flashes blue. Hold it to drop another device.</li>
      <li>Close teenage engineering's OP-Z app, then pick the OP-Z in the list.</li>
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
