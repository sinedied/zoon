import {
  type DiskDir,
  type DiskSamplePlan,
  type DiskSlot,
  type PlugsFile,
  planDiskSample,
  readDiskSlots,
  TRACKS,
  writeDiskSample,
} from "@zoon/core";
import { css, html, LitElement, nothing } from "lit";
import { diskAccessNote, pickDisk } from "../../services/disk-access.ts";
import { app } from "../../state/app.ts";
import type { PackOut } from "../../state/samples.ts";
import { base } from "../../styles/shared.ts";
import "../oz-sheet.ts";

type Phase = "pick" | "slots" | "writing" | "done";

/** The plug list last read from a real OP-Z (never the demo's): it tells your samples from other packs. */
function knownPlugs(): PlugsFile | null {
  const s = app.state;
  if (s.device && s.connection.via !== "demo") return s.device.settings.plugsFile;
  return s.lastSetup?.from === "opz" ? s.lastSetup.plugsFile : null;
}

/**
 * Write a pack into a slot of the OP-Z's content-mode disk: pick the disk, then a slot of the tracks the pack goes
 * on, as the disk shows them. The write is planned first and said in words (what it replaces, what it refuses), then
 * written and read back. The OP-Z imports it when the disk is ejected.
 */
export class OzDiskSheet extends LitElement {
  static properties = {
    open: { type: Boolean },
    pack: { attribute: false },
    phase: { state: true },
    slots: { state: true },
    target: { state: true },
    plan: { state: true },
    error: { state: true },
  };
  declare open: boolean;
  declare pack: PackOut | null;
  declare phase: Phase;
  declare slots: DiskSlot[];
  declare target: DiskSlot | null;
  declare plan: DiskSamplePlan | null;
  declare error: string;

  #disk: DiskDir | null = null;

  static styles = [
    base,
    css`
      .stack {
        display: grid;
        gap: var(--s4);
      }
      ol {
        list-style: none;
        margin: 0;
        padding: 0;
      }
      section h3 {
        position: sticky;
        top: calc(-1 * var(--s5));
        z-index: 2;
        margin: 0 calc(-1 * var(--s5));
        padding: 6px var(--s5);
        background: var(--surface-2);
        font-stretch: 75%;
        font-weight: 700;
        font-size: var(--text-xs);
        letter-spacing: 0.04em;
        color: var(--ink-2);
      }
      section li + li {
        border-top: 1px solid var(--rule);
      }
      .row {
        position: relative;
        display: flex;
        align-items: center;
        gap: var(--s3);
        width: calc(100% + 2 * var(--s5));
        min-height: var(--tap);
        margin: 0 calc(-1 * var(--s5));
        padding: 0 var(--s5);
        border: 0;
        background: none;
        color: var(--ink);
        text-align: left;
        cursor: pointer;
      }
      .row:focus-visible {
        outline-offset: -2px;
      }
      @media (hover: hover) {
        .row:hover {
          --lit: color-mix(in srgb, var(--ink) 5%, var(--surface));
          z-index: 1;
          background: var(--lit);
          box-shadow:
            0 -1px 0 var(--lit),
            0 1px 0 var(--lit);
        }
      }
      .row[aria-pressed="true"] {
        z-index: 1;
        background: var(--key);
        color: var(--key-ink);
        box-shadow:
          0 -1px 0 var(--key),
          0 1px 0 var(--key);
      }
      .row b {
        flex: none;
        width: 4.5ch;
        font-stretch: 87.5%;
      }
      .row .what {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 0.8125rem;
      }
      .row .who {
        flex: none;
        margin-left: auto;
        font-size: var(--text-xs);
        color: var(--ink-3);
      }
      .row[aria-pressed="true"] .who {
        color: inherit;
        opacity: 0.7;
      }
      .row .empty {
        color: var(--ink-3);
      }
      .plan {
        display: grid;
        gap: var(--s2);
        padding: var(--s3) 0;
      }
      .plan ul {
        display: grid;
        gap: var(--s1);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .path {
        overflow-wrap: anywhere;
      }
      ol.steps {
        display: grid;
        gap: var(--s2);
        padding-left: 1.4em;
        list-style: decimal;
      }
    `,
  ];

  constructor() {
    super();
    this.open = false;
    this.pack = null;
    this.phase = "pick";
    this.slots = [];
    this.target = null;
    this.plan = null;
    this.error = "";
  }

  willUpdate(changed: Map<string, unknown>): void {
    if (changed.has("open") && this.open) {
      this.phase = this.#disk ? "slots" : "pick";
      this.target = null;
      this.plan = null;
      this.error = "";
      if (this.#disk) void this.#read();
    }
  }

  #close = () => {
    this.open = false;
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  };

  /** Read the slots again: any slot picked before is picked again, its plan made from the disk as it is now. */
  async #read() {
    this.target = null;
    this.plan = null;
    if (!this.#disk || !this.pack) return;
    try {
      this.slots = await readDiskSlots(this.#disk, this.pack.kind, knownPlugs());
      this.phase = "slots";
      this.error = "";
    } catch (e) {
      this.#disk = null;
      this.phase = "pick";
      this.error = (e as Error).message;
    }
  }

  async #pick() {
    this.error = "";
    try {
      const disk = await pickDisk();
      if (!disk) return;
      this.#disk = disk;
      await this.#read();
    } catch (e) {
      this.error = (e as Error).message;
    }
  }

