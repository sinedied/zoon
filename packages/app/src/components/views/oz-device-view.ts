import type { Backup, DeviceSettings, DiskDir, DiskRestorePlan } from "@op-zoo/core";
import { css, html, LitElement } from "lit";
import { takeBaseline } from "../../flows/baseline.ts";
import {
  diskLines,
  fullBackupDiskPart,
  fullBackupUsbPart,
  pickDisk,
  planDiskPart,
  runDiskPart,
  switchToDiskMode,
} from "../../flows/disk.ts";
import { setVerboseLog, VERBOSE_LOG_CONTROL } from "../../flows/verbose-log.ts";
import { requestPersistence } from "../../services/backup-db.ts";
import { formatBytes, formatDate } from "../../services/files.ts";
import { app, message } from "../../state/app.ts";
import { StoreController } from "../../state/store.ts";
import { base } from "../../styles/shared.ts";
import "../oz-sheet.ts";
import "../oz-steps.ts";

type FullStage = "idle" | "usb" | "switch" | "reading" | "saved" | "error";
type RestoreStage = "idle" | "safety" | "switch" | "planning" | "review" | "running" | "done" | "error";

/** The device: connection, full backups and restores through disk mode, storage and the activity log. */
export class OzDeviceView extends LitElement {
  static properties = {
    full: { state: true },
    usbPart: { state: true },
    savedId: { state: true },
    error: { state: true },
    rStage: { state: true },
    rBackup: { state: true },
    rPlan: { state: true },
    rError: { state: true },
    verbose: { state: true },
    vError: { state: true },
  };
  declare full: FullStage;
  declare usbPart: Backup | null;
  declare savedId: string | null;
  declare error: string;
  declare rStage: RestoreStage;
  declare rBackup: string;
  declare rPlan: DiskRestorePlan | null;
  declare rError: string;
  /** What the dev-only verbose-log control last sent (the OP-Z doesn't report it). */
  declare verbose: boolean | null;
  declare vError: string;

  #state = new StoreController(this, app.store);
  #disk: DiskDir | null = null;
  /** What the OP-Z held just before disk mode (read over USB in step 1). */
  #current: DeviceSettings | null = null;

  static styles = [
    base,
    css`
      :host {
        display: grid;
        gap: var(--s7);
        max-width: 760px;
      }
      h1 {
        font-size: var(--text-3xl);
      }
      section {
        display: grid;
        gap: var(--s4);
      }
      h2 {
        font-size: var(--text-xl);
        display: flex;
        align-items: center;
        gap: var(--s3);
        flex-wrap: wrap;
      }
      .xp {
        display: inline-flex;
        padding: 2px var(--s2);
        border: 1px solid var(--yellow);
        border-radius: var(--radius-round);
        color: var(--yellow);
        font-stretch: 75%;
        font-weight: 700;
        font-size: var(--text-xs);
      }
      .row {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s2);
      }
      ol.steps {
        list-style: none;
        margin: 0;
        padding: 0;
        border-top: 1px solid var(--rule-strong);
      }
      ol.steps > li {
        display: grid;
        grid-template-columns: 32px 1fr;
        gap: var(--s3);
        padding: var(--s4) 0;
        border-bottom: 1px solid var(--rule);
      }
      ol.steps > li > b {
        display: grid;
        place-items: center;
        width: 28px;
        height: 28px;
        border-radius: 50%;
        border: 1.5px solid var(--ink-3);
        color: var(--ink-3);
        font-size: var(--text-sm);
      }
      ol.steps > li[data-state="now"] > b {
        background: var(--key);
        border-color: var(--key);
        color: var(--key-ink);
      }
      ol.steps > li[data-state="done"] > b {
        background: var(--green-fill);
        border-color: var(--green-fill);
        color: #06140c;
      }
      ol.steps > li > div {
        display: grid;
        gap: var(--s2);
        align-content: start;
      }
      ol.steps > li[data-state="later"] > div > :not(:first-child) {
        display: none;
      }
      ol.steps strong {
        font-stretch: 87.5%;
      }
      dl {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: var(--s2) var(--s5);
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
      select {
        font: inherit;
        min-height: var(--tap);
        padding: 0 var(--s3);
        border: 1px solid var(--rule-strong);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink);
        max-width: 100%;
      }
      pre {
        margin: 0;
        max-height: 320px;
        overflow: auto;
        padding: var(--s3);
        background: var(--surface);
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        font-family: var(--font-data);
        font-size: 12px;
        line-height: 1.5;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      ul.plain {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: var(--s2);
        font-size: var(--text-sm);
      }
      ul.plain li {
        display: flex;
        gap: var(--s2);
        align-items: baseline;
      }
      label.check {
        display: flex;
        align-items: center;
        gap: var(--s3);
        min-height: var(--tap);
        cursor: pointer;
      }
      input[type="checkbox"] {
        width: 20px;
        height: 20px;
        accent-color: var(--ink);
        margin: 0;
      }
    `,
  ];

