import type { CatalogEntry } from "@zoon/core";
import { css, html, LitElement } from "lit";
import { TRACK_LABELS } from "../../flows/restore.ts";
import { applyPending, outdatedOnDevice, pendingUpdates, type SlotTarget } from "../../flows/sounds.ts";
import { setVerboseLog, VERBOSE_LOG_CONTROL } from "../../flows/verbose-log.ts";
import { formatDate } from "../../services/files.ts";
import { app, message } from "../../state/app.ts";
import { currentSlots, slotOptions } from "../../state/slots.ts";
import { StoreController } from "../../state/store.ts";
import { base } from "../../styles/shared.ts";
import "../oz-backups-sheet.ts";
import "../oz-slot-keys.ts";
import "../oz-slot-picker.ts";

const GROUPS: Array<{ name: string; tracks: number[] }> = [
  { name: "drums", tracks: [0, 1, 2, 3] },
  { name: "synths", tracks: [4, 5, 6, 7] },
  { name: "effects", tracks: [8, 9, 10, 11] },
];

/**
 * The device: the last backup and the back-up key on top, then every sound slot as the OP-Z's black keys, filled with
 * what is on the device now (while it is away, as last seen). Pick curated engines or the OP-Z's own sounds, clear
 * slots, bring zoon engines up to date; the dock applies them in one tap.
 */
export class OzDeviceView extends LitElement {
  static properties = {
    picking: { state: true },
    backupsOpen: { state: true },
    verbose: { state: true },
    vError: { state: true },
  };
  declare picking: number | null;
  declare backupsOpen: boolean;
  /** What the dev-only verbose-log control last sent (the OP-Z doesn't report it). */
  declare verbose: boolean | null;
  declare vError: string;

  #state = new StoreController(this, app.store);
  #reading = false;

