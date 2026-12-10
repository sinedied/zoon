/**
 * The samples page's work, kept in this browser (IndexedDB `zoon`, meta store): the page's state and the kits'
 * index under `samples`, each drum kit under `samples-kit:<id>` so only the open one is read. Audio is stored as
 * 16-bit arrays (structured clone), so a reload finds it as left.
 */

import type { DrumKit, SynthSample } from "@zoon/core";
import { deleteMeta, getMeta, setMeta } from "./backup-db.ts";

/** A kit in the library, as its menu lists it without reading it. */
export interface KitEntry {
  id: string;
  name: string;
  /** When it last changed (ms). */
  changed: number;
  /** Keys with a sound. */
  keys: number;
  /** Its length once packed. */
  frames: number;
}

export interface SamplesWork {
  mode: "drum" | "synth";
  /** The open kit. */
  kitId: string;
  kits: KitEntry[];
  key: number;
  synths: SynthSample[];
  synth: string | null;
}

/** What was saved: this version's work, or an older one's with its one kit in it. */
export type SavedWork = Partial<SamplesWork> & { kit?: DrumKit };

export interface SamplesStorage {
  load(): Promise<SavedWork | null>;
  save(work: SamplesWork): Promise<void>;
  loadKit(id: string): Promise<DrumKit | null>;
  saveKit(id: string, kit: DrumKit): Promise<void>;
  deleteKit(id: string): Promise<void>;
}

const KEY = "samples";
const kitKey = (id: string) => `samples-kit:${id}`;

export const browserSamplesStorage: SamplesStorage = {
  async load() {
    return (await getMeta<SavedWork>(KEY)) ?? null;
  },
  async save(work) {
    await setMeta(KEY, work);
  },
  async loadKit(id) {
    return (await getMeta<DrumKit>(kitKey(id))) ?? null;
  },
  async saveKit(id, kit) {
    await setMeta(kitKey(id), kit);
  },
  async deleteKit(id) {
    await deleteMeta(kitKey(id));
  },
};

/** For tests and browsers without IndexedDB: kept in memory only. */
export function memorySamplesStorage(
  initial: SavedWork | null = null,
): SamplesStorage & { work: SavedWork | null; kits: Map<string, DrumKit> } {
  return {
    work: initial,
    kits: new Map(),
    async load() {
      return this.work;
    },
    async save(work) {
      this.work = work;
    },
    async loadKit(id) {
      return this.kits.get(id) ?? null;
    },
    async saveKit(id, kit) {
      this.kits.set(id, kit);
    },
    async deleteKit(id) {
      this.kits.delete(id);
    },
  };
}
