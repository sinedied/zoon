/**
 * Restore in one tap: read the slot map → plan against the backup (the parts picked) → write (engines, slot map,
 * projects with the open one last) and check (engines and slots by reading back, rolled back on a difference,
 * projects by the OP-Z's CRC with the skip probe) → read again. Nothing is written when the plan is blocked. The
 * projects are not read first: every one picked ends up as the backup's copy (the OP-Z skips identical ones). One
 * job, one progress bar.
 */

import { isDemoBackup, NOTHING_CHANGED, planRestore, type RestorePlan, runRestore } from "@zoon/core";
import type { BackupRecord } from "../services/backup-db.ts";
import type { AppController } from "../state/app.ts";
import { projectsStage, type Stage, sendStage, settingsStage, WEIGHT } from "../state/progress.ts";

export interface RestoreParts {
  slots: boolean;
  projects: number[];
}

/** The stages a plan runs through, then the read that refreshes the page. */
export function restoreStages(plan: RestorePlan): Stage[] {
  const stages: Stage[] = [];
  if (plan.engines.length) {
    stages.push(settingsStage(), sendStage("install", WEIGHT.engine * plan.engines.length), settingsStage("verify"));
  }
  if (plan.slotChanges.length) {
    stages.push(settingsStage(), sendStage("write", WEIGHT.slotMap), settingsStage("verify"));
  }
  const projects = plan.projects.filter((p) => p.changed).length;
  if (projects) stages.push(projectsStage(projects, "write"));
  stages.push(settingsStage());
  return stages;
}

/** The first read's share of the bar, from what was picked (the projects take most of the time). */
function readShare(parts: RestoreParts): number {
  const rest = (parts.slots ? 4 * WEIGHT.settings : 0) + parts.projects.length * WEIGHT.project;
  return WEIGHT.settings / (WEIGHT.settings + rest);
}

export async function restoreBackup(app: AppController, record: BackupRecord, parts: RestoreParts): Promise<boolean> {
  if (app.state.connection.status !== "on") {
    app.openConnect();
    return false;
  }
  const opz = app.opz;
  if (!opz || app.busy) return false;
  const job = app.startJob("restore", "restoring", "reading the slot map…");
  return app.exclusive(async () => {
    try {
      const backup = await app.loadBackup(record.id);
      if (app.state.connection.via !== "demo" && isDemoBackup(backup)) {
        throw new Error(
          `This is a backup of the demo OP-Z, not of yours: it can't go on a real OP-Z. ${NOTHING_CHANGED}`,
        );
      }
      const { settings } = await app.readNow(app.track(job.id, [settingsStage()], 0, readShare(parts)));
      const plan = planRestore({ settings, projects: new Map(), active: null }, backup, {
        slots: parts.slots,
        projects: parts.projects,
        engines: parts.slots,
      });
      for (const w of plan.warnings) app.log(`plan: ${w}`);
      if (plan.blocked.length) throw new Error(`This restore can't run: ${plan.blocked.join(" ")} ${NOTHING_CHANGED}`);
      const projects = plan.projects.filter((p) => p.changed).length;
      if (plan.slotChanges.length === 0 && plan.engines.length === 0 && projects === 0) {
        app.finishJob(job.id, "nothing to change: the OP-Z already matches this backup");
        return true;
      }
      const onProgress = app.track(job.id, restoreStages(plan));
      const result = await runRestore(opz, plan, { log: app.log, onProgress });
      if (!result.ok) throw result.error ?? new Error(`The restore stopped at ${result.failedAt ?? "a step"}.`);
      await app.readNow(onProgress);
      const notes = [...plan.warnings];
      if (result.restartNeeded) notes.unshift("An engine got a new version: switch the OP-Z off and on so it loads.");
      app.finishJob(job.id, "restored and checked", { notes });
      app.log(`restored ${record.id}: ${result.applied.projects.length} project(s), slots ${result.applied.slots}`);
      return true;
    } catch (e) {
      app.failJob(job.id, e);
      await app.readNow().catch(() => {});
      return false;
    }
  });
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
