/**
 * What every change plans from. With the safety backup on (the default): a quick backup, saved as "auto", stands for
 * the OP-Z. With it off: only the slot map and the plug list, read fresh; projects and the open project are not read,
 * so the snapshot has none (a restore then plans every project picked as changed; writeProject skips identical ones).
 */

import type { DeviceSnapshot } from "@op-zoo/core";
import { snapshotFromBackup } from "@op-zoo/core";
import type { BackupRecord } from "../services/backup-db.ts";
import type { AppController } from "../state/app.ts";

export interface Baseline {
  /** The safety backup made for this change, or null when the safety backup is off. */
  safety: BackupRecord | null;
  snapshot: DeviceSnapshot;
}

export async function takeBaseline(app: AppController, label: string): Promise<Baseline> {
  if (!app.opz) throw new Error("Connect the OP-Z first.");
  if (app.state.safetyBackup) {
    const safety = await app.backupNow(label, true);
    if (!safety) throw new Error(app.state.job?.error ?? "The safety backup failed, so nothing was changed.");
    return { safety, snapshot: snapshotFromBackup(await app.loadBackup(safety.id)) };
  }
  app.log(`no safety backup ${label} (turned off)`);
  const settings = await app.readSettingsNow();
  if (!settings) throw new Error(app.state.job?.error ?? "The OP-Z could not be read, so nothing was changed.");
  return { safety: null, snapshot: { settings, projects: new Map(), active: null } };
}
