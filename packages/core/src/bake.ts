/**
 * Presets that stay after a restart: op-zoo presets baked into `config/userPresets.dat` on the content-mode disk
 * (dev/docs/content.md, "Bake rules"). Plan first (which plug gets how many presets, which is skipped and why), then
 * write in place, read back, and put the previous file back on a difference. The OP-Z imports the file when the disk
 * is ejected and loads those presets at every start.
 */

import { checkOpzDisk } from "./backup/disk.ts";
import { bytesEqual } from "./bytes.ts";
import type { ProgressFn } from "./device.ts";
import { type DiskDir, readDiskFile, removeDiskFile, writeDiskFile } from "./disk.ts";
import { OpzConflictError, OpzRefusedError, OpzVerifyError } from "./errors.ts";
import {
  bakeUserPresets,
  USER_PRESETS,
  type UserPresetsBake,
  type UserPresetsEntry,
  userPresetsProblems,
} from "./formats/userpresets.ts";

/** The AppleDouble file macOS may write next to it: the OP-Z would reject it on import. */
export const USER_PRESETS_APPLEDOUBLE = "config/._userPresets.dat";

export interface DiskBakePlan extends UserPresetsBake {
  /** config/userPresets.dat as it was on the disk (null: there was none). */
  previous: Uint8Array | null;
}

export interface DiskBakeResult {
  written: boolean;
  /** Files removed from the disk (the AppleDouble file). */
  removed: string[];
  warnings: string[];
}

function same(a: Uint8Array | null, b: Uint8Array | null): boolean {
  return a === null || b === null ? a === b : bytesEqual(a, b);
}

/** Read the preset store on the OP-Z disk and plan the bake (`bakeUserPresets`). Nothing is written. */
export async function planDiskBake(disk: DiskDir, entries: readonly UserPresetsEntry[]): Promise<DiskBakePlan> {
  await checkOpzDisk(disk);
  const previous = await readDiskFile(disk, USER_PRESETS);
  return { ...bakeUserPresets(previous, entries), previous };
}

/**
 * Write a bake plan: only if the file on the disk is still the one planned from (OpzConflictError otherwise), read
 * back byte for byte, the previous file put back on a difference (OpzVerifyError). Then removes the AppleDouble file.
 */
export async function runDiskBake(
  disk: DiskDir,
  plan: DiskBakePlan,
  options: { onProgress?: ProgressFn } = {},
): Promise<DiskBakeResult> {
  const result: DiskBakeResult = { written: false, removed: [], warnings: [] };
  const progress = (phase: string, done: number) => options.onProgress?.({ phase, file: USER_PRESETS, done, total: 1 });
  if (plan.changed) {
    const problems = userPresetsProblems(plan.data);
    if (problems.length) {
      throw new OpzRefusedError(`The planned preset store is damaged: ${problems.join(" ")} Nothing was written.`, {
        details: problems,
      });
    }
    if (!same(await readDiskFile(disk, USER_PRESETS), plan.previous)) {
      throw new OpzConflictError(
        "The preset store on the OP-Z disk changed since op-zoo read it. Nothing was written: pick the disk again.",
      );
    }
    progress("write-disk", 0);
    let ok = false;
    let cause: unknown;
    try {
      await writeDiskFile(disk, USER_PRESETS, plan.data);
      progress("verify", 0);
      const back = await readDiskFile(disk, USER_PRESETS);
      ok = back !== null && bytesEqual(back, plan.data);
    } catch (e) {
      cause = e;
    }
    if (!ok) {
      let restored = false;
      try {
        if (plan.previous === null) await removeDiskFile(disk, USER_PRESETS);
        else await writeDiskFile(disk, USER_PRESETS, plan.previous);
        restored = same(await readDiskFile(disk, USER_PRESETS), plan.previous);
      } catch {
        restored = false;
      }
      throw new OpzVerifyError(
        restored
          ? "The preset store did not read back as written on the OP-Z disk, so the previous one was put back. " +
              "Nothing changed: eject the disk."
          : "The preset store did not read back as written on the OP-Z disk, and putting the previous one back " +
              `could not be confirmed. Before ejecting, put ${USER_PRESETS} from your backup back on the disk.`,
        { deviceChange: restored ? "rolled-back" : "unknown", cause },
      );
    }
    result.written = true;
    progress("write-disk", 1);
  }
  try {
    if (await removeDiskFile(disk, USER_PRESETS_APPLEDOUBLE)) result.removed.push(USER_PRESETS_APPLEDOUBLE);
  } catch (e) {
    result.warnings.push(
      `${USER_PRESETS_APPLEDOUBLE} could not be removed (${(e as Error)?.message ?? e}); the OP-Z will reject it.`,
    );
  }
  return result;
}
