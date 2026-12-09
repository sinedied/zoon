/**
 * Restore a backup: plan first (what changes, what is skipped and why, what is refused), then run in a safe order
 * (engines, slot map, projects with the open one last), stopping at the first failure. The disk part of a full
 * restore (user samples, config, projects on the content-mode disk) runs first, before the user ejects.
 */

import { type Backup, backupEngines, backupSettings, DISK_PREFIX } from "./backup/manifest.ts";
import { bytesEqual, utf8 } from "./bytes.ts";
import { crc32 } from "./crc32.ts";
import type { DeviceSettings, Opz, ProgressFn } from "./device.ts";
import { type DiskDir, getDir, listDir, readDiskFile, removeDiskFile, writeDiskFile } from "./disk.ts";
import type { EngineBundle } from "./engine/index.ts";
import { NOTHING_CHANGED, OpzError, OpzRefusedError, OpzVerifyError } from "./errors.ts";
import { parseProject, projectPath, projectProblems } from "./formats/project.ts";
import {
  assignments,
  type CatalogLookup,
  type DevicePlug,
  diffSlotMaps,
  fileStem,
  getCell,
  isUserSample,
  PLUGS,
  type PlugsFile,
  parsePlugs,
  parseSlotMap,
  plugName,
  SLOT_CONFIGURATION,
  SLOT_TRACKS,
  type SlotCell,
  type SlotMap,
  setCell,
  slotCell,
  slotCells,
  slotMapProblems,
  trackLabel,
  unknownEnginesProblem,
} from "./formats/settings.ts";
import { parseUserPresets } from "./formats/userpresets.ts";
import type { PlayState } from "./statesync.ts";
import {
  TE_DOWNLOADS,
  TE_PACK_ENGINE,
  type TeDownload,
  type TePackFile,
  teDownload,
  tePackPath,
} from "./tedownloads.ts";
import { tePack } from "./tesounds.ts";
import { parseSampleSlotPath, plugKind, SAMPLE_FOLDER_TRACKS, sampleSlotFolder } from "./trackrules.ts";
import { PROJECT_COUNT, SLOTS_PER_TRACK } from "./tracks.ts";

/** What the OP-Z holds now (read from the device, or from the backup made just before a restore). */
export interface DeviceSnapshot {
  settings: DeviceSettings;
  /** Projects 1–10. */
  projects: Map<number, Uint8Array>;
  active: PlayState | null;
}

export interface SlotCellChange {
  track: number;
  slot: number;
  before: SlotCell;
  after: SlotCell;
}

/** Read everything a restore or an install plans from. */
export async function readSnapshot(opz: Opz, onProgress?: ProgressFn): Promise<DeviceSnapshot> {
  const active = await opz.readActive();
  const settings = await opz.readSettings(onProgress);
  const numbers = Array.from({ length: PROJECT_COUNT }, (_, i) => i + 1);
  const projects = await opz.readProjects(numbers, onProgress);
  return { settings, projects, active };
}

/** The device state a backup recorded (settings, projects, active project). */
export function snapshotFromBackup(backup: Backup): DeviceSnapshot {
  const slotConfiguration = backup.files.get(SLOT_CONFIGURATION);
  const plugs = backup.files.get(PLUGS);
  if (slotConfiguration === undefined || plugs === undefined) {
    throw new OpzRefusedError("This backup has no settings, so it can't stand for the OP-Z's state.");
  }
  const projects = new Map<number, Uint8Array>();
  for (let n = 1; n <= PROJECT_COUNT; n++) {
    const data = backup.files.get(projectPath(n));
    if (data !== undefined) projects.set(n, data);
  }
  return {
    settings: { slotConfiguration, plugs, slotMap: parseSlotMap(slotConfiguration), plugsFile: parsePlugs(plugs) },
    projects,
    active: backup.manifest.active ?? null,
  };
}

