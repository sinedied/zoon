import type { Backup, CatalogEntry, CatalogLookup, UserPresetsEntry } from "@zoon/core";
import { css, html, LitElement } from "lit";
import { fullBackupUsbPart, pickDisk, switchToDiskMode } from "../flows/disk.ts";
import {
  cancelKeepPresets,
  keepLines,
  keepPresetsEntries,
  type PreparedKeep,
  prepareKeepPresets,
  runKeepPresets,
} from "../flows/presets.ts";
import { TRACK_LABELS } from "../flows/restore.ts";
import { executeInstall, type PreparedInstall, prepareInstall, type SlotEdit } from "../flows/sounds.ts";
import { app, message } from "../state/app.ts";
import { StoreController } from "../state/store.ts";
import { base } from "../styles/shared.ts";
import "./oz-sheet.ts";
import "./oz-steps.ts";

type Stage =
  | "preparing"
  | "review"
  | "running"
  | "done"
  | "error"
  | "keep-backup"
  | "keep-disk"
  | "keep-reading"
  | "keep-review"
  | "keep-running"
  | "keep-done";

/** Stages that must not be closed: something is being read or written. */
const BUSY: readonly Stage[] = ["preparing", "running", "keep-backup", "keep-reading", "keep-running"];

/**
 * Applying slot changes: baseline (safety backup unless off) → plan → review (every slot before → after) → install +
 * one slot-map write, verified by the package. Opened with `start(edits)`; emits `applied` on success and `close`.
 * When the install added engines with presets, "done" offers to keep those presets after a restart: full safety
 * backup (unless off) → disk mode → plan → confirm → write to the OP-Z's preset store, read back.
 */
export class OzInstallSheet extends LitElement {
  static properties = {
    stage: { state: true },
    prepared: { state: true },
    error: { state: true },
    restart: { state: true },
    open: { state: true },
    keep: { state: true },
    keepPlan: { state: true },
  };
  declare stage: Stage;
  declare prepared: PreparedInstall | null;
  declare error: string;
  declare restart: boolean;
  declare open: boolean;
  /** Engines this install added that have presets. */
  declare keep: UserPresetsEntry[];
  declare keepPlan: PreparedKeep | null;

  #state = new StoreController(this, app.store);
  #usbPart: Backup | null = null;
  /** The keep-presets flow started (the demo's disk may be open). */
  #keeping = false;

  static styles = [
    base,
    css`
      .stack {
        display: grid;
        gap: var(--s4);
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: var(--s2);
      }
      li {
        display: flex;
        gap: var(--s2);
        align-items: baseline;
        font-size: var(--text-sm);
      }
      s {
        color: var(--ink-3);
      }
      .xp {
        display: inline-flex;
        padding: 0 var(--s2);
        border: 1px solid var(--yellow);
        border-radius: var(--radius-round);
        color: var(--yellow);
        font-stretch: 75%;
        font-weight: 700;
        font-size: var(--text-xs);
      }
    `,
  ];

  constructor() {
    super();
    this.stage = "preparing";
    this.prepared = null;
    this.error = "";
    this.restart = false;
    this.open = false;
    this.keep = [];
    this.keepPlan = null;
  }

  async start(edits: SlotEdit[], catalog?: CatalogLookup, updates: readonly CatalogEntry[] = []): Promise<void> {
    this.open = true;
    this.stage = "preparing";
    this.error = "";
    this.prepared = null;
    this.keep = [];
    this.keepPlan = null;
    this.#usbPart = null;
    this.#keeping = false;
    try {
      this.prepared = await prepareInstall(app, edits, catalog, updates);
      this.stage = "review";
    } catch (e) {
      this.error = message(e);
      this.stage = "error";
    }
  }

