import type { CatalogEntry } from "@zoon/core";
import { css, html, LitElement } from "lit";
import { addProbeSample, probeEntry, probeSample, removeProbeSample } from "../../flows/engine-samples.ts";
import { TRACK_LABELS } from "../../flows/restore.ts";
import { outdatedOnDevice, pendingUpdates, type SlotTarget } from "../../flows/sounds.ts";
import { formatDate, pickFiles } from "../../services/files.ts";
import { app } from "../../state/app.ts";
import { currentSlots, firmwareNote, slotOptions, writeBlock } from "../../state/slots.ts";
import { StoreController } from "../../state/store.ts";
import { base } from "../../styles/shared.ts";
import "../oz-backups-sheet.ts";
import "../oz-slot-keys.ts";
import "../oz-slot-picker.ts";

/** What the probe's sample may be made from (oz-sample-list's sound files, without zip). */
const SOUND_FILES = "audio/*,.aif,.aiff,.aifc,.wav,.mp3,.flac,.ogg,.m4a";

const GROUPS: Array<{ name: string; tracks: number[] }> = [
  { name: "drums", tracks: [0, 1, 2, 3] },
  { name: "synths", tracks: [4, 5, 6, 7] },
  { name: "effects", tracks: [8, 9, 10, 11] },
];

/**
 * The device: the last backup and the back-up button on top, then every slot as the OP-Z's black keys, filled with
 * what is on the device now (while it is away, as last seen). Pick curated engines or the OP-Z's own plugs, clear
 * slots, bring zoon engines up to date; the dock applies them in one tap.
 */
export class OzDeviceView extends LitElement {
  static properties = {
    picking: { state: true },
    backupsOpen: { state: true },
  };
  declare picking: number | null;
  declare backupsOpen: boolean;