/** The plugs of `plugs` plus records for engines about to be installed (to name and check cells). */
export function withPendingEngines(plugs: PlugsFile, engines: readonly EngineBundle[]): PlugsFile {
  const out: PlugsFile = { engines: [...plugs.engines], plugs: [...plugs.plugs] };
  for (const b of engines) {
    const m = b.manifest;
    const path = `engines/${m.name}.engine`;
    out.plugs = out.plugs.filter((p) => p.id !== m.plug.id);
    out.plugs.push({ id: m.plug.id, engine: path, samples: "", flags: m.plug.flags, version: m.plug.version });
    out.engines = out.engines.filter((e) => e.path !== path);
    out.engines.push({ path, memoryslot: m.memoryslot, version: m.engine_version });
  }
  return out;
}

export function cellChanges(
  before: SlotMap,
  after: SlotMap,
  beforePlugs: PlugsFile,
  afterPlugs: PlugsFile,
  catalog?: CatalogLookup,
): SlotCellChange[] {
  return diffSlotMaps(before, after).map((c) => ({
    track: c.track,
    slot: c.slot,
    before: slotCell(before, beforePlugs, c.track, c.slot, catalog),
    after: slotCell(after, afterPlugs, c.track, c.slot, catalog),
  }));
}

export interface RestoreParts {
  /** The slot layout (default true). */
  slots?: boolean;
  /** Which projects (default "all"). */
  projects?: number[] | "all";
  /** zoon engines missing or older on the OP-Z (default true). */
  engines?: boolean;
  /** The owner's copies of TE's downloadable packs (`TE_DOWNLOADS`) to put back first, for the ones the OP-Z lacks. */
  tePacks?: readonly TePackFile[];
}

export interface RestoreProject {
  n: number;
  /** Differs from the OP-Z's copy (unchanged ones are skipped). */
  changed: boolean;
  /** Open on the OP-Z: restored last. */
  isActive: boolean;
  data: Uint8Array;
}

export interface RestorePlan {
  slotChanges: SlotCellChange[];
  nextSlotMap: SlotMap;
  /** The slot map the plan started from (writeSlotMap refuses if the OP-Z changed since). */
  baseSlotConfiguration: Uint8Array;
  /** In the order they are written: the open project last. */
  projects: RestoreProject[];
  engines: EngineBundle[];
  /** TE's downloadable packs put back first (the OP-Z lacks them). */
  tePacks: TePackFile[];
  warnings: string[];
  /** Reasons the restore can't run (nothing is written while any is listed). */
  blocked: string[];
}

function where(track: number, slot: number): string {
  return `${trackLabel(track)} slot ${slot}`;
}

function sampleName(plug: DevicePlug): string {
  return fileStem(plug.samples);
}

/** Free slots for a displaced user sample: its own track first, then the other tracks of its kind. */
function homeSlots(map: SlotMap, plug: DevicePlug, track: number): { track: number; slot: number }[] {
  const drum = plugKind(plug) === "drum";
  const tracks = [track, ...(drum ? [0, 1, 2, 3] : [4, 5, 6, 7]).filter((t) => t !== track)];
  const out: { track: number; slot: number }[] = [];
  for (const t of tracks)
    for (let s = 1; s <= SLOTS_PER_TRACK; s++) if (getCell(map, t, s) === null) out.push({ track: t, slot: s });
  return out;
}

/**
 * What restoring `backup` onto the OP-Z in `snapshot` would do. A backup cell naming a user sample the OP-Z no longer
 * has is skipped (its audio comes back with a full restore through content mode); a user sample the OP-Z has now is
 * never left without a slot (it moves to a free slot, or the restore is blocked); the open project is written last.
 */
