/**
 * The zoon backup: a zip with `zoon.json` (this manifest) and the files it lists, each with its size and SHA-256.
 *
 *     settings/slotConfiguration.json, settings/plugs.json
 *     projects/project01.opz … project10.opz
 *     engines/<name>.engine, .plug.json, .presets.json      zoon engines on the OP-Z (they can't be read back)
 *     disk/samplepacks/<n-track>/<NN>/<file>.aif            full backups: the user's own samples, by slot
 *     disk/config/userPresets.dat, general.json, …          full backups: content-mode config files
 */

import { fromUtf8, utf8 } from "../bytes.ts";
import type { EngineBundle, EngineManifest, Preset } from "../engine/index.ts";
import { BackupError } from "../errors.ts";
import { bundleProblems } from "../formats/patch.ts";
import { parseProject, projectPath } from "../formats/project.ts";
import {
  assignments,
  type CellOrigin,
  isUserSample,
  PLUGS,
  type PlugsFile,
  parsePlugs,
  parseSlotMap,
  SLOT_CONFIGURATION,
  type SlotMap,
  slotGrid,
} from "../formats/settings.ts";
import { sha256Hex } from "../hash.ts";
import { PROJECT_COUNT, TRACK_MASTER, TRACK_TAPE } from "../tracks.ts";

export const BACKUP_FORMAT = "zoon-backup";
export const BACKUP_VERSION = 1;
export const BACKUP_MANIFEST = "zoon.json";

export interface BackupFileEntry {
  path: string;
  size: number;
  sha256: string;
}

export interface BackupCell {
  slot: number;
  plugId: number | null;
  name: string;
  origin: CellOrigin;
}

export interface BackupDiskSlot {
  track: number;
  slot: number;
  /** File name in the slot folder. */
  file: string;
  /** user-sample: copied into the backup; factory: referenced only; duplicate: a `~name` pointer; other: unknown. */
  kind: "user-sample" | "factory" | "duplicate" | "other";
}

export interface BackupSummary {
  tracks: { index: number; cells: BackupCell[] }[];
  projects: {
    n: number;
    version: string;
    usedPatterns: number[];
    tapePlugIds: number[];
    /** The master track's plugs in the used patterns (absent from backups made before zoon offered master). */
    masterPlugIds?: number[];
  }[];
  userSamples: { id: number; path: string; slot?: { track: number; slot: number }; file?: string }[];
  engines: { name: string; plugId: number; version: number }[];
  /** Full backups: what the content-mode disk showed. */
  disk?: { slots: BackupDiskSlot[]; config: string[] };
}

export interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  /** The app (and build) that made it, like "zoon 0304b0a". */
  app: string;
  /** ISO time. */
  createdAt: string;
  label: string;
  kind: "quick" | "full";
  /** The project and pattern open on the OP-Z when it was made. */
  active?: { project: number; pattern: number };
  /** The OS version the OP-Z reported (absent when it did not, and from backups made before zoon read it). */
  firmware?: string;
  files: BackupFileEntry[];
  summary: BackupSummary;
  /** Things the backup could not include. */
  warnings?: string[];
}

export interface Backup {
  manifest: BackupManifest;
  files: Map<string, Uint8Array>;
}

export const DISK_PREFIX = "disk/";
export const DISK_CONFIG_FILES = ["userPresets.dat", "general.json", "midi.json", "dmx.json"] as const;

export function engineFiles(name: string): { engine: string; plug: string; presets: string } {
  return {
    engine: `engines/${name}.engine`,
    plug: `engines/${name}.plug.json`,
    presets: `engines/${name}.presets.json`,
  };
}

/**
 * The three files that carry an engine in a backup, with only what a restore needs: the engine's identity, memory
 * slot, plug record and where it may go; the presets' values, unnamed. No summary, docs, tweaks or tables.
 */
export function bundleToFiles(bundle: EngineBundle): [string, Uint8Array][] {
  const m = bundle.manifest;
  const f = engineFiles(m.name);
  const manifest = {
    name: m.name,
    kind: m.kind,
    memoryslot: m.memoryslot,
    engine_version: m.engine_version,
    plug: m.plug,
    presets: m.presets,
    ...(m.tape ? { tape: true } : {}),
    ...(m.master ? { master: true } : {}),
    ...(m.caution ? { caution: m.caution } : {}),
  };
  const presets = bundle.presets.map((p) => ({
    slot: p.slot,
    index: p.index,
    name: "",
    ...(p.default_octave === undefined ? {} : { default_octave: p.default_octave }),
    values: p.values,
  }));
  return [
    [f.engine, bundle.engine],
    [f.plug, utf8(JSON.stringify(manifest, null, 2))],
    [f.presets, utf8(JSON.stringify(presets, null, 2))],
  ];
}

