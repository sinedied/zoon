/**
 * The OP-Z's slot layout as last read over USB, kept in this browser (IndexedDB meta `last-setup`) so the Sounds view
 * shows it while the OP-Z is away. Never the demo's.
 */

import { type DeviceSettings, type PlugsFile, parsePlugs, parseSlotMap, type SlotMap } from "@zoon/core";
import { getMeta, setMeta } from "./backup-db.ts";

export interface LastSetup {
  slotMap: SlotMap;
  plugsFile: PlugsFile;
  /** ISO time it was read (or the backup made). */
  at: string;
  /** Read from the OP-Z, or taken from the newest backup when no read was kept yet. */
  from: "opz" | "backup";
  /** The backup it was taken from. */
  backupId?: string;
}

interface StoredSetup {
  slotConfiguration: Uint8Array;
  plugs: Uint8Array;
  at: string;
}

const KEY = "last-setup";

export async function loadLastSetup(): Promise<LastSetup | null> {
  const stored = await getMeta<StoredSetup>(KEY);
  if (!stored) return null;
  return {
    slotMap: parseSlotMap(stored.slotConfiguration),
    plugsFile: parsePlugs(stored.plugs),
    at: stored.at,
    from: "opz",
  };
}

export async function saveLastSetup(settings: DeviceSettings, at: string): Promise<void> {
  await setMeta(KEY, {
    slotConfiguration: settings.slotConfiguration,
    plugs: settings.plugs,
    at,
  } satisfies StoredSetup);
}
