import type { Opz, ProgressFn } from "../device.ts";
import type { EngineBundle } from "../engine/index.ts";
import { projectPath } from "../formats/project.ts";
import { isUserSample, isZoonPlugId, PLUGS, SLOT_CONFIGURATION } from "../formats/settings.ts";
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
  /** Read the ten projects and the open one (default). Without them a backup holds the slots only: seconds, not minutes. */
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
  const numbers = Array.from({ length: projectCount }, (_, i) => i + 1);
  const projects = await opz.readProjects(numbers, progress, (n) =>
    progress?.({ phase: "backup", done: 1 + n, total }),
  );
  for (const [n, data] of projects) files.set(projectPath(n), data);
  const warnings: string[] = [];
  const used = new Set(settings.slotMap.tracks.flatMap((t) => t.packs.map((p) => p.id)));
  for (const plug of settings.plugsFile.plugs) {
    if (!isZoonPlugId(plug.id) || isUserSample(plug)) continue;
    const name = engineName(plug.engine);
    const bundle = options.engines?.(plug.id);
    if (bundle === undefined || bundle.manifest.plug.id !== plug.id) {
      // An engine in no slot is never heard, and the OP-Z keeps it anyway: nothing a restore would miss.
      if (used.has(plug.id)) {
        warnings.push(
          `${name} isn't in the backup: this version of zoon doesn't have it. The OP-Z keeps its own copy.`,
        );
      }
      continue;
    }
    if (`engines/${bundle.manifest.name}.engine` !== plug.engine) {
      warnings.push(
        `Plug ${plug.id} runs ${name} on the OP-Z, not ${bundle.manifest.name}, so it isn't in the backup.`,
      );
      continue;
    }
    if (bundle.manifest.plug.version !== plug.version) {
      warnings.push(
        `The backup holds ${name} version ${bundle.manifest.plug.version}, this zoon's, not the OP-Z's version ${plug.version}.`,
      );
    }
    for (const [path, data] of bundleToFiles(bundle)) files.set(path, data);
  }
  const samples = settings.plugsFile.plugs.filter((p) => used.has(p.id) && isUserSample(p)).length;
  if (samples > 0) warnings.push(samplesWarning(samples));
  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    app: options.app,
    createdAt: (options.now?.() ?? new Date()).toISOString(),
    label: options.label ?? "",
    kind: "quick",
    ...(active ? { active } : {}),
    ...(opz.identity ? { firmware: opz.identity.firmware } : {}),
    files: await fileEntries(files),
    summary: summarize(files),
    ...(warnings.length ? { warnings } : {}),
  };
  progress?.({ phase: "backup", done: total, total });
  return { manifest, files };
}

/** `engines/supasaw.engine` → `supasaw`. */
function engineName(path: string): string {
  return path.replace(/^engines\//, "").replace(/\.engine$/, "");
}

const SAMPLES_TAIL = "copy the OP-Z's disk in content mode: switch it on while holding track.";

/** The user's own samples in slots are never read over USB: only the content-mode disk has them. */
export function samplesWarning(count: number): string {
  return `${count === 1 ? "Your sample isn't" : `Your ${count} samples aren't`} in the backup. To keep ${count === 1 ? "it" : "them"}, ${SAMPLES_TAIL}`;
}

export function isSamplesWarning(warning: string): boolean {
  return warning.endsWith(SAMPLES_TAIL);
}
