import {
  type DiskDir,
  type DiskSampleItem,
  type DiskSamplesPlan,
  type DiskSlot,
  type PackKind,
  type PlugsFile,
  packTracks,
  planDiskSamples,
  readDiskSlots,
  TRACKS,
  writeDiskSamples,
} from "@zoon/core";
import { css, html, LitElement, nothing } from "lit";
import { diskAccessNote, pickDisk } from "../../services/disk-access.ts";
import { app } from "../../state/app.ts";
import type { PackOut } from "../../state/samples.ts";
import { base } from "../../styles/shared.ts";
import "../oz-sheet.ts";

type Phase = "pick" | "map" | "writing" | "done";
type Target = { track: number; slot: number };

/** The plug list last read from a real OP-Z (never the demo's): it tells your samples from other packs. */
function knownPlugs(): PlugsFile | null {
  const s = app.state;
  if (s.device && s.connection.via !== "demo") return s.device.settings.plugsFile;
  return s.lastSetup?.from === "opz" ? s.lastSetup.plugsFile : null;
}

/**
 * Write packs into slots of the OP-Z's content-mode disk: pick the disk, then for each pack (the kit, or each synth
 * sample) the slot it goes in, on the tracks that take it, the slots as the disk shows them (empty, a pack, yours).
 * A slot that will change wears the yellow ring, the name there struck through. The write is planned from the disk
 * as it is (what it replaces, what it refuses), then written and read back. The OP-Z takes the packs on eject.
 */
export class OzWriteSheet extends LitElement {
  static properties = {
    open: { type: Boolean },
    packs: { attribute: false },
    phase: { state: true },
    slots: { state: true },
    picked: { state: true },
    targets: { state: true },
    plan: { state: true },
    error: { state: true },
    written: { state: true },
  };
  declare open: boolean;
  declare packs: PackOut[];
  declare phase: Phase;
  declare slots: DiskSlot[];
  /** The pack a slot pick goes to. */
  declare picked: string;
  /** Pack id → its slot. */
  declare targets: ReadonlyMap<string, Target>;
  declare plan: DiskSamplesPlan | null;
  declare error: string;
  declare written: number;

  #disk: DiskDir | null = null;
  #planning = 0;

  static styles = [
    base,
    css`
      .steps {
        display: grid;
        gap: var(--s2);
        margin: 0;
        padding-left: 1.4em;
      }
      .map {
        display: grid;
        grid-template-columns: minmax(0, 260px) minmax(0, 1fr);
        gap: var(--s5);
        align-items: start;
      }
      @media (max-width: 759px) {
        .map {
          grid-template-columns: minmax(0, 1fr);
        }
      }
      .packs {
        list-style: none;
        margin: 0;
        padding: 0;
        border-top: 1px solid var(--rule);
      }
      .pack {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: center;
        gap: var(--s2);
        width: 100%;
        min-height: var(--tap);
        padding: 0 var(--s2);
        border: 0;
        border-bottom: 1px solid var(--rule);
        background: transparent;
        color: var(--ink);
        text-align: left;
        font: inherit;
        cursor: pointer;
      }
      .pack:hover {
        background: var(--surface-2);
      }
      .pack[aria-pressed="true"] {
        background: var(--key);
        color: var(--key-ink);
        border-bottom-color: var(--key);
      }
      .pack b {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-weight: 600;
        font-size: var(--text-sm);
      }
      .to {
        font-stretch: 75%;
        font-weight: 600;
        font-size: var(--text-xs);
        color: var(--ink-3);
      }
      .to.set {
        color: var(--ink);
      }
      .pack[aria-pressed="true"] .to {
        color: inherit;
        opacity: 0.75;
      }
      .tracks {
        display: grid;
        gap: var(--s3);
      }
      .track {
        display: grid;
        grid-template-columns: 48px repeat(10, minmax(0, 1fr));
        gap: var(--s1);
        align-items: stretch;
      }
      .track > b {
        align-self: center;
        font-stretch: 87.5%;
        font-weight: 700;
        font-size: var(--text-sm);
      }
      @media (max-width: 759px) {
        .track {
          grid-template-columns: repeat(5, minmax(0, 1fr));
        }
        .track > b {
          grid-column: 1 / -1;
        }
      }
      /* a slot as the device page draws them: a black key, your own sample (or one zoon can't name) hatched, an empty one outlined */
      .slot {
        display: grid;
        align-content: space-between;
        min-width: 0;
        height: 50px;
        padding: 4px 5px;
        border: 0;
        border-radius: 6px;
        background: var(--key);
        color: var(--key-ink);
        text-align: left;
        font: inherit;
        cursor: pointer;
        box-shadow: inset 0 -2px 0 rgb(0 0 0 / 0.35);
      }
      .slot i {
        font-style: normal;
        font-stretch: 75%;
        font-weight: 700;
        font-size: 0.625rem;
        opacity: 0.7;
      }
      .slot em {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-style: normal;
        font-stretch: 75%;
        font-weight: 600;
        font-size: 0.6875rem;
        line-height: 1.15;
      }
      .slot s {
        display: block;
        opacity: 0.55;
      }
      .slot.empty {
        background: transparent;
        color: var(--ink-3);
        box-shadow: inset 0 0 0 1px var(--rule);
      }
      .slot.yours {
        background-image: repeating-linear-gradient(
          -45deg,
          transparent 0 5px,
          color-mix(in srgb, var(--key-ink) 16%, transparent) 5px 6.5px
        );
      }
      .slot.change {
        background: var(--key);
        color: var(--key-ink);
        box-shadow: 0 0 0 3px var(--yellow-fill);
      }
      .slot:focus-visible {
        outline: 2px solid var(--focus);
        outline-offset: 3px;
      }
      .notes {
        display: grid;
        gap: var(--s1);
        margin: var(--s4) 0 0;
        padding: 0;
        list-style: none;
      }
      .summary {
        display: inline-flex;
        align-items: center;
        gap: var(--s2);
        margin-right: auto;
        font-size: var(--text-sm);
        color: var(--ink-2);
      }
    `,
  ];

