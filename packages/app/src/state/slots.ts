/** The slots as they are now: live from the OP-Z when connected, else from the newest backup. */

import { type CatalogEntry, outdatedEngines, slotGrid } from "@op-zoo/core";
import type { KeyCell } from "../components/oz-slot-keys.ts";
import type { AppState } from "./app.ts";

export interface CurrentSlots {
  cells: Map<number, KeyCell[]>;
  live: boolean;
  at: string;
}

export function currentSlots(state: AppState, catalog: readonly CatalogEntry[]): CurrentSlots | null {
  if (state.device) {
    const { slotMap, plugsFile } = state.device.settings;
    const lookup = (id: number) => catalog.find((e) => e.manifest.plug.id === id)?.manifest;
    const grid = slotGrid(slotMap, plugsFile, lookup);
    const updates = new Map(
      outdatedEngines(plugsFile, catalog).map((o) => [o.entry.manifest.plug.id, { from: o.from, to: o.to }]),
    );
    const cells = new Map<number, KeyCell[]>();
    grid.forEach((row, track) => {
      cells.set(
        track,
        row.map((c) => {
          const update = c.plugId === null ? undefined : updates.get(c.plugId);
          return { slot: c.slot, plugId: c.plugId, name: c.name, origin: c.origin, ...(update ? { update } : {}) };
        }),
      );
    });
    return { cells, live: true, at: state.device.readAt };
  }
  const latest = state.backups[0];
  if (!latest) return null;
  const cells = new Map<number, KeyCell[]>();
  for (const t of latest.manifest.summary.tracks)
    cells.set(
      t.index,
      t.cells.map((c) => ({ ...c })),
    );
  return { cells, live: false, at: latest.createdAt };
}
