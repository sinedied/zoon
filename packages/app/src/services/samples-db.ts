/**
 * The samples page's work in progress, kept in this browser (IndexedDB `zoon`, meta `samples`): the drum kit, the
 * synth samples and what was picked. Audio is stored as 16-bit arrays (structured clone), so a reload finds it as left.
 */

import type { DrumKit, SynthSample } from "@zoon/core";
import { getMeta, setMeta } from "./backup-db.ts";

export interface SamplesWork {
  mode: "drum" | "synth";
  kit: DrumKit;
  key: number;
  synths: SynthSample[];
  synth: string | null;
}

export interface SamplesStorage {
  load(): Promise<SamplesWork | null>;
  save(work: SamplesWork): Promise<void>;
}

const KEY = "samples";

export const browserSamplesStorage: SamplesStorage = {
  async load() {
    return (await getMeta<SamplesWork>(KEY)) ?? null;
  },
  async save(work) {
    await setMeta(KEY, work);
  },
};

/** For tests and browsers without IndexedDB: kept in memory only. */
export function memorySamplesStorage(
  initial: SamplesWork | null = null,
): SamplesStorage & { work: SamplesWork | null } {
  return {
    work: initial,
    async load() {
      return this.work;
    },
    async save(work) {
      this.work = work;
    },
  };
}