  constructor() {
    super();
    this.open = false;
    this.packs = [];
    this.phase = "pick";
    this.slots = [];
    this.picked = "";
    this.targets = new Map();
    this.plan = null;
    this.error = "";
    this.written = 0;
  }

  get #kind(): PackKind {
    return this.packs[0]?.kind ?? "drum";
  }

  willUpdate(changed: Map<string, unknown>): void {
    if (changed.has("open") && this.open) {
      this.targets = new Map();
      this.picked = this.packs[0]?.id ?? "";
      this.plan = null;
      this.error = "";
      this.phase = this.#disk ? "map" : "pick";
      if (this.#disk) void this.#read();
    }
  }

  #close = () => {
    this.open = false;
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  };

  /** Read the slots again; the slots picked are planned again from the disk as it is now. */
  async #read(): Promise<void> {
    if (!this.#disk) return;
    try {
      this.slots = await readDiskSlots(this.#disk, this.#kind, knownPlugs());
      this.phase = "map";
      await this.#replan();
    } catch (e) {
      this.#disk = null;
      this.phase = "pick";
      this.error = (e as Error).message;
    }
  }

  async #pick(): Promise<void> {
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

  #items(): DiskSampleItem[] {
    return this.packs.flatMap((p) => {
      const t = this.targets.get(p.id);
      return t ? [{ ...t, pack: p }] : [];
    });
  }

  async #replan(): Promise<void> {
    const disk = this.#disk;
    const items = this.#items();
    const run = ++this.#planning;
    if (!disk || !items.length) {
      this.plan = null;
      return;
    }
    try {
      const plan = await planDiskSamples(disk, items, knownPlugs());
      // a pick since, or another disk, makes this plan stale
      if (run === this.#planning && this.#disk === disk) this.plan = plan;
    } catch (e) {
      this.error = (e as Error).message;
    }
  }

  /** A slot pressed: the picked pack goes there (another pack there leaves it), or leaves it if it was there. */
  #assign(slot: DiskSlot): void {
    if (!this.picked) return;
    const targets = new Map(this.targets);
    const here = [...targets].find(([, t]) => t.track === slot.track && t.slot === slot.slot)?.[0];
    if (here === this.picked) targets.delete(this.picked);
    else {
      if (here) targets.delete(here);
      targets.set(this.picked, { track: slot.track, slot: slot.slot });
      // on to the next pack with no slot yet
      const next = this.packs.find((p) => !targets.has(p.id));
      if (next) this.picked = next.id;
    }
    this.targets = targets;
    void this.#replan();
  }

  async #write(): Promise<void> {
    if (!this.#disk || !this.plan) return;
    this.phase = "writing";
    this.error = "";
    try {
      const result = await writeDiskSamples(this.#disk, this.plan);
      this.written = result.written.length;
      this.phase = "done";
    } catch (e) {
      this.phase = "map";
      await this.#read();
      this.error = (e as Error).message;
    }
  }

  #where(t: Target): string {
    return `${TRACKS[t.track]!.label} ${t.slot}`;
  }

  #slot(slot: DiskSlot) {
    const owner = [...this.targets].find(([, t]) => t.track === slot.track && t.slot === slot.slot)?.[0];
    const coming = owner ? this.packs.find((p) => p.id === owner) : undefined;
    const label = slot.file ? slot.label : "";
    if (coming) {
      return html`<button class="slot change" aria-label="${this.#where(slot)}: ${coming.name}${label ? `, in place of ${label}` : ""}" @click=${() => this.#assign(slot)}>
        <i>${slot.slot}</i><em>${label ? html`<s>${label}</s>` : nothing}${coming.name}</em>
      </button>`;
    }
    // a pack zoon can't name is taken for yours, as the plan does
    const yours = slot.owner === "user" || slot.owner === "unknown";
    return html`<button
      class="slot ${slot.file ? "" : "empty"} ${yours ? "yours" : ""}"
      aria-label="${this.#where(slot)}: ${label || "empty"}${yours ? ", yours" : ""}"
      @click=${() => this.#assign(slot)}
    >
      <i>${slot.slot}</i><em>${label || "empty"}</em>
    </button>`;
  }

  #map() {
    const tracks = packTracks(this.#kind);
    const plan = this.plan;
    return html`<div class="map">
        <ol class="packs" aria-label=${this.#kind === "drum" ? "the kit" : "synth samples"}>
          ${this.packs.map((p) => {
            const t = this.targets.get(p.id);
            return html`<li>
              <button class="pack" aria-pressed=${p.id === this.picked ? "true" : "false"} @click=${() => (this.picked = p.id)}>
                <b>${p.name}</b><span class="to ${t ? "set" : ""}">${t ? `→ ${this.#where(t)}` : "not written"}</span>
              </button>
            </li>`;
          })}
        </ol>
        <div class="tracks">
          ${tracks.map(
            (track) => html`<div class="track" role="group" aria-label=${TRACKS[track]!.label}>
              <b>${TRACKS[track]!.label}</b>
              ${this.slots.filter((s) => s.track === track).map((s) => this.#slot(s))}
            </div>`,
          )}
        </div>
      </div>
      ${
        plan && (plan.blocked.length || plan.warnings.length)
          ? html`<ul class="notes">
            ${plan.blocked.map((b) => html`<li class="note error">${b}</li>`)}
            ${plan.warnings.map((w) => html`<li class="note warn">${w}</li>`)}
          </ul>`
          : nothing
      }
      ${this.error ? html`<p class="note error" role="alert">${this.error}</p>` : nothing}`;
  }

  #body() {
    if (this.phase === "pick") {
      const note = diskAccessNote();
      return html`<ol class="steps">
          <li>Switch the OP-Z off, then on again while holding <b>track</b>: it shows up as a disk (content mode).</li>
          <li>Pick its top folder, usually called OP-Z.</li>
          <li>Pick where each ${this.#kind === "drum" ? "kit" : "sample"} goes. The OP-Z takes them when the disk is ejected.</li>
        </ol>
        ${note ? html`<p class="note warn">${note}</p>` : nothing}
        ${this.error ? html`<p class="note error" role="alert">${this.error}</p>` : nothing}`;
    }
    if (this.phase === "done") {
      return html`<p>
          ${this.written === 1 ? "1 pack is" : `${this.written} packs are`} on the OP-Z disk. Eject it: the OP-Z
          imports them and restarts.
        </p>
        <p class="note">A pack in no slot is deleted by the OP-Z, so leave them in their slots.</p>`;
    }
    return this.#map();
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
    const plan = this.plan;
    const n = plan?.writes.length ?? 0;
    const ready = !!plan && !plan.blocked.length && n > 0;
    return html`<span slot="actions" class="summary">
        ${n ? html`<span class="dot yellow" aria-hidden="true"></span>${n === 1 ? "1 slot will change" : `${n} slots will change`}` : nothing}
      </span>
      <button slot="actions" class="btn quiet" @click=${() => this.#pick()}>another disk</button>
      <button slot="actions" class="btn primary" ?disabled=${!ready || this.phase === "writing"} @click=${() => this.#write()}>
        ${this.phase === "writing" ? "writing…" : n > 1 ? `write ${n}` : "write"}
      </button>`;
  }

  render() {
    return html`<oz-sheet
      ?wide=${this.phase === "map" || this.phase === "writing"}
      heading="write to the op-z disk"
      subheading=${this.phase === "map" ? `pick a ${this.#kind === "drum" ? "kit" : "sample"}, then the slot it goes in` : ""}
      .open=${this.open}
      @close=${this.#close}
    >
      ${this.#body()} ${this.#actions()}
    </oz-sheet>`;
  }
}

customElements.define("oz-write-sheet", OzWriteSheet);