  #state = new StoreController(this, app.store);
  #reading = false;
  /** Watches the track tabs' width: whether they fit decides the edge fade. */
  #tabsResize = new ResizeObserver((entries) => {
    for (const e of entries) fadeEdges(e.target as HTMLElement);
  });
  #tabs: HTMLElement | null = null;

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

      /* ── slots ── */
      .slots {
        display: grid;
        gap: var(--s5);
      }
      .slots-head {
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
        --fade-l: 0px;
        --fade-r: 0px;
        display: flex;
        gap: var(--s4);
        overflow-x: auto;
        scrollbar-width: none;
        margin: 0 calc(-1 * var(--s4));
        padding: 0 var(--s4) var(--s1);
      }
      .tabs::-webkit-scrollbar {
        display: none;
      }
      /* more tracks past an edge: the row fades out there */
      .tabs.more-l,
      .tabs.more-r {
        -webkit-mask-image: linear-gradient(
          to right,
          transparent,
          #000 var(--fade-l),
          #000 calc(100% - var(--fade-r)),
          transparent
        );
        mask-image: linear-gradient(
          to right,
          transparent,
          #000 var(--fade-l),
          #000 calc(100% - var(--fade-r)),
          transparent
        );
      }
      .tabs.more-l {
        --fade-l: 32px;
      }
      .tabs.more-r {
        --fade-r: 56px;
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

      /* ── engine samples (dev only) ── */
      .dev {
        display: grid;
        gap: var(--s3);
        padding-top: var(--s5);
        border-top: 1px solid var(--rule-strong);
      }
      .dev .act {
        flex-wrap: wrap;
        justify-content: flex-start;
      }
    `,
  ];

  constructor() {
    super();
    this.picking = null;
    this.backupsOpen = false;
  }

  /** Reads the slots on demand: connecting stays light. */
  disconnectedCallback(): void {
    this.#tabsResize.disconnect();
    this.#tabs = null;
    super.disconnectedCallback();
  }

  updated(): void {
    const tabs = this.renderRoot.querySelector<HTMLElement>(".tabs");
    if (tabs !== this.#tabs) {
      if (this.#tabs) this.#tabsResize.unobserve(this.#tabs);
      if (tabs) this.#tabsResize.observe(tabs);
      this.#tabs = tabs;
    }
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

  /** Queues every engine update with the other pending changes: "apply" sends them all at once. */
  #updateAll() {
    const { pending } = app.state;
    const ids = outdatedOnDevice(app.state, this.#catalog).map((o) => o.entry.manifest.plug.id);
    app.setPending({ edits: pending.edits, updates: new Set([...pending.updates, ...ids]) });
  }

  #backUp = () => {
    if (app.state.connection.status !== "on") app.openConnect();
    else void app.backupNow();
  };

  #backup() {
    const s = this.#state.value;
    const newest = s.backups[0];
    const demo = s.connection.via === "demo";
    const what = demo ? "demo backup" : "backup";
    const on = s.connection.status === "on";
    const running = s.job?.status === "running";
    return html`<section class="backup" aria-label="backup">
      <button
        class="last"
        aria-haspopup="dialog"
        aria-label=${newest ? `last ${what} ${formatDate(newest.createdAt)}: see the ${what}s` : `${what}s: none yet`}
        @click=${() => (this.backupsOpen = true)}
      >
        <span class="label">last ${what}</span>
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
          ? html`<p class="note slow">Reading the projects takes about 4 minutes. Use content mode for faster backups.</p>`
          : null
      }
    </section>`;
  }

  #slots() {
    const s = this.#state.value;
    if (s.connection.status === "on" && !s.device) {
      return html`<section class="slots" aria-labelledby="snd">
        <h2 id="snd">slots</h2>
        <p class="note">Reading the slots from the OP-Z…</p>
      </section>`;
    }
    const current = currentSlots(s, this.#catalog);
    const outdated = current?.live ? outdatedOnDevice(s, this.#catalog) : [];
    const pending = pendingUpdates(s.pending, outdated);
    // the updates not queued yet: the banner offers those, and goes once all are queued
    const waiting = outdated.filter((o) => !pending.has(o.entry.manifest.plug.id));
    const track = s.track;
    const changed = (t: number) =>
      this.#trackEdits(t).size > 0 ||
      (current?.cells.get(t) ?? []).some((c) => c.plugId !== null && pending.has(c.plugId));
    const cells = current?.cells.get(track) ?? [];
    const pickingCell = this.picking !== null ? (cells.find((c) => c.slot === this.picking) ?? null) : null;
    const running = s.job?.status === "running";
    const blocked = writeBlock(s);
    const os = firmwareNote(s);
    return html`<section class="slots" aria-labelledby="snd">
      <div class="slots-head">
        <h2 id="snd">slots</h2>
        ${
          current
            ? html`<div class="source">
              <span class="label"
                >${
                  current.from === "backup" && !current.live
                    ? `from your backup of ${formatDate(current.at)}`
                    : `last updated: ${updated(current.at)}`
                }</span
              >
            </div>`
            : null
        }
      </div>
      ${
        !current
          ? html`<p class="note">Connect the OP-Z to see and manage your plugs.</p>`
          : html`
            ${blocked ? html`<p class="note warn" role="alert">${blocked}</p>` : null}
            ${os ? html`<p class="note warn" role="status">${os}</p>` : null}
            ${
              waiting.length && !blocked
                ? html`<div class="updates" role="region" aria-label="engine updates">
                  <p>
                    <span class="dot yellow" aria-hidden="true"></span>
                    <span>
                      Newer in zoon:
                      ${waiting.map((o, i) => html`${i ? ", " : ""}<b>${o.entry.manifest.plug.name}</b> v${o.from} → v${o.to}`)}
                    </span>
                  </p>
                  <button class="btn small" ?disabled=${running} @click=${() => this.#updateAll()}>
                    update ${waiting.length > 1 ? "all" : waiting[0].entry.manifest.plug.name}
                  </button>
                </div>`
                : null
            }
            <div
              class="tabs"
              role="tablist"
              aria-label="tracks"
              @scroll=${(e: Event) => fadeEdges(e.currentTarget as HTMLElement)}
            >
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
              ?readonly=${blocked !== null}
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
        .community=${s.community}
        @community=${(e: CustomEvent<{ on: boolean }>) => app.setCommunity(e.detail.on)}
        @choose=${(e: CustomEvent<{ target: SlotTarget | null }>) => this.#choose(e.detail.target)}
        @close=${() => (this.picking = null)}
      ></oz-slot-picker>
    </section>`;
  }

  /** Dev only: the probe identity's sample (dev/engines/test/sample_probe/README.md). */
  #engineSamples() {
    if (!import.meta.env.DEV) return null;
    const s = this.#state.value;
    const on = s.connection.status === "on";
    const running = s.job?.status === "running";
    const entry = probeEntry(this.#catalog);
    const plug = on ? probeSample(app) : undefined;
    const add = async () => {
      const [file] = await pickFiles(SOUND_FILES, false);
      if (file) await addProbeSample(app, file);
    };
    return html`<section class="dev" aria-labelledby="dev-samples">
      <h2 id="dev-samples">engine samples <span class="label">dev</span></h2>
      <p class="note">
        ${
          entry
            ? html`A sound file as sample plug 62999 on the installed <code>host_probe</code> (sample_probe v${entry.manifest.plug.version}), then placed from a synth slot.
              ${on ? (plug ? html`Now: <code>${plug.samples}</code>.` : "None on the OP-Z.") : null}`
            : html`Build <code>dev/engines/test/sample_probe</code> to give the probe a sample.`
        }
      </p>
      <div class="act">
        <button class="btn small" ?disabled=${!on || !entry || running || !!plug} @click=${add}>
          add to host_probe
        </button>
        <button class="btn small" ?disabled=${!on || running || !plug} @click=${() => removeProbeSample(app)}>
          remove
        </button>
      </div>
    </section>`;
  }

  render() {
    return html`<h1 class="visually-hidden">device</h1>
      ${this.#backup()} ${this.#slots()} ${this.#engineSamples()}
      <oz-backups-sheet .open=${this.backupsOpen} @close=${() => (this.backupsOpen = false)}></oz-backups-sheet>`;
  }
}

/** Fades a scrolling row out at the edges where more of it sits (none when it fits). */
function fadeEdges(row: HTMLElement): void {
  const max = row.scrollWidth - row.clientWidth;
  row.classList.toggle("more-l", row.scrollLeft > 1);
  row.classList.toggle("more-r", row.scrollLeft < max - 1);
}

/** Today's time alone ("11:17"), else the date and time. */
function updated(iso: string): string {
  return formatDate(iso).replace(/^today /, "");
}

customElements.define("oz-device-view", OzDeviceView);
