import { unzipSync, type Zippable, zipSync } from "fflate";
import { fromUtf8, utf8 } from "../bytes.ts";
import { BackupError } from "../errors.ts";
import { projectPath, projectProblems } from "../formats/project.ts";
import { parseUserPresets } from "../formats/userpresets.ts";
import { sha256Hex } from "../hash.ts";
import { PROJECT_COUNT } from "../tracks.ts";
import {
  allowedBackupPath,
  BACKUP_FORMAT,
  BACKUP_MANIFEST,
  BACKUP_VERSION,
  type Backup,
  type BackupManifest,
  backupEngines,
  backupSettings,
  DISK_PREFIX,
} from "./manifest.ts";

/** The backup as a zip file: `zoon.json` first, then the listed files. */
export function backupToZip(backup: Backup): Uint8Array {
  const entries: Zippable = { [BACKUP_MANIFEST]: utf8(JSON.stringify(backup.manifest, null, 2)) };
  for (const f of backup.manifest.files) {
    const data = backup.files.get(f.path);
    if (data === undefined) throw new BackupError(`The backup lists ${f.path} but does not hold it.`);
    entries[f.path] = [data, { level: f.path.endsWith(".aif") || f.path.endsWith(".engine") ? 1 : 6 }];
  }
  return zipSync(entries, { mtime: new Date(backup.manifest.createdAt) });
}

const NOT_A_BACKUP = "This file is not a zoon backup.";

/**
 * Read and check a backup zip: the manifest's format and version, every listed file present with its size and
 * SHA-256, the required files (both settings files, the ten projects), and that each of them parses. Throws
 * BackupError with a message for the user. Files the manifest does not list are ignored.
 */
export async function backupFromZip(bytes: Uint8Array): Promise<Backup> {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes);
  } catch (e) {
    throw new BackupError(`${NOT_A_BACKUP} (It is not a readable zip file.)`, { cause: e });
  }
  const raw = entries[BACKUP_MANIFEST];
  if (raw === undefined) throw new BackupError(`${NOT_A_BACKUP} (It has no ${BACKUP_MANIFEST}.)`);
  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(fromUtf8(raw));
  } catch (e) {
    throw new BackupError(`${NOT_A_BACKUP} (Its ${BACKUP_MANIFEST} is damaged.)`, { cause: e });
  }
  if (manifest?.format !== BACKUP_FORMAT) throw new BackupError(NOT_A_BACKUP);
  if (manifest.version !== BACKUP_VERSION) {
    throw new BackupError(
      typeof manifest.version === "number" && manifest.version > BACKUP_VERSION
        ? "This backup was made by a newer version of zoon. Update the app to use it."
        : "This backup's format version is not supported.",
    );
  }
  if (!Array.isArray(manifest.files) || (manifest.kind !== "quick" && manifest.kind !== "full")) {
    throw new BackupError(`${NOT_A_BACKUP} (Its file list is missing.)`);
  }
  const files = new Map<string, Uint8Array>();
  for (const f of manifest.files) {
    if (typeof f?.path !== "string" || !allowedBackupPath(f.path)) {
      throw new BackupError(`This backup holds a file zoon does not expect (${String(f?.path)}); it was not used.`);
    }
    const data = entries[f.path];
    if (data === undefined) throw new BackupError(`This backup is incomplete: ${f.path} is missing.`);
    if (data.length !== f.size || (await sha256Hex(data)) !== f.sha256) {
      throw new BackupError(`This backup was changed or damaged: ${f.path} does not match its checksum.`);
    }
    files.set(f.path, data);
  }
  backupSettings(files);
  // a backup holds all ten projects, or none (the sound setup alone)
  const withProjects = [...files.keys()].some((path) => /^projects\//.test(path));
  for (let n = 1; withProjects && n <= PROJECT_COUNT; n++) {
    const data = files.get(projectPath(n));
    if (data === undefined) throw new BackupError(`This backup is incomplete: project ${n} is missing.`);
    if (projectProblems(data, { allowOlderVersions: true }).length) {
      throw new BackupError(`Project ${n} in this backup is damaged.`);
    }
  }
  backupEngines({ files });
  const presets = files.get(`${DISK_PREFIX}config/userPresets.dat`);
  if (presets !== undefined) {
    try {
      parseUserPresets(presets);
    } catch (e) {
      throw new BackupError(`The preset store in this backup is damaged: ${(e as Error).message}`, { cause: e });
    }
  }
  return { manifest, files };
}