export function planRestore(snapshot: DeviceSnapshot, backup: Backup, parts: RestoreParts = {}): RestorePlan {
  const warnings: string[] = [];
  const device = snapshot.settings;
  const unknown = unknownEnginesProblem(device.plugsFile);
  const blocked: string[] = unknown ? [unknown] : [];
  const { slotMap: backupMap, plugs: backupPlugs } = backupSettings(backup.files);
  const devicePlug = new Map(device.plugsFile.plugs.map((p) => [p.id, p] as const));

  const engines: EngineBundle[] = [];
  if (parts.engines !== false) {
    for (const b of backupEngines(backup)) {
      const m = b.manifest;
      const have = devicePlug.get(m.plug.id);
      if (have && have.version >= m.plug.version) continue;
      const path = `engines/${m.name}.engine`;
      const clash = device.plugsFile.engines.find((e) => e.memoryslot === m.memoryslot && e.path !== path);
      if (clash) {
        blocked.push(`The backup's engine ${m.name} needs memory slot ${m.memoryslot}, which ${clash.path} uses now.`);
        continue;
      }
      if (have && have.engine !== path) {
        blocked.push(`The backup's engine ${m.name} uses plug id ${m.plug.id}, which ${have.engine} has now.`);
        continue;
      }
      engines.push(b);
    }
  }
  const tePacks = (parts.tePacks ?? []).filter((p) => !devicePlug.has(p.download.plugId));
  const pending = new Set([...engines.map((b) => b.manifest.plug.id), ...tePacks.map((p) => p.download.plugId)]);
  const carried = backupEngines(backup);
  const catalog: CatalogLookup = (id) => carried.find((b) => b.manifest.plug.id === id)?.manifest;

  let next = structuredClone(device.slotMap);
  if (parts.slots !== false) {
    for (let t = 0; t < SLOT_TRACKS; t++) {
      for (let s = 1; s <= SLOTS_PER_TRACK; s++) {
        const want = getCell(backupMap, t, s);
        const have = getCell(device.slotMap, t, s);
        if (want === have) continue;
        if (want === null || devicePlug.has(want) || pending.has(want)) {
          next = setCell(next, t, s, want);
          continue;
        }
        const old = backupPlugs.plugs.find((p) => p.id === want);
        if (old && isUserSample(old)) {
          warnings.push(
            `${where(t, s)}: your sample "${sampleName(old)}" is not on the OP-Z any more, so this slot stays as it is. ` +
              "Restore its audio with a full restore (content mode) first.",
          );
        } else if (catalog(want)) {
          warnings.push(
            `${where(t, s)}: ${catalog(want)!.name} is not on the OP-Z; restore the engines too to bring it back.`,
          );
        } else if (teDownload(want)) {
          warnings.push(
            `${where(t, s)}: ${teDownload(want)!.name} is not on the OP-Z, so this slot stays as it is. ${ADD_TE_PACK}`,
          );
        } else {
          const name = old ? plugName(want, old) : `plug ${want}`;
          warnings.push(
            `${where(t, s)}: ${name} is not on the OP-Z and not in the backup, so this slot stays as it is.`,
          );
        }
      }
    }
    // never leave one of the user's samples without a slot
    const placed = new Set(slotCells(next).values());
    for (const plug of device.plugsFile.plugs) {
      if (!isUserSample(plug) || placed.has(plug.id)) continue;
      const was = assignments(device.slotMap, plug.id)[0];
      if (was === undefined) continue; // already in no slot: not this restore's doing
      const free = homeSlots(next, plug, was.track);
      const home = free.find((c) => c.track === was.track && c.slot === was.slot) ?? free[0];
      if (home === undefined) {
        blocked.push(
          `Your sample "${sampleName(plug)}" would be left without a slot (the backup fills every slot it could go ` +
            "in), and the OP-Z deletes such samples in content mode. Free a slot on the OP-Z, or restore without the slots.",
        );
        continue;
      }
      next = setCell(next, home.track, home.slot, plug.id);
      placed.add(plug.id);
      warnings.push(
        home.track === was.track && home.slot === was.slot
          ? `${where(home.track, home.slot)}: your sample "${sampleName(plug)}" stays (the backup has nothing there).`
          : `Your sample "${sampleName(plug)}" moves to ${where(home.track, home.slot)}: the backup puts another plug in ${where(was.track, was.slot)}.`,
      );
    }
  }
  const afterPlugs = withPendingEngines(device.plugsFile, engines);
  for (const { download: d } of tePacks) {
    afterPlugs.plugs.push({
      id: d.plugId,
      engine: TE_PACK_ENGINE,
      samples: tePackPath(d),
      flags: 0,
      version: d.version,
    });
  }
  if (parts.slots !== false) blocked.push(...slotMapProblems(next, afterPlugs, device.slotMap));
  const slotChanges = cellChanges(device.slotMap, next, device.plugsFile, afterPlugs, catalog);

  const wanted =
    parts.projects === undefined || parts.projects === "all"
      ? Array.from({ length: PROJECT_COUNT }, (_, i) => i + 1)
      : [...new Set(parts.projects)].sort((a, b) => a - b);
  const projects: RestoreProject[] = [];
  for (const n of wanted) {
    const data = backup.files.get(projectPath(n));
    if (data === undefined) {
      blocked.push(`Project ${n} is not in this backup.`);
      continue;
    }
    if (projectProblems(data, { allowOlderVersions: true }).length) {
      blocked.push(`Project ${n} in this backup is damaged.`);
      continue;
    }
    const current = snapshot.projects.get(n);
    const changed = current === undefined || !bytesEqual(current, data);
    const isActive = snapshot.active?.project === n;
    projects.push({ n, changed, isActive, data });
    for (const d of teDownloadsIn(data)) {
      if (!devicePlug.has(d.plugId) && !pending.has(d.plugId))
        warnings.push(`Project ${n} uses ${d.name}, which is not on the OP-Z. ${ADD_TE_PACK}`);
    }
    if (changed && isActive) {
      warnings.push(
        `Project ${n} is open on your OP-Z: it is restored last and reloaded at once, replacing its unsaved ` +
          "changes (the sequencer stops if it plays).",
      );
    }
  }
  projects.sort((a, b) => Number(a.isActive) - Number(b.isActive) || a.n - b.n);
  return {
    slotChanges,
    nextSlotMap: next,
    baseSlotConfiguration: device.slotConfiguration,
    projects,
    engines,
    tePacks,
    warnings,
    blocked,
  };
}