  async #choose(slot: DiskSlot) {
    if (!this.#disk || !this.pack) return;
    this.target = slot;
    this.plan = null;
    const disk = this.#disk;
    try {
      const plan = await planDiskSample(disk, slot, this.pack, knownPlugs());
      // a slot picked since, or another disk, makes this plan stale
      if (this.target === slot && this.#disk === disk) this.plan = plan;
    } catch (e) {
      this.error = (e as Error).message;
    }
  }

  async #write() {
    if (!this.#disk || !this.plan) return;
    this.phase = "writing";
    this.error = "";
    try {
      await writeDiskSample(this.#disk, this.plan);
      this.phase = "done";
    } catch (e) {
      this.phase = "slots";
      await this.#read();
      this.error = (e as Error).message;
    }
  }

  #where(slot: { track: number; slot: number }): string {
    return `${TRACKS[slot.track]!.label} slot ${slot.slot}`;
  }

  #slots() {
    const tracks = [...new Set(this.slots.map((s) => s.track))];
    return tracks.map(
      (t) => html`<section aria-label=${TRACKS[t]!.label}>
        <h3>${TRACKS[t]!.label}</h3>
        <ol>
          ${this.slots
            .filter((s) => s.track === t)
            .map((s) => {
              const who =
                s.owner === "user" ? "yours" : s.owner === "pack" ? "pack" : s.owner === "unknown" ? "not known" : "";
              return html`<li>
                <button class="row" aria-pressed=${this.target === s ? "true" : "false"} @click=${() => this.#choose(s)}>
                  <b>${s.slot}</b>
                  ${s.file ? html`<span class="what">${s.label}${s.pointer ? " (also in another slot)" : ""}</span>` : html`<span class="what empty">empty</span>`}
                  ${who ? html`<span class="who">${who}</span>` : nothing}
                </button>
                ${this.target === s ? this.#plan() : nothing}
              </li>`;
            })}
        </ol>
      </section>`,
    );
  }

  #plan() {
    const p = this.plan;
    if (!p || !this.target) return nothing;
    if (p.blocked.length)
      return html`<div class="plan"><ul>${p.blocked.map((b) => html`<li class="note error">${b}</li>`)}</ul></div>`;
    if (p.unchanged.length)
      return html`<div class="plan"><p class="note">${this.#where(this.target)} already holds this pack as it is.</p></div>`;
    return html`<div class="plan">
      <p class="note">Goes in ${this.#where(this.target)} as <span class="data path">${p.path.slice(p.path.lastIndexOf("/") + 1)}</span>.</p>
      ${p.warnings.length ? html`<ul>${p.warnings.map((w) => html`<li class="note warn">${w}</li>`)}</ul>` : nothing}
    </div>`;
  }

  #body() {
    if (this.phase === "pick") {
      const note = diskAccessNote();
      return html`<div class="stack">
        <ol class="steps">
          <li>Switch the OP-Z off, then on again while holding <b>track</b>: it shows up as a disk (content mode).</li>
          <li>Pick its top folder, usually called OP-Z.</li>
          <li>Pick a slot. The OP-Z takes the pack when the disk is ejected.</li>
        </ol>
        ${note ? html`<p class="note warn">${note}</p>` : nothing}
        ${this.error ? html`<p class="note error" role="alert">${this.error}</p>` : nothing}
      </div>`;
    }
    if (this.phase === "done") {
      return html`<div class="stack">
        <p>
          Written to ${this.target ? this.#where(this.target) : "the disk"}. Eject the OP-Z disk: the OP-Z imports the pack
          and restarts.
        </p>
        <p class="note">A pack in no slot is deleted by the OP-Z, so leave it in its slot.</p>
      </div>`;
    }
    return html`<div class="stack">
      ${this.error ? html`<p class="note error" role="alert">${this.error}</p>` : nothing} ${this.#slots()}
    </div>`;
  }

  #actions() {
    if (this.phase === "pick") {
      return html`<button slot="actions" class="btn primary" ?disabled=${!!diskAccessNote()} @click=${() => this.#pick()}>
        pick the op-z disk
      </button>`;
    }
    if (this.phase === "done") {
      return html`<button slot="actions" class="btn primary" @click=${this.#close}>done</button>`;
    }
    const ready = !!this.plan && !this.plan.blocked.length && this.plan.writes.length > 0;
    return html`<button slot="actions" class="btn quiet" @click=${() => this.#pick()}>another disk</button>
      <button slot="actions" class="btn primary" ?disabled=${!ready || this.phase === "writing"} @click=${() => this.#write()}>
        ${this.phase === "writing" ? "writing…" : "write"}
      </button>`;
  }

  render() {
    const kind = this.pack?.kind === "synth" ? "synth sample" : "drum kit";
    return html`<oz-sheet
      heading="write to the op-z disk"
      subheading=${this.pack ? `${this.pack.name}, a ${kind}` : ""}
      .open=${this.open}
      @close=${this.#close}
    >
      ${this.#body()} ${this.#actions()}
    </oz-sheet>`;
  }
}

customElements.define("oz-disk-sheet", OzDiskSheet);