  async #apply() {
    if (!this.prepared) return;
    this.stage = "running";
    const result = await executeInstall(app, this.prepared);
    this.restart = result.restart;
    this.keep = result.ok ? keepPresetsEntries(this.prepared.plan, result.added) : [];
    if (result.ok) {
      this.stage = "done";
      this.dispatchEvent(new CustomEvent("applied"));
    } else {
      this.error = app.state.job?.error ?? "The install stopped.";
      this.stage = "error";
    }
  }

  #close = () => {
    if (BUSY.includes(this.stage)) return;
    if (this.#keeping && this.stage !== "keep-done") cancelKeepPresets(app);
    this.#keeping = false;
    this.open = false;
    this.dispatchEvent(new CustomEvent("close"));
  };

  // ── keep presets after a restart ──────────────────────────────────────────

  #keepStart = async () => {
    this.error = "";
    this.#usbPart = null;
    this.#keeping = true;
    if (app.state.safetyBackup) {
      this.stage = "keep-backup";
      try {
        this.#usbPart = await fullBackupUsbPart(app, "before keeping presets");
      } catch (e) {
        this.error = message(e);
      }
      if (!this.#usbPart) {
        this.error ||= app.state.job?.error ?? "The safety backup failed, so nothing was changed.";
        this.stage = "error";
        return;
      }
    }
    this.stage = "keep-disk";
  };

  #keepSwitch = async () => {
    this.error = "";
    try {
      await switchToDiskMode(app);
    } catch (e) {
      this.error = message(e);
    }
  };

  #keepPick = async () => {
    this.error = "";
    try {
      const disk = await pickDisk(app, "readwrite");
      if (!disk) return;
      this.stage = "keep-reading";
      const prepared = await prepareKeepPresets(app, disk, this.keep, this.#usbPart);
      if (prepared) {
        this.keepPlan = prepared;
        this.stage = "keep-review";
        return;
      }
      this.error = app.state.job?.error ?? "Reading the disk failed.";
    } catch (e) {
      this.error = message(e);
    }
    this.stage = "keep-disk";
  };

  async #keepRun() {
    if (!this.keepPlan) return;
    this.stage = "keep-running";
    if (await runKeepPresets(app, this.keepPlan)) this.stage = "keep-done";
    else {
      this.error = app.state.job?.error ?? "Stopped.";
      this.stage = "error";
    }
  }

  #keepBody() {
    const s = this.#state.value;
    const job = s.job;
    const demo = s.connection.via === "demo";
    switch (this.stage) {
      case "keep-disk":
        return html`<div class="stack">
            <p class="note">
              ${this.#usbPart ? "Safety backup done. " : ""}Switch the OP-Z off, then on while holding <b>track</b>: it
              shows up as a disk named OP-Z. Or let zoon ask it to restart as a disk.
            </p>
            ${this.error ? html`<p class="note error" role="alert">${this.error}</p>` : null}
          </div>
          ${
            s.connection.status === "on"
              ? html`<button slot="actions" class="btn" @click=${this.#keepSwitch}>
                switch for me <span class="xp">experimental</span>
              </button>`
              : null
          }
          <button slot="actions" class="btn primary" @click=${this.#keepPick}>pick the OP-Z disk…</button>`;
      case "keep-review": {
        const prepared = this.keepPlan;
        if (!prepared) return null;
        const changed = prepared.plan.changed;
        return html`<div class="stack">
            <ul>
              ${keepLines(prepared.plan).map(
                (l) => html`<li><span class="dot ${l.skipped ? "" : "yellow"}"></span><span>${l.text}</span></li>`,
              )}
            </ul>
            ${
              !changed
                ? null
                : prepared.backupId
                  ? html`<p class="note">A full safety backup with the OP-Z's preset store is in your list (auto).</p>`
                  : html`<p class="note warn">No safety backup (turned off on the Device page).</p>`
            }
          </div>
          ${
            changed
              ? html`<button slot="actions" class="btn quiet" @click=${this.#close}>cancel</button>
                <button slot="actions" class="btn primary" @click=${() => this.#keepRun()}>write to the disk</button>`
              : html`<button slot="actions" class="btn primary" @click=${this.#close}>close</button>`
          }`;
      }
      case "keep-done":
        return html`<div class="stack">
            <p><span class="dot green"></span> Written and read back.</p>
            <p class="note">
              ${
                demo
                  ? "The demo OP-Z took the presets and restarted."
                  : "Eject the OP-Z disk (Finder or Explorer): the OP-Z takes the presets and restarts. They stay after every restart."
              }
            </p>
          </div>
          <button slot="actions" class="btn primary" @click=${this.#close}>done</button>`;
      default:
        return html`<div class="stack">
          <oz-steps .steps=${job?.steps ?? []} .phase=${job?.phase ?? ""}></oz-steps>
          <p class="note">
            ${this.stage === "keep-backup" ? "Keep the OP-Z connected and switched on." : "Keep the OP-Z disk connected."}
          </p>
        </div>`;
    }
  }

  #body() {
    const job = this.#state.value.job;
    const plan = this.prepared?.plan;
    switch (this.stage) {
      case "preparing":
      case "running":
        return html`<div class="stack">
          <oz-steps .steps=${job?.steps ?? []} .phase=${job?.phase ?? ""}></oz-steps>
          <p class="note">Keep the OP-Z connected and switched on.</p>
        </div>`;
      case "review": {
        if (!plan) return null;
        const updating = new Set(plan.updates.map((u) => u.plugId));
        const added = plan.engines.filter((e) => !updating.has(e.manifest.plug.id));
        const plugName = (id: number) => plan.engines.find((e) => e.manifest.plug.id === id)?.manifest.plug.name;
        const empty = plan.changes.length === 0 && plan.engines.length === 0;
        return html`<div class="stack">
            <ul>
              ${plan.changes.map(
                (c) => html`<li>
                  <span class="dot yellow"></span>
                  <span><b>${TRACK_LABELS[c.track]} ${c.slot}</b> · <s>${c.before.name || "empty"}</s> → ${c.after.name || "empty"}</span>
                </li>`,
              )}
              ${plan.updates.map(
                (u) => html`<li>
                  <span class="dot yellow"></span>
                  <span><b>${plugName(u.plugId) || u.name}</b> · update <s>v${u.from}</s> → v${u.to}, in every slot that holds it</span>
                </li>`,
              )}
            </ul>
            ${
              added.length
                ? html`<p class="note">
                  Sends ${added.length} new engine${added.length > 1 ? "s" : ""}: ${added.map((e) => e.manifest.name).join(", ")}.
                </p>`
                : null
            }
            ${
              plan.updates.length
                ? html`<p class="note">Switch the OP-Z off and on afterwards so it loads the new version.</p>`
                : null
            }
            ${empty && !plan.problems.length ? html`<p class="note">Nothing to change: your OP-Z already has these.</p>` : null}
            ${
              plan.problems.length || plan.warnings.length
                ? html`<ul>
                  ${plan.problems.map((p) => html`<li><span class="dot red"></span><span class="note error">${p}</span></li>`)}
                  ${plan.warnings.map((w) => html`<li><span class="dot yellow"></span><span class="note">${w}</span></li>`)}
                </ul>`
                : null
            }
            ${
              this.prepared?.safety
                ? html`<p class="note">A safety backup of the OP-Z as it was is in your list (auto).</p>`
                : html`<p class="note warn">No safety backup (turned off on the Device page).</p>`
            }
          </div>
          <button slot="actions" class="btn quiet" @click=${this.#close}>cancel</button>
          <button slot="actions" class="btn primary" ?disabled=${plan.problems.length > 0 || empty} @click=${() => this.#apply()}>
            apply
          </button>`;
      }
      case "done": {
        const s = this.#state.value;
        const canKeep = this.keep.length > 0 && (s.caps.disk || s.connection.via === "demo");
        return html`<div class="stack">
            <p><span class="dot green"></span> Installed and read back.</p>
            <p class="note ${this.restart ? "warn" : ""}">
              ${
                this.restart
                  ? "An engine already on the OP-Z got a new version: switch the OP-Z off and on so it loads."
                  : "On the OP-Z: hold the track key and tap a black key to pick a sound."
              }
            </p>
            ${
              this.keep.length
                ? html`<p class="note">
                  Presets of ${this.keep.map((k) => k.name).join(", ")} last until the OP-Z restarts.
                  ${canKeep ? "zoon can add them to the OP-Z's preset store through disk mode; presets you stored stay as they are." : ""}
                </p>`
                : null
            }
          </div>
          ${
            canKeep
              ? html`<button slot="actions" class="btn" @click=${this.#keepStart}>keep presets after a restart</button>`
              : null
          }
          <button slot="actions" class="btn primary" @click=${this.#close}>done</button>`;
      }
      case "keep-backup":
      case "keep-disk":
      case "keep-reading":
      case "keep-review":
      case "keep-running":
      case "keep-done":
        return this.#keepBody();
      default:
        return html`<p class="note error" role="alert">${this.error}</p>
          <button slot="actions" class="btn primary" @click=${this.#close}>close</button>`;
    }
  }

  render() {
    const heading = {
      preparing: this.#state.value.safetyBackup ? "safety backup first" : "reading the op-z",
      review: "review the changes",
      running: "installing",
      done: "done",
      error: "stopped",
      "keep-backup": "safety backup first",
      "keep-disk": "switch to disk mode",
      "keep-reading": "reading the disk",
      "keep-review": "keep these presets",
      "keep-running": "writing the presets",
      "keep-done": "presets kept",
    }[this.stage];
    return html`<oz-sheet
      .heading=${heading}
      .open=${this.open}
      .dismissible=${!BUSY.includes(this.stage)}
      @close=${this.#close}
      >${this.#body()}</oz-sheet
    >`;
  }
}

customElements.define("oz-install-sheet", OzInstallSheet);