  static styles = [
    base,
    css`
      :host {
        display: grid;
        gap: var(--s6);
      }

      /* ── backup ── */
      .backup {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: center;
        gap: var(--s3) var(--s4);
        padding-bottom: var(--s5);
        border-bottom: 1px solid var(--rule-strong);
      }
      .last {
        display: grid;
        justify-items: start;
        gap: 2px;
        min-height: var(--tap);
        padding: 0;
        border: 0;
        background: none;
        text-align: left;
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
      }
      .last strong {
        display: inline-flex;
        align-items: center;
        gap: var(--s2);
        font-stretch: 87.5%;
        font-size: var(--text-xl);
        line-height: 1.1;
        letter-spacing: -0.015em;
      }
      .last strong svg {
        flex: none;
        color: var(--ink-3);
        transition: transform var(--t-fast) var(--ease-out);
      }
      .last:hover strong svg {
        transform: translateX(2px);
        color: var(--ink);
      }
      .last .none {
        color: var(--ink-3);
      }
      .act {
        display: flex;
        align-items: center;
        gap: var(--s3);
      }
      .switch {
        display: inline-flex;
        align-items: center;
        gap: var(--s2);
        min-height: var(--tap);
        cursor: pointer;
        font-stretch: 75%;
        font-weight: 600;
        font-size: var(--text-sm);
        letter-spacing: 0.02em;
        color: var(--ink-2);
        -webkit-tap-highlight-color: transparent;
      }
      .switch input {
        appearance: none;
        position: relative;
        flex: none;
        width: 36px;
        height: 22px;
        margin: 0;
        border-radius: var(--radius-round);
        background: var(--key-off);
        cursor: pointer;
        transition: background var(--t-fast) var(--ease-out);
      }
      .switch input::after {
        content: "";
        position: absolute;
        top: 3px;
        left: 3px;
        width: 16px;
        height: 16px;
        border-radius: 50%;
        background: var(--surface);
        box-shadow: 0 1px 2px rgb(0 0 0 / 0.25);
        transition: translate var(--t-fast) var(--ease-out);
      }
      .switch input:checked {
        background: var(--key);
      }
      .switch input:checked::after {
        translate: 14px 0;
        background: var(--key-ink);
      }
      .switch input:disabled {
        opacity: 0.4;
        cursor: not-allowed;
      }
      .switch:has(input:checked) {
        color: var(--ink);
      }
      .go {
        min-width: 112px;
      }
      .slow {
        grid-column: 1 / -1;
        max-width: 68ch;
      }
      @media (max-width: 559px) {
        .backup {
          grid-template-columns: 1fr;
        }
        .act {
          justify-content: space-between;
        }
        .go {
          flex: 1;
          max-width: 200px;
        }
      }

      /* ── sounds ── */
      .sounds {
        display: grid;
        gap: var(--s5);
      }
      .sounds-head {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        justify-content: space-between;
        gap: var(--s2) var(--s4);
      }
      h2 {
        font-size: var(--text-xl);
      }
      .source {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s2) var(--s3);
      }
      .tabs {
        display: flex;
        gap: var(--s4);
        overflow-x: auto;
        scrollbar-width: none;
        margin: 0 calc(-1 * var(--s4));
        padding: 0 var(--s4) var(--s1);
      }
      .group {
        display: grid;
        gap: var(--s2);
        flex: none;
      }
      .group-tabs {
        display: flex;
        gap: 4px;
      }
      .tab {
        position: relative;
        min-width: 58px;
        min-height: var(--tap);
        padding: 0 var(--s3);
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink-2);
        font-stretch: 75%;
        font-weight: 700;
        font-size: var(--text-sm);
        cursor: pointer;
      }
      .tab:hover {
        border-color: var(--ink-3);
      }
      .tab[aria-selected="true"] {
        background: var(--key);
        border-color: var(--key);
        color: var(--key-ink);
      }
      .tab .dot {
        position: absolute;
        top: 5px;
        right: 5px;
        width: 6px;
        height: 6px;
      }
      @media (min-width: 900px) {
        .tabs {
          margin: 0;
          padding: 0;
        }
      }
      .empty-state {
        display: grid;
        gap: var(--s3);
        padding: var(--s2) 0;
      }
      .empty-state h3 {
        font-size: var(--text-lg);
      }
      .updates {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: var(--s2) var(--s3);
        padding: var(--s3);
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        background: var(--surface);
      }
      .updates p {
        display: flex;
        align-items: baseline;
        gap: var(--s2);
        margin: 0;
        font-size: var(--text-sm);
      }

      /* ── dev ── */
      .dev {
        display: grid;
        gap: var(--s3);
        padding-top: var(--s5);
        border-top: 1px solid var(--rule);
      }
      .dev h2 {
        font-size: var(--text-lg);
        display: flex;
        align-items: center;
        gap: var(--s3);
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
    `,
  ];

  constructor() {
    super();
    this.picking = null;
    this.backupsOpen = false;
    this.verbose = null;
    this.vError = "";
  }

  /** Reads the slots on demand: connecting stays light. */
  updated(): void {
    const s = app.state;
    if (s.connection.status === "on" && !s.device && !app.busy && !this.#reading) {
      this.#reading = true;
      void app.readDevice().finally(() => {
        this.#reading = false;
      });
    }
  }

