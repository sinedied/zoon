/**
 * The cleanup's normal-mode step: the edited registries put on the unit by the file service, as
 * settings/zoon-clean-system.json and settings/zoon-clean-user.json (the OS does nothing with those names), for the
 * update-mode cleanup to rename into place. And the rename test's two files. Only those paths: nothing else is sent.
 * Each push is proven by the skip probe (the same push again is skipped: the OP-Z holds those bytes).
 */

import { utf8 } from "../bytes.ts";
import type { Opz, ProgressFn } from "../device.ts";
import type { UploadFile } from "../session.ts";
import { TEST_CONTENT } from "./clean.ts";
import { type CleanupPlan, editRegistry, registryContent } from "./engines.ts";
import { FirmwareError, RefusedError } from "./errors.ts";
import { STAGED_UPLOADS, TEST_UPLOADS } from "./protocol.ts";

export interface StageResult {
  /** The OP-Z's serial over MIDI, when it said it. */
  serial: string | null;
  pushed: string[];
}

async function pushProven(opz: Opz, files: UploadFile[], onProgress?: ProgressFn): Promise<string[]> {
  const first = await opz.push(files, { onProgress });
  const again = await opz.push(files, { onProgress });
  const missing = files.map((f) => f.path).filter((p) => !again.skipped.includes(p));
  if (missing.length) {
    throw new FirmwareError(`the OP-Z didn't keep ${missing.join(", ")} (the same push again wasn't skipped)`);
  }
  return [...first.requested, ...first.skipped];
}

/**
 * Stages `plan`'s edited registries. Refused on another unit than `serial` (the check's), and when the OP-Z's own
 * plugs.json no longer holds what the plan was made from (the user registry's entries, less the plan's cuts, must
 * equal the staged file's).
 */
export async function stageCleanup(
  opz: Opz,
  plan: CleanupPlan,
  serial: string | null,
  onProgress?: ProgressFn,
): Promise<StageResult> {
  if (plan.edits.length === 0) throw new RefusedError("the plan changes no registry: nothing to stage");
  const settings = await opz.readSettings(onProgress);
  const seen = opz.identity?.serial || null;
  if (serial && seen && serial !== seen) throw new RefusedError(`this OP-Z is ${seen}, the plan is for ${serial}`);
  const user = plan.edits.find((e) => e.registry === "user");
  if (user) {
    const drop = { engines: new Set(user.removedEngines), plugs: new Set(user.removedPlugs) };
    let same = false;
    try {
      same = registryContent(editRegistry(settings.plugs, drop).data) === registryContent(user.after);
    } catch {
      same = false;
    }
    if (!same) throw new RefusedError("the OP-Z's plugs.json changed since the check: check again (update mode)");
  }
  const files = plan.edits.map((e) => ({ path: STAGED_UPLOADS[e.registry], data: e.after }));
  return { serial: seen, pushed: await pushProven(opz, files, onProgress) };
}

/** Stages the rename test's two files. */
export async function stageTest(opz: Opz, onProgress?: ProgressFn): Promise<StageResult> {
  const files = [
    { path: TEST_UPLOADS.a, data: utf8(TEST_CONTENT.a) },
    { path: TEST_UPLOADS.b, data: utf8(TEST_CONTENT.b) },
  ];
  const pushed = await pushProven(opz, files, onProgress);
  return { serial: opz.identity?.serial || null, pushed };
}