const ADD_TE_PACK = "Add its file from teenage engineering to the restore to put it back.";

/** TE's downloadable packs a project's tracks use, in any pattern. */
function teDownloadsIn(project: Uint8Array): TeDownload[] {
  const ids = new Set(parseProject(project).patterns.flatMap((p) => p.tracks.map((t) => t.plugId)));
  return TE_DOWNLOADS.filter((d) => ids.has(d.plugId));
}

/**
 * TE's downloadable packs a restore of `parts` would need and the OP-Z holding `plugs` lacks: those in the backup's
 * slots (when the slots are restored) and in the picked projects' tracks.
 */
export function neededTePacks(plugs: PlugsFile, backup: Backup, parts: RestoreParts = {}): TeDownload[] {
  const have = new Set(plugs.plugs.map((p) => p.id));
  const used = new Set<number>();
  if (parts.slots !== false) for (const id of slotCells(backupSettings(backup.files).slotMap).values()) used.add(id);
  const wanted =
    parts.projects === undefined || parts.projects === "all"
      ? Array.from({ length: PROJECT_COUNT }, (_, i) => i + 1)
      : parts.projects;
  for (const n of wanted) {
    const data = backup.files.get(projectPath(n));
    if (data !== undefined) for (const d of teDownloadsIn(data)) used.add(d.plugId);
  }
  return TE_DOWNLOADS.filter((d) => used.has(d.plugId) && !have.has(d.plugId));
}