  get #catalog(): CatalogEntry[] {
    return app.catalog;
  }

  #trackEdits(track: number): Map<number, SlotTarget> {
    const out = new Map<number, SlotTarget>();
    for (const [key, target] of this.#state.value.pending.edits) {
      const [t, slot] = key.split(":").map(Number);
      if (t === track) out.set(slot, target);
    }
    return out;
  }

  #choose(target: SlotTarget | null) {
    if (this.picking === null) return;
    const { track, pending } = app.state;
    const cell = currentSlots(app.state, this.#catalog)
      ?.cells.get(track)
      ?.find((c) => c.slot === this.picking);
    const edits = new Map(pending.edits);
    const updates = new Set(pending.updates);
    const key = `${track}:${this.picking}`;
    edits.delete(key);
    if (target?.kind === "engine" && cell?.plugId === target.entry.manifest.plug.id) {
      // the engine already here: bring it up to date (everywhere it is) instead of changing the slot
      if (cell.update) updates.add(cell.plugId);
    } else if (target?.kind === "plug" && cell?.plugId === target.plugId) {
      // already here: nothing changes
    } else if (target) edits.set(key, target);
    else if (cell?.plugId != null) updates.delete(cell.plugId);
    app.setPending({ edits, updates });
    this.picking = null;
  }

  #updateAll() {
    const { pending } = app.state;
    const ids = outdatedOnDevice(app.state, this.#catalog).map((o) => o.entry.manifest.plug.id);
    app.setPending({ edits: pending.edits, updates: new Set([...pending.updates, ...ids]) });
    void applyPending(app);
  }

  #backUp = () => {
    if (app.state.connection.status !== "on") app.openConnect();
    else void app.backupNow();
  };

  async #setVerbose(on: boolean) {
    this.vError = "";
    try {
      await setVerboseLog(app, on);
      this.verbose = on;
    } catch (e) {
      this.vError = message(e);
    }
  }

  #backup() {
    const s = this.#state.value;
    const newest = s.backups[0];
    const on = s.connection.status === "on";
    const running = s.job?.status === "running";
    return html`<section class="backup" aria-label="backup">
      <button
        class="last"
        aria-haspopup="dialog"
        aria-label=${newest ? `last backup ${formatDate(newest.createdAt)}: see your backups` : "your backups: none yet"}
        @click=${() => (this.backupsOpen = true)}
      >
        <span class="label">last backup</span>
        <strong
          ><span class=${newest ? "" : "none"}>${newest ? formatDate(newest.createdAt) : s.backupsLoaded ? "none yet" : "…"}</span>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.6" /></svg
        ></strong>
      </button>
      <div class="act">
        <label class="switch"
          ><input
            type="checkbox"
            role="switch"
            .checked=${s.backupProjects}
            ?disabled=${running}
            @change=${(e: Event) => app.setBackupProjects((e.target as HTMLInputElement).checked)}
          />with projects</label
        >
        <button class="btn primary go" ?disabled=${running} @click=${this.#backUp}>
          ${on ? "back up" : "connect"}
        </button>
      </div>
      ${
        s.backupProjects
          ? html`<p class="note slow">
            Reading all 10 projects over USB takes 5 minutes or more. Content mode is faster: switch the OP-Z on while
            holding <b>track</b> and copy its disk to your computer.
          </p>`
          : null
      }
    </section>`;
  }

  #sounds() {
    const s = this.#state.value;
    if (s.connection.status === "on" && !s.device) {
      return html`<section class="sounds" aria-labelledby="snd">
        <h2 id="snd">sounds</h2>
        <p class="note">Reading the slots from the OP-Z…</p>
      </section>`;
    }
    const current = currentSlots(s, this.#catalog);
    const outdated = current?.live ? outdatedOnDevice(s, this.#catalog) : [];
    const pending = pendingUpdates(s.pending, outdated);
    const track = s.track;
    const changed = (t: number) =>
      this.#trackEdits(t).size > 0 ||
      (current?.cells.get(t) ?? []).some((c) => c.plugId !== null && pending.has(c.plugId));
    const cells = current?.cells.get(track) ?? [];
    const pickingCell = this.picking !== null ? (cells.find((c) => c.slot === this.picking) ?? null) : null;
    const running = s.job?.status === "running";
    return html`<section class="sounds" aria-labelledby="snd">
      <div class="sounds-head">
        <h2 id="snd">sounds</h2>
        ${
          current
            ? html`<div class="source">
              <span class="label"
                >${current.live ? "from the OP-Z, read" : current.from === "opz" ? "last read from your OP-Z" : "from your backup of"}
                ${formatDate(current.at)}</span
              >
              ${current.live ? null : html`<button class="btn small" @click=${() => app.openConnect()}>connect to change</button>`}
            </div>`
            : null
        }
      </div>
      ${
        !current
          ? html`<div class="empty-state">
            <h3>Your slots appear here</h3>
            <p class="note">
              Connect the OP-Z (or try the demo) to see what sits in every sound slot and swap in curated engines.
            </p>
          </div>`
          : html`
            ${
              outdated.length
                ? html`<div class="updates" role="region" aria-label="engine updates">
                  <p>
                    <span class="dot yellow" aria-hidden="true"></span>
                    <span>
                      Newer in zoon:
                      ${outdated.map((o, i) => html`${i ? ", " : ""}<b>${o.entry.manifest.plug.name}</b> v${o.from} → v${o.to}`)}
                    </span>
                  </p>
                  <button class="btn small" ?disabled=${running} @click=${() => this.#updateAll()}>
                    update ${outdated.length > 1 ? "all" : outdated[0].entry.manifest.plug.name}
                  </button>
                </div>`
                : null
            }
            <div class="tabs" role="tablist" aria-label="tracks">
              ${GROUPS.map(
                (g) => html`<div class="group">
                  <span class="label">${g.name}</span>
                  <div class="group-tabs">
                    ${g.tracks.map(
                      (
                        t,
                      ) => html`<button class="tab" role="tab" aria-selected=${track === t} @click=${() => app.setTrack(t)}>
                        ${TRACK_LABELS[t]}${changed(t) ? html`<span class="dot yellow" aria-label="changed"></span>` : null}
                      </button>`,
                    )}
                  </div>
                </div>`,
              )}
            </div>
            <oz-slot-keys
              .track=${track}
              .trackLabel=${TRACK_LABELS[track]}
              .cells=${cells}
              .edits=${this.#trackEdits(track)}
              .updates=${pending}
              @pick=${(e: CustomEvent<{ slot: number }>) => (this.picking = e.detail.slot)}
            ></oz-slot-keys>
            ${
              this.#catalog.length === 0
                ? html`<p class="note">
                  No curated engines yet: the first zoon synths and effects are on the way. Until then this shows what
                  sits in every slot.
                </p>`
                : null
            }
          `
      }
      <oz-slot-picker
        .open=${this.picking !== null}
        .heading=${`${TRACK_LABELS[track]} · slot ${this.picking ?? ""}`}
        .track=${track}
        .cell=${pickingCell}
        .edit=${this.picking !== null ? s.pending.edits.get(`${track}:${this.picking}`) : undefined}
        .updating=${pickingCell?.plugId != null && pending.has(pickingCell.plugId)}
        .options=${slotOptions(track, this.picking ?? 1, current, this.#catalog)}
        @choose=${(e: CustomEvent<{ target: SlotTarget | null }>) => this.#choose(e.detail.target)}
        @close=${() => (this.picking = null)}
      ></oz-slot-picker>
    </section>`;
  }

  #dev() {
    const s = this.#state.value;
    const on = s.connection.status === "on";
    const running = s.job?.status === "running";
    return html`<section class="dev" aria-labelledby="vl">
      <h2 id="vl">verbose log <span class="xp">dev server</span></h2>
      <p class="note">
        Asks the OP-Z to log more: engine loads and CPU errors land in system.log, which update mode shows in
        systeminfo/ (hold <b>screen</b> at power-on). The OP-Z doesn't say whether it is on: send it again after a restart.
      </p>
      <div class="row">
        ${
          on
            ? html`<button class="btn" ?disabled=${running} @click=${() => this.#setVerbose(true)}>turn on</button>
              <button class="btn quiet" ?disabled=${running} @click=${() => this.#setVerbose(false)}>turn off</button>`
            : html`<button class="btn" @click=${() => app.openConnect()}>connect first</button>`
        }
      </div>
      ${this.verbose !== null ? html`<p class="note">Sent ${this.verbose ? "enable" : "disable"}-verbose-log.</p>` : null}
      ${this.vError ? html`<p class="note error" role="alert">${this.vError}</p>` : null}
    </section>`;
  }

  render() {
    return html`<h1 class="visually-hidden">device</h1>
      ${this.#backup()} ${this.#sounds()} ${VERBOSE_LOG_CONTROL ? this.#dev() : null}
      <oz-backups-sheet .open=${this.backupsOpen} @close=${() => (this.backupsOpen = false)}></oz-backups-sheet>`;
  }
}

customElements.define("oz-device-view", OzDeviceView);
