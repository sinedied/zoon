/**
 * Restore flow: baseline of the device as it is (the safety backup, unless turned off) → plan against the chosen
 * backup → (user confirms) → run. The package plans and verifies; this flow takes the baseline first and keeps the
 * step lights lit.
 */

import {
  type Backup,
  type BackupManifest,
  type DeviceSnapshot,
  planRestore,
  type RestorePlan,
  runRestore,
  teDisplayName,
} from "@zoon/core";
import type { GridTrack } from "../components/oz-slot-grid.ts";
import type { StepLight } from "../components/oz-steps.ts";
import type { BackupRecord } from "../services/backup-db.ts";
import { type AppController, message } from "../state/app.ts";
import { takeBaseline } from "./baseline.ts";

export interface RestoreParts {
  slots: boolean;
  projects: number[];
}

export interface PreparedRestore {
  record: BackupRecord;
  backup: Backup;
  /** The safety backup, or null when it is turned off (then `snapshot` has no projects: every one picked counts as changed). */
  safety: BackupRecord | null;
  snapshot: DeviceSnapshot;
  plan: RestorePlan;
  parts: RestoreParts;
}

function planFor(snapshot: DeviceSnapshot, backup: Backup, parts: RestoreParts): RestorePlan {
  return planRestore(snapshot, backup, { slots: parts.slots, projects: parts.projects, engines: parts.slots });
}

export async function prepareRestore(
  app: AppController,
  record: BackupRecord,
  parts: RestoreParts,
): Promise<PreparedRestore> {
  if (!app.opz) throw new Error("Connect the OP-Z first.");
  const backup = await app.loadBackup(record.id);
  const label = `before restoring ${record.label || record.createdAt.slice(0, 16)}`;
  const { safety, snapshot } = await takeBaseline(app, label);
  return { record, backup, safety, snapshot, plan: planFor(snapshot, backup, parts), parts };
}

export function replan(prepared: PreparedRestore, parts: RestoreParts): PreparedRestore {
  return { ...prepared, parts, plan: planFor(prepared.snapshot, prepared.backup, parts) };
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

/** Slot overview of a backup, with the plan's changes marked. TE's sounds by their guide names (older backups kept files). */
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
          name: c.origin === "te" ? teDisplayName(c.name) : c.name,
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