export interface RestoreResult {
  ok: boolean;
  applied: { tePacks: string[]; engines: string[]; slots: boolean; projects: number[] };
  restartNeeded: boolean;
  /** The step that failed: "packs", "engines", "slots", "projects" or "project N". */
  failedAt?: string;
  error?: OpzError;
}

function asOpzError(e: unknown): OpzError {
  if (e instanceof OpzError) return e;
  return new OpzError("protocol", `Something went wrong: ${(e as Error)?.message ?? String(e)}`, {
    deviceChange: "unknown",
    cause: e,
  });
}

/**
 * Run a plan: TE's downloadable packs, engines, then the slot map (verified, rolled back on a difference), then the
 * changed projects (the open one last, each verified). Stops at the first failure; the result says what was applied.
 */
export async function runRestore(
  opz: Opz,
  plan: RestorePlan,
  options: { onProgress?: ProgressFn; log?: (line: string) => void } = {},
): Promise<RestoreResult> {
  if (plan.blocked.length) {
    throw new OpzRefusedError(`This restore can't run: ${plan.blocked.join(" ")} ${NOTHING_CHANGED}`, {
      details: plan.blocked,
    });
  }
  const log = options.log ?? (() => {});
  const result: RestoreResult = {
    ok: true,
    applied: { tePacks: [], engines: [], slots: false, projects: [] },
    restartNeeded: false,
  };
  let step = "packs";
  try {
    if (plan.tePacks.length) {
      log(`restore: adding ${plan.tePacks.map((p) => p.download.name).join(", ")}`);
      const r = await opz.installTePacks(plan.tePacks, { onProgress: options.onProgress });
      result.applied.tePacks = r.installed;
    }
    step = "engines";
    if (plan.engines.length) {
      log(`restore: installing ${plan.engines.map((b) => b.manifest.name).join(", ")}`);
      const r = await opz.install(plan.engines, { onProgress: options.onProgress });
      result.applied.engines = r.installed;
      result.restartNeeded = r.restartNeeded;
    }
    step = "slots";
    if (plan.slotChanges.length) {
      log(`restore: writing ${plan.slotChanges.length} slot(s)`);
      await opz.writeSlotMap(plan.nextSlotMap, plan.baseSlotConfiguration, { onProgress: options.onProgress });
      result.applied.slots = true;
    }
    let projects = plan.projects.filter((p) => p.changed);
    if (projects.length) {
      // the open project may have changed since the plan: write the one open now last
      step = "projects";
      const active = await opz.readActive();
      if (active !== null) {
        projects = [...projects].sort(
          (a, b) => Number(a.n === active.project) - Number(b.n === active.project) || a.n - b.n,
        );
      } else {
        log("restore: the OP-Z did not say which project is open: writing the projects in order");
      }
    }
    for (const p of projects) {
      step = `project ${p.n}`;
      log(`restore: writing project ${p.n}`);
      await opz.writeProject(p.n, p.data, { onProgress: options.onProgress, allowOlderVersion: true });
      result.applied.projects.push(p.n);
    }
  } catch (e) {
    result.ok = false;
    result.failedAt = step;
    result.error = asOpzError(e);
    log(`restore: stopped at ${step}: ${result.error.message}`);
  }
  return result;
}

// -- the disk part (content mode) ---------------------------------------------------------------------------------

export interface DiskWrite {
  /** Path on the disk. */
  path: string;
  data: Uint8Array;
  kind: "user-sample" | "config" | "project";
  /** Files removed from the same slot folder first (user samples only). */
  replaces: string[];
}

export interface DiskRestorePlan {
  writes: DiskWrite[];
  /** Disk paths that already hold the backup's bytes. */
  unchanged: string[];
  warnings: string[];
  blocked: string[];
}

export interface DiskRestoreResult {
  written: string[];
  removed: string[];
}

function folderOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/"));
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function userIdOf(name: string): number {
  return crc32(utf8(`samplepacks/user/${name}`));
}

/**
 * What a full restore writes on the content-mode disk: the backup's user samples into their slot folders (replacing
 * what is there), the config files and the projects. A slot folder is written only where the backup puts a user
 * sample. Blocked if the disk is not the OP-Z disk, or if a write would push one of the user's current samples out of
 * every slot (`current`: the settings read before switching to content mode).
 */
export async function planDiskRestore(
  disk: DiskDir,
  backup: Backup,
  current: DeviceSettings,
): Promise<DiskRestorePlan> {
  const plan: DiskRestorePlan = { writes: [], unchanged: [], warnings: [], blocked: [] };
  const unknown = unknownEnginesProblem(current.plugsFile);
  if (unknown) {
    plan.blocked.push(unknown);
    return plan;
  }
  for (const folder of ["projects", "samplepacks", "config"]) {
    if ((await getDir(disk, folder)) === null) {
      plan.blocked.push(
        `"${disk.name}" is not the OP-Z disk (no ${folder} folder). Pick the top folder of the OP-Z disk.`,
      );
      return plan;
    }
  }
  const deviceUsers = new Map(current.plugsFile.plugs.filter(isUserSample).map((p) => [p.id, p] as const));
  const samples = [...backup.files.keys()].filter((p) => p.startsWith(`${DISK_PREFIX}samplepacks/`)).sort();
  const listing = new Map<string, string[]>();
  const folderFiles = async (folder: string): Promise<string[]> => {
    if (!listing.has(folder)) {
      const dir = await getDir(disk, folder);
      listing.set(folder, dir === null ? [] : (await listDir(dir)).filter((e) => e.kind === "file").map((e) => e.name));
    }
    return listing.get(folder)!;
  };
  const factory = new Set(
    current.plugsFile.plugs.filter((p) => p.samples && !isUserSample(p)).map((p) => nameOf(p.samples)),
  );
  const writes = samples
    .map((path) => ({ path, diskPath: path.slice(DISK_PREFIX.length) }))
    .filter((w) => parseSampleSlotPath(w.diskPath) !== null);
  // A sample stays in a slot if its file is written by this plan or sits in a folder the plan leaves alone
  // (`~name` pointers don't count: the file they point to must stay).
  const overwritten = new Set(writes.map((w) => folderOf(w.diskPath)));
  const survivors = new Set(writes.map((w) => nameOf(w.diskPath)));
  for (let t = 0; t < SAMPLE_FOLDER_TRACKS; t++) {
    for (let s = 1; s <= SLOTS_PER_TRACK; s++) {
      const folder = sampleSlotFolder(t, s);
      if (overwritten.has(folder)) continue;
      for (const n of await folderFiles(folder)) if (!n.startsWith("~") && !n.startsWith(".")) survivors.add(n);
    }
  }
  for (const { path, diskPath } of writes) {
    const cell = parseSampleSlotPath(diskPath)!;
    const folder = folderOf(diskPath);
    const name = nameOf(diskPath);
    const data = backup.files.get(path)!;
    const names = (await folderFiles(folder)).filter((n) => !n.startsWith("."));
    const others = names.filter((n) => n !== name);
    const existing = names.includes(name) ? await readDiskFile(disk, diskPath) : null;
    if (existing !== null && bytesEqual(existing, data) && others.length === 0) {
      plan.unchanged.push(diskPath);
      continue;
    }
    for (const other of others) {
      if (other.startsWith("~") || survivors.has(other)) continue;
      if (factory.has(other)) {
        plan.warnings.push(
          `${where(cell.track, cell.slot)}: "${tePack(other)?.name ?? fileStem(other)}" there is replaced by your sample ` +
            `"${fileStem(name)}".`,
        );
        continue;
      }
      const user = deviceUsers.get(userIdOf(other));
      plan.blocked.push(
        `${where(cell.track, cell.slot)} holds ${user ? "your sample" : "a sample this app does not know,"} ` +
          `"${fileStem(other)}", which the backup does not have: writing "${fileStem(name)}" there would leave it ` +
          "without a slot and the OP-Z would delete it. Move it to a free slot first.",
      );
    }
    plan.writes.push({ path: diskPath, data, kind: "user-sample", replaces: others.map((o) => `${folder}/${o}`) });
  }
  for (const [path, data] of backup.files) {
    if (!path.startsWith(`${DISK_PREFIX}config/`)) continue;
    const diskPath = path.slice(DISK_PREFIX.length);
    if (nameOf(diskPath) === "userPresets.dat") {
      try {
        parseUserPresets(data);
      } catch (e) {
        plan.blocked.push(`The preset store in the backup is damaged: ${(e as Error).message}`);
        continue;
      }
    }
    const existing = await readDiskFile(disk, diskPath);
    if (existing !== null && bytesEqual(existing, data)) plan.unchanged.push(diskPath);
    else plan.writes.push({ path: diskPath, data, kind: "config", replaces: [] });
  }
  for (let n = 1; n <= PROJECT_COUNT; n++) {
    const path = projectPath(n);
    const data = backup.files.get(path);
    if (data === undefined) continue;
    const existing = await readDiskFile(disk, path);
    if (existing !== null && bytesEqual(existing, data)) plan.unchanged.push(path);
    else plan.writes.push({ path, data, kind: "project", replaces: [] });
  }
  if (backup.manifest.kind !== "full") {
    plan.warnings.push("This is a quick backup: it has no samples or config files, only the projects go on the disk.");
  }
  return plan;
}

