/**
 * Restore flow: safety backup of the device as it is → plan against the chosen backup → (user confirms) → run.
 * The package plans and verifies; this flow guarantees the safety backup comes first and keeps the step lights lit.
 */

import {
  type Backup,
  type BackupManifest,
  planRestore,
  type RestorePlan,
  runRestore,
  snapshotFromBackup,
} from "@op-zoo/core";
import type { GridTrack } from "../components/oz-slot-grid.ts";
import type { StepLight } from "../components/oz-steps.ts";
import type { BackupRecord } from "../services/backup-db.ts";
import { type AppController, message } from "../state/app.ts";

export interface RestoreParts {
  slots: boolean;
  projects: number[];
}

export interface PreparedRestore {
  record: BackupRecord;
  backup: Backup;
  safety: BackupRecord;
  plan: RestorePlan;
  parts: RestoreParts;
}

export async function prepareRestore(
  app: AppController,
  record: BackupRecord,
  parts: RestoreParts,
): Promise<PreparedRestore> {
  if (!app.opz) throw new Error("Connect the OP-Z first.");
  const backup = await app.loadBackup(record.id);
  const safety = await app.backupNow(`before restoring ${record.label || record.createdAt.slice(0, 16)}`, true);
  if (!safety) throw new Error(app.state.job?.error ?? "The safety backup failed, so nothing was restored.");
  const baseline = await app.loadBackup(safety.id);
  const plan = planRestore(snapshotFromBackup(baseline), backup, {
    slots: parts.slots,
    projects: parts.projects,
    engines: parts.slots,
  });
  return { record, backup, safety, plan, parts };
}

export function replan(app: AppController, prepared: PreparedRestore, parts: RestoreParts): Promise<PreparedRestore> {
  return app.loadBackup(prepared.safety.id).then((baseline) => ({
    ...prepared,
    parts,
    plan: planRestore(snapshotFromBackup(baseline), prepared.backup, {
      slots: parts.slots,
      projects: parts.projects,
      engines: parts.slots,
    }),
  }));
}

export function restoreSteps(plan: RestorePlan): StepLight[] {
  const steps: StepLight[] = [];
  if (plan.engines.length > 0) steps.push({ key: "engines", label: "eng", state: "off" });
  steps.push({ key: "slots", label: "slots", state: plan.slotChanges.length > 0 ? "off" : "skip" });
  for (const p of plan.projects) {
    steps.push({ key: `p${p.n}`, label: String(p.n), state: p.changed ? "off" : "skip" });
  }
  return steps;
}

export async function executeRestore(app: AppController, prepared: PreparedRestore): Promise<boolean> {
  const opz = app.opz;
  if (!opz) throw new Error("The OP-Z is no longer connected. Nothing was restored.");
  const job = app.startJob("restore", "restoring", restoreSteps(prepared.plan));
  app.updateJob(job.id, { backupId: prepared.record.id });
  try {
    const result = await app.exclusive(() =>
      runRestore(opz, prepared.plan, {
        log: app.log,
        onProgress: (p) => app.progress(job.id, p.file, p.phase, p.done, p.total),
      }),
    );
    if (!result.ok) throw result.error ?? new Error(`The restore stopped at ${result.failedAt ?? "a step"}.`);
    app.finishJob(
      job.id,
      result.restartNeeded ? "restored · switch the OP-Z off and on to load updated engines" : "restored and verified",
    );
    app.toast("Restored", "ok");
    await app.readDevice();
    return true;
  } catch (e) {
    app.failJob(job.id, e);
    app.log(`restore stopped: ${message(e)}`);
    await app.readDevice();
    return false;
  }
}

/** Slot overview of a backup, with the plan's changes marked. */
export function gridFromManifest(manifest: BackupManifest, plan?: RestorePlan): GridTrack[] {
  return manifest.summary.tracks
    .filter((t) => t.index <= 11)
    .map((t) => ({
      index: t.index,
      label: TRACK_LABELS[t.index] ?? `track ${t.index + 1}`,
      cells: t.cells.map((c) => {
        const change = plan?.slotChanges.find((x) => x.track === t.index && x.slot === c.slot);
        return {
          slot: c.slot,
          name: c.name,
          origin: c.origin,
          changed: Boolean(change),
          before: change?.before?.name,
        };
      }),
    }));
}

export const TRACK_LABELS = [
  "kick",
  "snare",
  "perc",
  "sample",
  "bass",
  "lead",
  "arp",
  "chord",
  "fx 1",
  "fx 2",
  "tape",
  "master",
];
