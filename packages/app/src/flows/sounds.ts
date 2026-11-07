/**
 * Sounds: change what sits in the sound slots (install curated engines) and put an FX on the tape track of one
 * project. Same safety model as restore: safety backup → plan → review → run (verify + rollback in the package).
 */

import {
  type Backup,
  type CatalogEntry,
  type CatalogLookup,
  type DeviceSnapshot,
  type InstallPlan,
  planInstall,
  planTapeFx,
  planTapeRevert,
  runInstall,
  runTapeFx,
  snapshotFromBackup,
  type TapeFxPlan,
} from "@op-zoo/core";
import type { StepLight } from "../components/oz-steps.ts";
import type { BackupRecord } from "../services/backup-db.ts";
import { bundleFromCatalog } from "../services/catalog.ts";
import { type AppController, message } from "../state/app.ts";

export type SlotTarget = { kind: "engine"; entry: CatalogEntry } | { kind: "plug"; plugId: number; name: string };

export interface SlotEdit {
  track: number;
  slot: number;
  target: SlotTarget;
}

export interface PreparedInstall {
  safety: BackupRecord;
  baseline: Backup;
  snapshot: DeviceSnapshot;
  plan: InstallPlan;
}

async function safetyFirst(app: AppController, label: string): Promise<{ safety: BackupRecord; baseline: Backup }> {
  if (!app.opz) throw new Error("Connect the OP-Z first.");
  const safety = await app.backupNow(label, true);
  if (!safety) throw new Error(app.state.job?.error ?? "The safety backup failed, so nothing was changed.");
  return { safety, baseline: await app.loadBackup(safety.id) };
}

export async function prepareInstall(
  app: AppController,
  edits: SlotEdit[],
  catalog?: CatalogLookup,
): Promise<PreparedInstall> {
  for (const e of edits) if (e.target.kind === "engine") bundleFromCatalog(e.target.entry);
  const { safety, baseline } = await safetyFirst(app, "before changing sounds");
  const snapshot = snapshotFromBackup(baseline);
  const plan = planInstall(
    snapshot,
    edits.map((e) => ({
      track: e.track,
      slot: e.slot,
      target:
        e.target.kind === "engine"
          ? { kind: "engine" as const, bundle: bundleFromCatalog(e.target.entry) }
          : { kind: "plug" as const, plugId: e.target.plugId },
    })),
    { catalog, allowCaution: app.state.connection.via === "demo" },
  );
  return { safety, baseline, snapshot, plan };
}

/** Plain lines for the tape review: what goes where, which patterns switch. */
export function tapeLines(plan: TapeFxPlan, nameOf: (plugId: number) => string): string[] {
  const lines: string[] = [];
  for (const e of plan.engines) lines.push(`Sends the ${e.manifest.plug.name} engine to the OP-Z.`);
  for (const c of plan.slotChanges) lines.push(`Tape slot ${c.slot}: ${c.before.name} → ${c.after.name}.`);
  const name = plan.slotChanges.find((c) => c.after.plugId === plan.plugId)?.after.name ?? nameOf(plan.plugId);
  lines.push(
    plan.patterns.length
      ? `Project ${plan.project}: the tape track plays ${name} in pattern${plan.patterns.length > 1 ? "s" : ""} ${plan.patterns.join(", ")}.`
      : `Project ${plan.project} has no used pattern yet: open one on the OP-Z, then try again.`,
  );
  return lines;
}

export function installSteps(plan: InstallPlan): StepLight[] {
  return [
    ...plan.engines.map((e): StepLight => ({ key: "engines", label: e.manifest.plug.name.slice(0, 5), state: "off" })),
    { key: "plugs", label: "plugs", state: plan.engines.length ? "off" : "skip" },
    { key: "slots", label: "slots", state: "off" },
  ];
}

export async function executeInstall(
  app: AppController,
  prepared: PreparedInstall,
): Promise<{ ok: boolean; restart: boolean }> {
  const opz = app.opz;
  if (!opz) throw new Error("The OP-Z is no longer connected. Nothing was changed.");
  const job = app.startJob("install", "installing", installSteps(prepared.plan));
  try {
    const result = await app.exclusive(() =>
      runInstall(opz, prepared.plan, {
        allowCaution: app.state.connection.via === "demo",
        onProgress: (p) => app.progress(job.id, p.file, p.phase, p.done, p.total),
      }),
    );
    app.finishJob(job.id, "installed and verified");
    await app.readDevice();
    return { ok: true, restart: Boolean(result?.restartNeeded) };
  } catch (e) {
    app.failJob(job.id, e);
    app.log(`install stopped: ${message(e)}`);
    await app.readDevice();
    return { ok: false, restart: false };
  }
}

export interface PreparedTape {
  safety: BackupRecord;
  plan: TapeFxPlan;
}

export async function prepareTapeFx(
  app: AppController,
  project: number,
  fx: CatalogEntry | number,
): Promise<PreparedTape> {
  const { safety, baseline } = await safetyFirst(app, `before tape fx on project ${project}`);
  const plan = planTapeFx(snapshotFromBackup(baseline), {
    project,
    fx: typeof fx === "number" ? fx : bundleFromCatalog(fx),
  });
  return { safety, plan };
}

export async function prepareTapeRevert(app: AppController, project: number): Promise<PreparedTape> {
  const { safety, baseline } = await safetyFirst(app, `before tape revert on project ${project}`);
  return { safety, plan: planTapeRevert(snapshotFromBackup(baseline), { project }) };
}

export async function executeTape(app: AppController, prepared: PreparedTape): Promise<boolean> {
  const opz = app.opz;
  if (!opz) throw new Error("The OP-Z is no longer connected. Nothing was changed.");
  const job = app.startJob("tapefx", "tape", [
    { key: "engines", label: "eng", state: "off" },
    { key: "slots", label: "slots", state: "off" },
    { key: `p${prepared.plan.project}`, label: `p${prepared.plan.project}`, state: "off" },
  ]);
  try {
    await app.exclusive(() =>
      runTapeFx(opz, prepared.plan, { onProgress: (p) => app.progress(job.id, p.file, p.phase, p.done, p.total) }),
    );
    app.finishJob(job.id, "written and verified");
    await app.readDevice();
    return true;
  } catch (e) {
    app.failJob(job.id, e);
    await app.readDevice();
    return false;
  }
}
