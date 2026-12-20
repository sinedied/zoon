/**
 * Slots: change which plug sits in each slot (installing curated engines) in one tap: read the slot map → plan → write
 * (engines, then the slot map, each verified by reading back, rolled back on a difference) → read again. Nothing is
 * written when the plan finds a problem. One job, one progress bar.
 */

import {
  type CatalogEntry,
  type CatalogLookup,
  type InstallPlan,
  NOTHING_CHANGED,
  outdatedEngines,
  planInstall,
  runInstall,
  SLOT_CONFIGURATION,
} from "@zoon/core";
import { bundleFromCatalog } from "../services/catalog.ts";
import type { AppController, AppState, Pending } from "../state/app.ts";
import { type Stage, sendStage, settingsStage, WEIGHT } from "../state/progress.ts";

/** What a slot gets: a zoon engine (installed if needed), a plug already on the OP-Z, or nothing. */
export type SlotTarget =
  | { kind: "engine"; entry: CatalogEntry }
  | { kind: "plug"; plugId: number; name: string; icon?: string }
  | { kind: "empty" };

export interface SlotEdit {
  track: number;
  slot: number;
  target: SlotTarget;
}

/** The share of the bar the first read takes before the plan says what else runs. */
const READ_SHARE = 0.12;

/** The stages a plan runs through, then the read that refreshes the page. */
export function installStages(plan: InstallPlan): Stage[] {
  const stages: Stage[] = [];
  if (plan.engines.length) {
    stages.push(settingsStage(), sendStage("install", WEIGHT.engine * plan.engines.length), settingsStage("verify"));
  }
  if (plan.changes.length) {
    stages.push(settingsStage(), sendStage("write", WEIGHT.slotMap, SLOT_CONFIGURATION), settingsStage("verify"));
  }
  stages.push(settingsStage());
  return stages;
}

/** The engines on the OP-Z with a newer version in the catalog (none without a live read). */
export function outdatedOnDevice(state: AppState, catalog: readonly CatalogEntry[]) {
  return state.device ? outdatedEngines(state.device.settings.plugsFile, catalog) : [];
}

/** Plug ids of the engines the pending changes bring up to date: queued updates, or placed in another slot. */
export function pendingUpdates(pending: Pending, outdated: { entry: CatalogEntry }[]): Set<number> {
  const ids = new Set(outdated.map((o) => o.entry.manifest.plug.id));
  const out = new Set([...pending.updates].filter((id) => ids.has(id)));
  for (const t of pending.edits.values()) {
    if (t.kind === "engine" && ids.has(t.entry.manifest.plug.id)) out.add(t.entry.manifest.plug.id);
  }
  return out;
}

/** "2 slots will change · 1 engine will update", or "" when nothing is pending. */
export function pendingSummary(state: AppState, catalog: readonly CatalogEntry[]): string {
  const edits = state.pending.edits.size;
  const updates = pendingUpdates(state.pending, outdatedOnDevice(state, catalog)).size;
  return [
    edits ? `${plural(edits, "slot", "slots")} will change` : "",
    updates ? `${plural(updates, "engine", "engines")} will update` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Applies the pending changes in one go; clears them once the OP-Z holds them. */
export async function applyPending(app: AppController): Promise<boolean> {
  if (app.state.connection.status !== "on") {
    app.openConnect();
    return false;
  }
  const entries = app.catalog;
  const { pending } = app.state;
  const edits: SlotEdit[] = [...pending.edits].map(([key, target]) => {
    const [track, slot] = key.split(":").map(Number);
    return { track, slot, target };
  });
  const updates = outdatedOnDevice(app.state, entries)
    .filter((o) => pending.updates.has(o.entry.manifest.plug.id))
    .map((o) => o.entry);
  const lookup: CatalogLookup = (id) => entries.find((e) => e.manifest.plug.id === id)?.manifest;
  const ok = await applySounds(app, edits, lookup, updates);
  if (ok) app.resetPending();
  return ok;
}

/** Read, plan and write slot changes and engine updates as one job. */
export async function applySounds(
  app: AppController,
  edits: SlotEdit[],
  catalog?: CatalogLookup,
  updates: readonly CatalogEntry[] = [],
): Promise<boolean> {
  const opz = app.opz;
  if (!opz || app.busy) return false;
  const job = app.startJob("install", "changing slots", "reading the slot map…");
  const demo = app.state.connection.via === "demo";
  return app.exclusive(async () => {
    try {
      const bundles = edits.map((e) => (e.target.kind === "engine" ? bundleFromCatalog(e.target.entry) : null));
      const updated = updates.map(bundleFromCatalog);
      const { settings } = await app.readNow(app.track(job.id, [settingsStage()], 0, READ_SHARE));
      const plan = planInstall(
        { settings },
        edits.map((e, i) => ({
          track: e.track,
          slot: e.slot,
          target:
            e.target.kind === "engine"
              ? { kind: "engine" as const, bundle: bundles[i]! }
              : e.target.kind === "plug"
                ? { kind: "plug" as const, plugId: e.target.plugId }
                : { kind: "empty" as const },
        })),
        { catalog, allowCaution: demo, updates: updated },
      );
      for (const w of plan.warnings) app.log(`plan: ${w}`);
      if (plan.problems.length)
        throw new Error(`This change can't be made: ${plan.problems.join(" ")} ${NOTHING_CHANGED}`);
      if (plan.changes.length === 0 && plan.engines.length === 0) {
        app.finishJob(job.id, "nothing to change: your OP-Z already has these");
        return true;
      }
      const onProgress = app.track(job.id, installStages(plan));
      const result = await runInstall(opz, plan, { allowCaution: demo, onProgress });
      await app.readNow(onProgress);
      const notes = [...plan.warnings];
      if (result.restartNeeded) notes.unshift("An engine got a new version: switch the OP-Z off and on so it loads.");
      if (result.referenceGenome?.length) {
        notes.push(
          `Your OP-Z didn't say its serial number: ${result.referenceGenome.join(", ")} plays its reference sound, not your OP-Z's own.`,
        );
      }
      app.finishJob(job.id, "slots changed and checked", { notes });
      return true;
    } catch (e) {
      app.failJob(job.id, e);
      await app.readNow().catch(() => {});
      return false;
    }
  });
}