/**
 * Write a disk plan, each file read back. On a difference the file (and anything removed for it) is put back and
 * OpzVerifyError thrown; files written before it stay written.
 */
export async function runDiskRestore(
  disk: DiskDir,
  plan: DiskRestorePlan,
  options: { onProgress?: ProgressFn } = {},
): Promise<DiskRestoreResult> {
  if (plan.blocked.length) {
    throw new OpzRefusedError(`This restore can't run: ${plan.blocked.join(" ")} Nothing was changed on the disk.`, {
      details: plan.blocked,
    });
  }
  const result: DiskRestoreResult = { written: [], removed: [] };
  const total = plan.writes.length;
  for (const [i, w] of plan.writes.entries()) {
    options.onProgress?.({ phase: "write-disk", file: w.path, done: i, total });
    const previous = await readDiskFile(disk, w.path);
    const removed: [string, Uint8Array][] = [];
    let ok = false;
    let cause: unknown;
    try {
      for (const r of w.replaces) {
        const data = await readDiskFile(disk, r);
        if (data !== null && (await removeDiskFile(disk, r))) removed.push([r, data]);
      }
      await writeDiskFile(disk, w.path, w.data);
      const back = await readDiskFile(disk, w.path);
      ok = back !== null && bytesEqual(back, w.data);
    } catch (e) {
      cause = e;
    }
    if (ok) {
      result.written.push(w.path);
      result.removed.push(...removed.map(([r]) => r));
      continue;
    }
    let restored = true;
    try {
      if (previous === null) await removeDiskFile(disk, w.path);
      else await writeDiskFile(disk, w.path, previous);
      for (const [r, data] of removed) await writeDiskFile(disk, r, data);
    } catch {
      restored = false;
    }
    const done = result.written.length
      ? `${result.written.length} file(s) before it were written and stay.`
      : "Nothing else was written.";
    throw new OpzVerifyError(
      `${w.path} could not be written correctly to the OP-Z disk${restored ? "; it was put back as it was" : ""}. ${done}`,
      { deviceChange: result.written.length ? "partial" : restored ? "rolled-back" : "unknown", cause },
    );
  }
  options.onProgress?.({ phase: "write-disk", done: total, total });
  return result;
}