/** Every engine a backup carries. Throws BackupError if one is incomplete or unsafe. */
export function backupEngines(backup: Pick<Backup, "files">): EngineBundle[] {
  const out: EngineBundle[] = [];
  for (const path of backup.files.keys()) {
    const m = /^engines\/([^/]+)\.plug\.json$/.exec(path);
    if (!m) continue;
    const f = engineFiles(m[1]);
    const engine = backup.files.get(f.engine);
    const presetsRaw = backup.files.get(f.presets);
    if (engine === undefined || presetsRaw === undefined)
      throw new BackupError(`The backup's engine ${m[1]} is incomplete.`);
    let manifest: EngineManifest;
    let presets: Preset[];
    try {
      // backups keep no summary (older ones did)
      manifest = { summary: "", ...JSON.parse(fromUtf8(backup.files.get(path)!)) };
      presets = JSON.parse(fromUtf8(presetsRaw));
    } catch (e) {
      throw new BackupError(`The backup's engine ${m[1]} is damaged.`, { cause: e });
    }
    const bundle = { manifest, presets, engine };
    const problems = manifest?.name === m[1] ? bundleProblems(bundle) : ["its name does not match its files"];
    if (problems.length) throw new BackupError(`The backup's engine ${m[1]} can't be used: ${problems.join("; ")}.`);
    out.push(bundle);
  }
  return out.sort((a, b) => a.manifest.plug.id - b.manifest.plug.id);
}

/** Settings parsed from a backup's files. */
export function backupSettings(files: Map<string, Uint8Array>): { slotMap: SlotMap; plugs: PlugsFile } {
  const slots = files.get(SLOT_CONFIGURATION);
  const plugs = files.get(PLUGS);
  if (slots === undefined || plugs === undefined) throw new BackupError("The backup has no slot layout or plug list.");
  try {
    return { slotMap: parseSlotMap(slots), plugs: parsePlugs(plugs) };
  } catch (e) {
    throw new BackupError(`The backup's settings are damaged: ${(e as Error).message}`, { cause: e });
  }
}

/** The summary of what a backup holds, computed from its files. */
export function summarize(files: Map<string, Uint8Array>, disk?: BackupSummary["disk"]): BackupSummary {
  const { slotMap, plugs } = backupSettings(files);
  const bundles = backupEngines({ files });
  const catalog = (id: number) => bundles.find((b) => b.manifest.plug.id === id)?.manifest;
  const tracks = slotGrid(slotMap, plugs, catalog).map((cells, index) => ({
    index,
    cells: cells.map((c) => ({ slot: c.slot, plugId: c.plugId, name: c.name, origin: c.origin })),
  }));
  const projects: BackupSummary["projects"] = [];
  for (let n = 1; n <= PROJECT_COUNT; n++) {
    const data = files.get(projectPath(n));
    if (data === undefined) continue;
    const info = parseProject(data);
    const used = info.patterns.filter((p) => p.used);
    const tape = new Set(used.map((p) => p.tracks[TRACK_TAPE].plugId).filter((id) => id !== 0));
    const master = new Set(used.map((p) => p.tracks[TRACK_MASTER].plugId).filter((id) => id !== 0));
    projects.push({
      n,
      version: info.version,
      usedPatterns: used.map((p) => p.n),
      tapePlugIds: [...tape].sort((a, b) => a - b),
      masterPlugIds: [...master].sort((a, b) => a - b),
    });
  }
  const diskFiles = [...files.keys()].filter((p) => p.startsWith(`${DISK_PREFIX}samplepacks/`));
  const userSamples = plugs.plugs.filter(isUserSample).map((p) => {
    const where = assignments(slotMap, p.id)[0];
    const name = p.samples.slice(p.samples.lastIndexOf("/") + 1);
    const file = diskFiles.find((f) => f.endsWith(`/${name}`));
    return { id: p.id, path: p.samples, ...(where ? { slot: where } : {}), ...(file ? { file } : {}) };
  });
  const engines = bundles.map((b) => ({
    name: b.manifest.name,
    plugId: b.manifest.plug.id,
    version: b.manifest.plug.version,
  }));
  return { tracks, projects, userSamples, engines, ...(disk ? { disk } : {}) };
}

/** File entries (size, SHA-256) for every file, sorted by path. */
export async function fileEntries(files: Map<string, Uint8Array>): Promise<BackupFileEntry[]> {
  const out: BackupFileEntry[] = [];
  for (const [path, data] of files) out.push({ path, size: data.length, sha256: await sha256Hex(data) });
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Paths a backup may hold. */
export function allowedBackupPath(path: string): boolean {
  return (
    path === SLOT_CONFIGURATION ||
    path === PLUGS ||
    /^projects\/project(0[1-9]|10)\.opz$/.test(path) ||
    /^engines\/[a-z][a-z0-9_]{1,23}\.(engine|plug\.json|presets\.json)$/.test(path) ||
    /^disk\/samplepacks\/[1-8]-[a-z]+\/(0[1-9]|10)\/[^/\\]+$/.test(path) ||
    /^disk\/config\/[^/\\]+\.(json|dat)$/.test(path)
  );
}
