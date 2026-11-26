import type { Opz, ProgressFn } from "../device.ts";
import type { EngineBundle } from "../engine/index.ts";
import { projectPath } from "../formats/project.ts";
import { isZoonPlugId, PLUGS, SLOT_CONFIGURATION } from "../formats/settings.ts";
import { PROJECT_COUNT } from "../tracks.ts";
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  type Backup,
  type BackupManifest,
  bundleToFiles,
  fileEntries,
  summarize,
} from "./manifest.ts";

export interface QuickBackupOptions {
  label?: string;
  /** Name and version of the app making the backup. */
  app: string;
  /** The zoon engine for a plug id (the app's catalog): engines can't be read back from the OP-Z. */
  engines?: (plugId: number) => EngineBundle | undefined;
  /** Read the ten projects and the open one (default). Without them a backup holds the sound setup only: seconds, not minutes. */
  projects?: boolean;
  onProgress?: ProgressFn;
  /** For tests: the time to record. */
  now?: () => Date;
}

/**
 * Read everything the OP-Z shares in normal mode: the active project, both settings files and the ten projects;
 * add the zoon engines installed on it from the catalog. With `projects: false`, only the settings and the engines.
 */
export async function quickBackup(opz: Opz, options: QuickBackupOptions): Promise<Backup> {
  const progress = options.onProgress;
  const withProjects = options.projects ?? true;
  const projectCount = withProjects ? PROJECT_COUNT : 0;
  const total = projectCount + 2;
  progress?.({ phase: "backup", done: 0, total });
  const active = withProjects ? await opz.readActive() : null;
  const settings = await opz.readSettings(progress);
  progress?.({ phase: "backup", done: 1, total });
  const files = new Map<string, Uint8Array>([
    [SLOT_CONFIGURATION, settings.slotConfiguration],
    [PLUGS, settings.plugs],
  ]);
  for (let n = 1; n <= projectCount; n++) {
    files.set(projectPath(n), await opz.readProject(n, progress));
    progress?.({ phase: "backup", done: 1 + n, total });
  }
  const warnings: string[] = [];
  for (const plug of settings.plugsFile.plugs) {
    if (!isZoonPlugId(plug.id)) continue;
    const bundle = options.engines?.(plug.id);
    if (bundle === undefined || bundle.manifest.plug.id !== plug.id) {
      warnings.push(
        `The zoon sound ${plug.id} (${plug.engine}) is not in this app's catalog, so it is not in the backup.`,
      );
      continue;
    }
    if (`engines/${bundle.manifest.name}.engine` !== plug.engine) {
      warnings.push(
        `The zoon sound ${plug.id} on the OP-Z uses ${plug.engine}, not ${bundle.manifest.name}: left out.`,
      );
      continue;
    }
    if (bundle.manifest.plug.version !== plug.version) {
      warnings.push(
        `The OP-Z has version ${plug.version} of ${bundle.manifest.name}, the catalog version ${bundle.manifest.plug.version}; ` +
          "the catalog version is in the backup.",
      );
    }
    for (const [path, data] of bundleToFiles(bundle)) files.set(path, data);
  }
  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    app: options.app,
    createdAt: (options.now?.() ?? new Date()).toISOString(),
    label: options.label ?? "",
    kind: "quick",
    ...(active ? { active } : {}),
    files: await fileEntries(files),
    summary: summarize(files),
    ...(warnings.length ? { warnings } : {}),
  };
  progress?.({ phase: "backup", done: total, total });
  return { manifest, files };
}
