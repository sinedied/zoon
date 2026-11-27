import { bytesEqual, utf8 } from "../bytes.ts";
import { crc32 } from "../crc32.ts";
import type { ProgressFn } from "../device.ts";
import { type DiskDir, getDir, listDir, readDiskFile } from "../disk.ts";
import { BackupError } from "../errors.ts";
import { projectPath, projectProblems } from "../formats/project.ts";
import { fileStem, isUserSample } from "../formats/settings.ts";
import { parseUserPresets } from "../formats/userpresets.ts";
import { SAMPLE_FOLDER_TRACKS, sampleSlotFolder } from "../trackrules.ts";
import { PROJECT_COUNT, SLOTS_PER_TRACK } from "../tracks.ts";
import {
  type Backup,
  type BackupDiskSlot,
  backupSettings,
  DISK_CONFIG_FILES,
  DISK_PREFIX,
  fileEntries,
  summarize,
} from "./manifest.ts";
import { isSamplesWarning } from "./quick.ts";

/** Throws BackupError unless `disk` looks like the OP-Z's content-mode disk. */
export async function checkOpzDisk(disk: DiskDir): Promise<void> {
  for (const folder of ["projects", "samplepacks", "config"]) {
    if ((await getDir(disk, folder)) === null) {
      throw new BackupError(
        `"${disk.name}" is not the OP-Z disk (it has no ${folder} folder). Pick the top folder of the OP-Z disk, ` +
          "usually called OP-Z.",
      );
    }
  }
}

/** The plug id the OP-Z gives a user sample file named `name`. */
export function userSampleIdForFile(name: string): number {
  return crc32(utf8(`samplepacks/user/${name}`));
}

function isHidden(name: string): boolean {
  return name.startsWith(".");
}

/**
 * Add the content-mode disk to a quick backup: the user's own samples from the slot folders (matched to flag-2 plugs
 * by file name: id = crc32 of `samplepacks/user/<name>`), the config files, and newer copies of the projects.
 * Factory packs are listed in the summary, not copied. The backup becomes a full backup.
 */
export async function addDiskToBackup(
  backup: Backup,
  disk: DiskDir,
  options: { onProgress?: ProgressFn } = {},
): Promise<Backup> {
  await checkOpzDisk(disk);
  const files = new Map(backup.files);
  for (const path of [...files.keys()]) if (path.startsWith(DISK_PREFIX)) files.delete(path);
  const warnings = (backup.manifest.warnings ?? []).filter((w) => !isSamplesWarning(w));
  const { plugs } = backupSettings(files);
  const users = new Map(plugs.plugs.filter(isUserSample).map((p) => [p.id, p] as const));
  const packNames = new Set(
    plugs.plugs
      .filter((p) => p.samples && !isUserSample(p))
      .map((p) => p.samples.slice(p.samples.lastIndexOf("/") + 1)),
  );
  const total = SAMPLE_FOLDER_TRACKS * SLOTS_PER_TRACK + DISK_CONFIG_FILES.length + PROJECT_COUNT;
  let done = 0;
  const step = (file: string) => options.onProgress?.({ phase: "read-disk", file, done: ++done, total });

  const config: string[] = [];
  for (const name of DISK_CONFIG_FILES) {
    const data = await readDiskFile(disk, `config/${name}`);
    step(`config/${name}`);
    if (data === null) continue;
    if (name === "userPresets.dat") {
      try {
        parseUserPresets(data);
      } catch (e) {
        throw new BackupError(`The preset store on the OP-Z disk is damaged: ${(e as Error).message}`, { cause: e });
      }
    }
    files.set(`${DISK_PREFIX}config/${name}`, data);
    config.push(name);
  }

  const slots: BackupDiskSlot[] = [];
  const found = new Set<number>();
  for (let t = 0; t < SAMPLE_FOLDER_TRACKS; t++) {
    for (let s = 1; s <= SLOTS_PER_TRACK; s++) {
      const folder = sampleSlotFolder(t, s);
      const dir = await getDir(disk, folder);
      step(folder);
      if (dir === null) continue;
      for (const entry of await listDir(dir)) {
        if (entry.kind !== "file" || isHidden(entry.name)) continue;
        if (entry.name.startsWith("~")) {
          slots.push({ track: t, slot: s, file: entry.name, kind: "duplicate" });
          continue;
        }
        const id = userSampleIdForFile(entry.name);
        if (users.has(id)) {
          const data = await readDiskFile(disk, `${folder}/${entry.name}`);
          if (data === null || data.length === 0) continue;
          files.set(`${DISK_PREFIX}${folder}/${entry.name}`, data);
          found.add(id);
          slots.push({ track: t, slot: s, file: entry.name, kind: "user-sample" });
        } else {
          slots.push({ track: t, slot: s, file: entry.name, kind: packNames.has(entry.name) ? "factory" : "other" });
        }
      }
    }
  }
  for (const [id, p] of users) {
    if (!found.has(id)) {
      warnings.push(
        `Your sample "${fileStem(p.samples)}" was not on the OP-Z disk, so its audio is not in the backup.`,
      );
    }
  }

  for (let n = 1; n <= PROJECT_COUNT; n++) {
    const path = projectPath(n);
    const data = await readDiskFile(disk, path);
    step(path);
    if (data === null) continue;
    const before = files.get(path);
    if (before !== undefined && !bytesEqual(before, data)) {
      if (projectProblems(data, { allowOlderVersions: true }).length) {
        warnings.push(`Project ${n} on the disk is damaged; the copy read over USB is in the backup.`);
        continue;
      }
      files.set(path, data);
      warnings.push(
        `Project ${n} on the disk was newer than the copy read over USB; the disk's copy is in the backup.`,
      );
    }
  }
  const disk_ = { slots, config };
  return {
    manifest: {
      ...backup.manifest,
      kind: "full",
      files: await fileEntries(files),
      summary: summarize(files, disk_),
      ...(warnings.length ? { warnings } : {}),
    },
    files,
  };
}
