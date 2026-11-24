/**
 * Sounds: change what sits in the sound slots (install curated engines). Same safety model as restore: baseline (the
 * safety backup, unless turned off) → plan → review → run (verify + rollback in the package).
 */

import {
  type CatalogEntry,
  type CatalogLookup,
  type DeviceSnapshot,
  enginePath,
  type InstallPlan,
  planInstall,
  runInstall,
} from "@zoon/core";
import type { StepLight } from "../components/oz-steps.ts";
import type { BackupRecord } from "../services/backup-db.ts";
import { bundleFromCatalog } from "../services/catalog.ts";
import { type AppController, message } from "../state/app.ts";
import { takeBaseline } from "./baseline.ts";

/** What a slot gets: a zoon engine (installed if needed), a sound already on the OP-Z, or nothing. */
export type SlotTarget =
  | { kind: "engine"; entry: CatalogEntry }
  | { kind: "plug"; plugId: number; name: string; icon?: string }
  | { kind: "empty" };

export interface SlotEdit {
  track: number;
  slot: number;
  target: SlotTarget;
}

export interface PreparedInstall {
  /** The safety backup, or null when it is turned off. */
  safety: BackupRecord | null;
  snapshot: DeviceSnapshot;
  plan: InstallPlan;
}

export async function prepareInstall(
  app: AppController,
  edits: SlotEdit[],
  catalog?: CatalogLookup,
  updates: readonly CatalogEntry[] = [],
): Promise<PreparedInstall> {
  for (const e of edits) if (e.target.kind === "engine") bundleFromCatalog(e.target.entry);
  for (const u of updates) bundleFromCatalog(u);
  const { safety, snapshot } = await takeBaseline(app, "before changing sounds");
  const plan = planInstall(
    snapshot,
    edits.map((e) => ({
      track: e.track,
      slot: e.slot,
      target:
        e.target.kind === "engine"
          ? { kind: "engine" as const, bundle: bundleFromCatalog(e.target.entry) }
          : e.target.kind === "plug"
            ? { kind: "plug" as const, plugId: e.target.plugId }
            : { kind: "empty" as const },
    })),
    {
      catalog,
      allowCaution: app.state.connection.via === "demo",
      updates: updates.map(bundleFromCatalog),
    },
  );
  return { safety, snapshot, plan };
}

export function installSteps(plan: InstallPlan): StepLight[] {
  return [
    ...plan.engines.map(
      (e): StepLight => ({ key: enginePath(e.manifest.name), label: e.manifest.plug.name.slice(0, 5), state: "off" }),
    ),
    { key: "plugs", label: "plugs", state: plan.engines.length ? "off" : "skip" },
    { key: "slots", label: "slots", state: plan.changes.length ? "off" : "skip" },
  ];
}

export interface InstallOutcome {
  ok: boolean;
  /** An engine already on the OP-Z changed: it must restart. */
  restart: boolean;
  /** Engines whose plug was new on the OP-Z (not an update). */
  added: string[];
}

export async function executeInstall(app: AppController, prepared: PreparedInstall): Promise<InstallOutcome> {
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
    return { ok: true, restart: Boolean(result?.restartNeeded), added: result?.added ?? [] };
  } catch (e) {
    app.failJob(job.id, e);
    app.log(`install stopped: ${message(e)}`);
    await app.readDevice();
    return { ok: false, restart: false, added: [] };
  }
}
