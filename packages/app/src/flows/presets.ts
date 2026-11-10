/**
 * Presets that stay after a restart. An install sends presets to the OP-Z's memory only; for engines the install
 * added (new plugs), op-zoo can bake them into the OP-Z's own preset store (`config/userPresets.dat`) through disk
 * mode, never touching a sound the store already lists. Same safety model as the other flows: full safety backup
 * (unless turned off) → plan → confirm → write + read back + put back (in the package) → eject.
 */

import {
  addDiskToBackup,
  type Backup,
  type DiskBakePlan,
  type DiskDir,
  type InstallPlan,
  planDiskBake,
  runDiskBake,
  type UserPresetsEntry,
} from "@op-zoo/core";
import type { StepLight } from "../components/oz-steps.ts";
import { type AppController, message } from "../state/app.ts";
import { ejectDemo } from "./disk.ts";

/** The engines an install added (their plug is new on the OP-Z) that have presets: the ones op-zoo offers to keep. */
export function keepPresetsEntries(plan: Pick<InstallPlan, "engines">, added: readonly string[]): UserPresetsEntry[] {
  return plan.engines
    .filter((b) => added.includes(b.manifest.name) && b.presets.length > 0)
    .map((b) => ({ plugId: b.manifest.plug.id, name: b.manifest.plug.name || b.manifest.name, presets: b.presets }));
}

export interface PreparedKeep {
  disk: DiskDir;
  plan: DiskBakePlan;
  /** The full safety backup holding the preset store as it was, or null (safety backup off, or nothing to write). */
  backupId: string | null;
}

/** Plain lines for the review: what each engine gets, or why it is skipped. */
export function keepLines(plan: DiskBakePlan): { text: string; skipped: boolean }[] {
  const lines = plan.plugs.map((p) =>
    p.skipped
      ? { text: `${p.name}: skipped, ${p.skipped}.`, skipped: true }
      : { text: `${p.name}: ${p.baked} preset${p.baked === 1 ? "" : "s"} kept after a restart.`, skipped: false },
  );
  if (plan.changed && plan.previous === null) {
    lines.push({ text: "The OP-Z has no preset store yet: op-zoo starts one.", skipped: false });
  }
  if (!plan.changed) lines.push({ text: "Nothing to write.", skipped: true });
  return lines;
}

function keepSteps(backup: boolean): StepLight[] {
  return [
    { key: "samples", label: "samples", state: backup ? "off" : "skip" },
    { key: "config", label: "presets", state: "off" },
  ];
}

/**
 * Read the OP-Z disk and plan; if something is to be written and `usbPart` is given (safety backup on), save the
 * full safety backup first: it holds the preset store as it is. Nothing is written to the disk.
 */
export async function prepareKeepPresets(
  app: AppController,
  disk: DiskDir,
  entries: readonly UserPresetsEntry[],
  usbPart: Backup | null,
): Promise<PreparedKeep | null> {
  const job = app.startJob("disk", "keep presets · reading the disk", keepSteps(usbPart !== null));
  const onProgress = (p: { file?: string; phase: string; done: number; total: number }) =>
    app.progress(job.id, p.file, p.phase, p.done, p.total);
  try {
    const plan = await planDiskBake(disk, entries);
    let backupId: string | null = null;
    if (usbPart && plan.changed) {
      const full = await addDiskToBackup(usbPart, disk, { onProgress });
      backupId = (await app.storeBackup(full, true)).id;
    }
    app.finishJob(job.id, "read · nothing written yet", backupId ?? undefined);
    return { disk, plan, backupId };
  } catch (e) {
    app.failJob(job.id, e);
    app.log(`keeping presets stopped: ${message(e)}`);
    return null;
  }
}

/** Write the store and read it back (the previous one is put back on a difference), then eject the demo's disk. */
export async function runKeepPresets(app: AppController, prepared: PreparedKeep): Promise<boolean> {
  const job = app.startJob("disk", "keep presets · writing", keepSteps(false));
  try {
    const result = await runDiskBake(prepared.disk, prepared.plan, {
      onProgress: (p) => app.progress(job.id, p.file, p.phase, p.done, p.total),
    });
    for (const w of result.warnings) app.log(`warning: ${w}`);
    for (const r of result.removed) app.log(`removed ${r} (a macOS file the OP-Z would reject)`);
    ejectDemo(app);
    app.finishJob(
      job.id,
      app.demo
        ? "written and read back · the demo OP-Z took them and restarted"
        : "written and read back · eject the disk",
      prepared.backupId ?? undefined,
    );
    return true;
  } catch (e) {
    app.failJob(job.id, e);
    app.log(`keeping presets stopped: ${message(e)}`);
    return false;
  }
}

/** Stop before writing: the demo ejects its disk (a real OP-Z waits for the user to eject it). */
export function cancelKeepPresets(app: AppController): void {
  ejectDemo(app);
}