  constructor() {
    super();
    this.full = "idle";
    this.usbPart = null;
    this.savedId = null;
    this.error = "";
    this.rStage = "idle";
    this.rBackup = "";
    this.rPlan = null;
    this.rError = "";
    this.verbose = null;
    this.vError = "";
  }

  // ── full backup ───────────────────────────────────────────────────────────

  async #startFull() {
    this.error = "";
    if (app.state.connection.status !== "on") {
      app.openConnect();
      return;
    }
    this.full = "usb";
    this.usbPart = await fullBackupUsbPart(app, "full backup");
    if (this.usbPart) this.full = "switch";
    else {
      this.full = "error";
      this.error = app.state.job?.error ?? "The USB part failed.";
    }
  }

  async #switch() {
    try {
      await switchToDiskMode(app);
    } catch (e) {
      this.error = message(e);
    }
  }

  async #readDisk() {
    if (!this.usbPart) return;
    this.error = "";
    try {
      const disk = await pickDisk(app, "read");
      if (!disk) return;
      this.full = "reading";
      this.savedId = await fullBackupDiskPart(app, this.usbPart, disk);
      this.full = this.savedId ? "saved" : "error";
      if (!this.savedId) this.error = app.state.job?.error ?? "Reading the disk failed.";
    } catch (e) {
      this.full = "switch";
      this.error = message(e);
    }
  }

  #fullSection() {
    const s = this.#state.value;
    const can = s.caps.disk || s.connection.via === "demo";
    const job = s.job?.kind === "disk" ? s.job : null;
    const st = (n: number): "done" | "now" | "later" => {
      const at = { idle: 1, usb: 1, switch: 2, reading: 3, saved: 4, error: this.usbPart ? 2 : 1 }[this.full];
      return n < at ? "done" : n === at ? "now" : "later";
    };
    return html`<section aria-labelledby="fb">
      <h2 id="fb">full backup with samples</h2>
      <p class="note">
        Adds the audio of your own samples, the presets you stored by hand and the device settings. Needs Chrome or Edge on
        a computer${s.connection.via === "demo" ? " (the demo OP-Z has a disk of its own)" : ""}.
      </p>
      ${
        !can
          ? html`<p class="note warn">This browser can't open the OP-Z disk. Quick backups still hold the sound selection and all projects.</p>`
          : html`<ol class="steps">
            <li data-state=${st(1)}>
              <b>1</b>
              <div>
                <strong>over usb: slots and projects</strong>
                ${job && this.full === "usb" ? html`<oz-steps .steps=${job.steps} .phase=${job.phase}></oz-steps>` : null}
                <div class="row">
                  <button class="btn primary" ?disabled=${this.full === "usb"} @click=${this.#startFull}>
                    ${s.connection.status === "on" ? "start" : "connect first"}
                  </button>
                </div>
              </div>
            </li>
            <li data-state=${st(2)}>
              <b>2</b>
              <div>
                <strong>switch the OP-Z to disk mode</strong>
                <p class="note">
                  Switch it off, then on while holding <b>track</b>. It shows up as a disk named OP-Z. Or let op-zoo ask it
                  to restart as a disk.
                </p>
                <div class="row">
                  ${s.connection.status === "on" ? html`<button class="btn" @click=${this.#switch}>switch for me <span class="xp">experimental</span></button>` : null}
                  <button class="btn primary" @click=${this.#readDisk}>the disk is there</button>
                </div>
              </div>
            </li>
            <li data-state=${st(3)}>
              <b>3</b>
              <div>
                <strong>read the disk</strong>
                <p class="note">Pick the OP-Z disk itself (the top folder). op-zoo only reads it.</p>
                ${job && this.full === "reading" ? html`<oz-steps .steps=${job.steps} .phase=${job.phase}></oz-steps>` : null}
              </div>
            </li>
            <li data-state=${st(4)}>
              <b>4</b>
              <div>
                <strong>eject</strong>
                <p class="note">Eject the OP-Z disk (Finder or Explorer). The OP-Z restarts normally.</p>
                ${this.savedId ? html`<div class="row"><a class="btn" href="#/backups/${encodeURIComponent(this.savedId)}">open the full backup</a></div>` : null}
              </div>
            </li>
          </ol>
          ${this.error ? html`<p class="note error" role="alert">${this.error}</p>` : null}`
      }
    </section>`;
  }

  // ── disk part of a full restore ───────────────────────────────────────────

  /**
   * Step 1: the safety backup over USB (or, when it is off, the settings alone): what the OP-Z holds now, which keeps
   * its current samples safe.
   */
  async #restoreSafety() {
    this.rError = "";
    if (app.state.connection.status !== "on") {
      app.openConnect();
      return;
    }
    this.rStage = "safety";
    try {
      this.#current = (await takeBaseline(app, "before putting samples back")).snapshot.settings;
    } catch (e) {
      this.rError = message(e);
      this.rStage = "error";
      return;
    }
    this.rStage = "switch";
  }

  /** Step 3: pick the disk and plan against what the OP-Z held just before disk mode. */
  async #planRestore() {
    this.rError = "";
    const id = this.rBackup || this.#state.value.backups.find((b) => b.kind === "full")?.id;
    if (!id || !this.#current) return;
    try {
      const disk = await pickDisk(app, "readwrite");
      if (!disk) return;
      this.#disk = disk;
      this.rStage = "planning";
      const { plan } = await planDiskPart(app, id, disk, this.#current);
      this.rPlan = plan;
      this.rStage = "review";
    } catch (e) {
      this.rError = message(e);
      this.rStage = "switch";
    }
  }

  async #runRestore() {
    if (!this.#disk || !this.rPlan) return;
    this.rStage = "running";
    const ok = await runDiskPart(app, this.#disk, this.rPlan);
    this.rStage = ok ? "done" : "error";
    if (!ok) this.rError = app.state.job?.error ?? "Stopped.";
  }

  #restoreSection() {
    const s = this.#state.value;
    const fulls = s.backups.filter((b) => b.kind === "full" && !b.auto);
    const can = s.caps.disk || s.connection.via === "demo";
    if (!can) return null;
    const job = s.job && (s.job.kind === "disk" || s.job.kind === "backup" || s.job.kind === "read") ? s.job : null;
    const plan = this.rPlan;
    const chosen = this.rBackup || fulls[0]?.id;
    const at = {
      idle: 1,
      error: this.#current ? 2 : 1,
      safety: 1,
      switch: 2,
      planning: 3,
      review: 3,
      running: 3,
      done: 4,
    }[this.rStage];
    const st = (n: number) => (n < at ? "done" : n === at ? "now" : "later");
    return html`<section aria-labelledby="fr">
      <h2 id="fr">put samples back <span class="xp">experimental</span></h2>
      <p class="note">
        The disk half of restoring a full backup: your samples into their slot folders, stored presets and settings.
        Then restore the same backup from its page over USB.
      </p>
      ${
        fulls.length === 0
          ? html`<p class="note">No full backup in this browser yet.</p>`
          : html`<div class="row">
              <label class="visually-hidden" for="fsel">full backup</label>
              <select id="fsel" @change=${(e: Event) => (this.rBackup = (e.target as HTMLSelectElement).value)}>
                ${fulls.map(
                  (b) =>
                    html`<option value=${b.id} ?selected=${b.id === chosen}>${formatDate(b.createdAt)}${b.label ? ` · ${b.label}` : ""} · ${formatBytes(b.size)}</option>`,
                )}
              </select>
            </div>
            <ol class="steps">
              <li data-state=${st(1)}>
                <b>1</b>
                <div>
                  <strong>${s.safetyBackup ? "safety backup over usb" : "read the op-z over usb"}</strong>
                  <p class="note">
                    ${
                      s.safetyBackup
                        ? "Keeps how the OP-Z is now, and tells op-zoo which of your samples must keep a slot."
                        : "Reads the slot map and plug list (safety backup off), so op-zoo knows which of your samples must keep a slot."
                    }
                  </p>
                  ${job && this.rStage === "safety" ? html`<oz-steps .steps=${job.steps} .phase=${job.phase}></oz-steps>` : null}
                  <div class="row">
                    <button class="btn primary" ?disabled=${this.rStage === "safety"} @click=${this.#restoreSafety}>
                      ${s.connection.status !== "on" ? "connect first" : s.safetyBackup ? "back up first" : "read it first"}
                    </button>
                  </div>
                </div>
              </li>
              <li data-state=${st(2)}>
                <b>2</b>
                <div>
                  <strong>switch the OP-Z to disk mode</strong>
                  <p class="note">Switch it off, then on while holding <b>track</b>, or let op-zoo ask it to.</p>
                  <div class="row">
                    ${s.connection.status === "on" ? html`<button class="btn" @click=${this.#switch}>switch for me <span class="xp">experimental</span></button>` : null}
                    <button class="btn primary" @click=${this.#planRestore}>pick the OP-Z disk…</button>
                  </div>
                </div>
              </li>
              <li data-state=${st(3)}>
                <b>3</b>
                <div>
                  <strong>review and write</strong>
                  <p class="note">op-zoo shows every file it would write, then reads each one back.</p>
                </div>
              </li>
              <li data-state=${st(4)}>
                <b>4</b>
                <div>
                  <strong>eject, then restore over usb</strong>
                  <p class="note">Eject the disk; once the OP-Z has restarted, connect and restore the same backup from its page.</p>
                  ${chosen && this.rStage === "done" ? html`<div class="row"><a class="btn" href="#/backups/${encodeURIComponent(chosen)}">open that backup</a></div>` : null}
                </div>
              </li>
            </ol>`
      }
      ${this.rError ? html`<p class="note error" role="alert">${this.rError}</p>` : null}
      <oz-sheet
        heading=${this.rStage === "done" ? "disk part done" : "put samples back"}
        .open=${this.rStage === "review" || this.rStage === "running"}
        .dismissible=${this.rStage !== "running"}
        @close=${() => (this.rStage = "switch")}
      >
        ${
          this.rStage === "review" && plan
            ? html`<ul class="plain">
                  ${diskLines(plan).map((line) => html`<li><span class="dot yellow"></span>${line}</li>`)}
                  ${plan.warnings.map((line) => html`<li><span class="dot yellow"></span><span class="note">${line}</span></li>`)}
                  ${plan.blocked.map((line) => html`<li><span class="dot red"></span><span class="note error">${line}</span></li>`)}
                </ul>
                <button slot="actions" class="btn quiet" @click=${() => (this.rStage = "switch")}>cancel</button>
                <button
                  slot="actions"
                  class="btn primary"
                  ?disabled=${plan.writes.length === 0 || plan.blocked.length > 0}
                  @click=${this.#runRestore}
                >
                  write to the disk
                </button>`
            : html`<oz-steps .steps=${job?.steps ?? []} .phase=${job?.phase ?? ""}></oz-steps>`
        }
      </oz-sheet>
    </section>`;
  }

  // ── verbose log (dev server only) ──────────────────────────────────────────

  async #setVerbose(on: boolean) {
    this.vError = "";
    try {
      await setVerboseLog(app, on);
      this.verbose = on;
    } catch (e) {
      this.vError = message(e);
    }
  }

  #verboseSection() {
    const s = this.#state.value;
    const on = s.connection.status === "on";
    return html`<section aria-labelledby="vl">
      <h2 id="vl">verbose log <span class="xp">dev server</span></h2>
      <p class="note">
        Asks the OP-Z to log more: engine loads and CPU errors land in system.log, which update mode shows in
        systeminfo/ (hold <b>screen</b> at power-on). The OP-Z doesn't say whether it is on: send it again after a restart.
      </p>
      <div class="row">
        ${
          on
            ? html`<button class="btn" ?disabled=${s.job?.status === "running"} @click=${() => this.#setVerbose(true)}>turn on</button>
              <button class="btn quiet" ?disabled=${s.job?.status === "running"} @click=${() => this.#setVerbose(false)}>turn off</button>`
            : html`<button class="btn primary" @click=${() => app.openConnect()}>connect first</button>`
        }
      </div>
      ${this.verbose !== null ? html`<p class="note">Sent ${this.verbose ? "enable" : "disable"}-verbose-log.</p>` : null}
      ${this.vError ? html`<p class="note error" role="alert">${this.vError}</p>` : null}
    </section>`;
  }

  render() {
    const s = this.#state.value;
    const d = s.device;
    return html`
      <h1>device</h1>
      <section aria-labelledby="op">
        <h2 id="op">this op-z</h2>
        ${
          s.connection.status === "on"
            ? html`<dl>
                <dt>device</dt>
                <dd>${s.connection.name}</dd>
                <dt>open project</dt>
                <dd>${d?.active ? `project ${d.active.project} · pattern ${d.active.pattern}` : "unknown"}</dd>
                <dt>registered plugs</dt>
                <dd>${d ? d.settings.plugsFile.plugs.length : "—"}</dd>
                <dt>engines</dt>
                <dd>${d ? d.settings.plugsFile.engines.length : "—"}</dd>
              </dl>
              <div class="row">
                <button class="btn" @click=${() => app.readDevice()}>read again</button>
                <button class="btn quiet" @click=${() => app.disconnect()}>disconnect</button>
              </div>`
            : html`<p class="note">Not connected.</p>
              <div class="row"><button class="btn primary" @click=${() => app.openConnect()}>connect</button></div>`
        }
      </section>
      <section aria-labelledby="sb">
        <h2 id="sb">safety backup</h2>
        <label class="check"
          ><input
            type="checkbox"
            .checked=${s.safetyBackup}
            ?disabled=${s.job?.status === "running"}
            @change=${(e: Event) => app.setSafetyBackup((e.target as HTMLInputElement).checked)}
          />
          back up the OP-Z before every change</label
        >
        <p class="note ${s.safetyBackup ? "" : "warn"}">
          ${
            s.safetyBackup
              ? "Before a restore or a sound change, op-zoo saves a quick backup (listed as auto) so you can go back. It reads all 10 projects over USB, which takes a while."
              : "Off: op-zoo reads only the slot map and plug list before a change, and a restore puts back every project you pick without comparing first. Nothing puts the OP-Z back but a backup of your own. Remembered in this browser."
          }
        </p>
      </section>
      ${this.#fullSection()} ${this.#restoreSection()}
      <section aria-labelledby="st">
        <h2 id="st">storage</h2>
        <p class="note">
          ${s.backups.length} backups, ${s.usage ? formatBytes(s.usage.used) : "?"} in this browser.
          ${s.usage?.persisted ? "The browser keeps them even when space runs low." : "The browser may clear them when space runs low."}
        </p>
        ${
          s.usage && !s.usage.persisted && s.caps.persist
            ? html`<div class="row">
              <button class="btn" @click=${async () => {
                const ok = await requestPersistence();
                app.toast(
                  ok ? "Backups will be kept" : "The browser said no; download the backups that matter",
                  ok ? "ok" : "info",
                );
                await app.refreshBackups();
              }}>keep my backups</button>
            </div>`
            : null
        }
      </section>
      ${VERBOSE_LOG_CONTROL ? this.#verboseSection() : null}
      <section aria-labelledby="lg">
        <h2 id="lg">activity</h2>
        ${
          s.log.length
            ? html`<pre tabindex="0" aria-label="activity log">${s.log
                .slice(-120)
                .map((l) => `${new Date(l.at).toLocaleTimeString()}  ${l.text}`)
                .join("\n")}</pre>`
            : html`<p class="note">What op-zoo says to the OP-Z shows up here.</p>`
        }
      </section>
    `;
  }
}

customElements.define("oz-device-view", OzDeviceView);
