/**
 * Put sounds in slots (installing op-zoo engines as needed) and switch a project's tape track to an op-zoo effect.
 * Plans are pure: they check every rule and list problems; `run*` refuse a plan with problems and write in a safe
 * order (engines, one verified slot-map write, then the project).
 */

import { bytesEqual } from "./bytes.ts";
import type { InstallResult, Opz, ProgressFn } from "./device.ts";
import type { EngineBundle, EngineManifest } from "./engine/index.ts";
import { afterWrite, NOTHING_CHANGED, OpzConflictError, OpzError, OpzRefusedError } from "./errors.ts";
import { bundleProblems, deviceInstallProblems } from "./formats/patch.ts";
import { getTrackPlug, projectProblems, setTrackPlug, usedPatterns } from "./formats/project.ts";
import {
  type CatalogLookup,
  type DevicePlug,
  fileStem,
  findPlug,
  getCell,
  isUserSample,
  type PlugsFile,
  plugName,
  type SlotMap,
  setCell,
  slotMapProblems,
  trackLabel,
} from "./formats/settings.ts";
import { cellChanges, type DeviceSnapshot, type SlotCellChange, withPendingEngines } from "./restore.ts";
import { engineSlotProblem, lockedSlot, plugSlotProblem } from "./trackrules.ts";
import { SLOTS_PER_TRACK, TRACK_TAPE } from "./tracks.ts";

export type InstallTarget =
  | { kind: "engine"; bundle: EngineBundle }
  | { kind: "plug"; plugId: number }
  | { kind: "empty" };

export interface InstallEdit {
  track: number;
  /** 1–10. */
  slot: number;
  target: InstallTarget;
}

export interface InstallPlan {
  nextSlotMap: SlotMap;
  /** The slot map the plan started from (writeSlotMap refuses if the OP-Z changed since). */
  baseSlotConfiguration: Uint8Array;
  /** Engines to install first (missing or older on the OP-Z). */
  engines: EngineBundle[];
  changes: SlotCellChange[];
  /** Reasons not to run (nothing is written while any is listed). */
  problems: string[];
  warnings: string[];
}

export interface PlanOptions {
  /** op-zoo manifests by plug id, to check where installed op-zoo plugs may go and to name them. */
  catalog?: CatalogLookup;
  /** Allow engines with a `caution` (the demo OP-Z only). */
  allowCaution?: boolean;
}

function where(track: number, slot: number): string {
  return `${trackLabel(track)} slot ${slot}`;
}

/** Whether a bundle must be sent: its plug is missing or older on the device. */
function needsInstall(bundle: EngineBundle, plugs: PlugsFile): boolean {
  const plug = findPlug(plugs, bundle.manifest.plug.id);
  return plug === undefined || plug.version < bundle.manifest.plug.version;
}

/** Plan slot edits: each cell gets an engine (installed if needed), an installed plug, or nothing. */
export function planInstall(
  snapshot: Pick<DeviceSnapshot, "settings">,
  edits: readonly InstallEdit[],
  options: PlanOptions = {},
): InstallPlan {
  const { slotMap, plugsFile, slotConfiguration } = snapshot.settings;
  const problems: string[] = [];
  const warnings: string[] = [];
  const engines = new Map<number, EngineBundle>();
  const manifests = new Map<number, EngineManifest>();
  const seen = new Set<string>();
  let next = structuredClone(slotMap);
  for (const e of edits) {
    const at = where(e.track, e.slot);
    const locked = lockedSlot(e.track, e.slot);
    if (locked) {
      problems.push(`${at}: ${locked}.`);
      continue;
    }
    const key = `${e.track}:${e.slot}`;
    if (seen.has(key)) problems.push(`${at} is changed twice.`);
    seen.add(key);
    const currentId = getCell(slotMap, e.track, e.slot);
    const current = currentId === null ? undefined : findPlug(plugsFile, currentId);
    const targetId =
      e.target.kind === "engine" ? e.target.bundle.manifest.plug.id : e.target.kind === "plug" ? e.target.plugId : null;
    if (current && isUserSample(current) && targetId !== currentId) {
      problems.push(`${at} holds your sample "${fileStem(current.samples)}": your samples stay where they are.`);
      continue;
    }
    if (e.target.kind === "engine") {
      const b = e.target.bundle;
      const m = b.manifest;
      const issues = [...bundleProblems(b), ...deviceInstallProblems(b, plugsFile)];
      if (m.caution && !options.allowCaution) issues.push(`${m.name} is not offered for a real OP-Z: ${m.caution}`);
      const slotIssue = engineSlotProblem(m, e.track, e.slot);
      if (slotIssue) issues.push(slotIssue);
      const other = manifests.get(m.plug.id);
      if (other && other.name !== m.name) issues.push(`${other.name} and ${m.name} share plug id ${m.plug.id}`);
      for (const [id, o] of manifests) {
        if (id !== m.plug.id && o.memoryslot === m.memoryslot)
          issues.push(`${o.name} and ${m.name} share memory slot ${m.memoryslot}`);
      }
      if (issues.length) {
        problems.push(...issues.map((i) => `${at}: ${i}.`));
        continue;
      }
      manifests.set(m.plug.id, m);
      const installed = findPlug(plugsFile, m.plug.id);
      if (needsInstall(b, plugsFile)) engines.set(m.plug.id, b);
      else if (installed && installed.version > m.plug.version) {
        warnings.push(`Your OP-Z has a newer version of ${m.name} (${installed.version}); it is kept.`);
      }
    } else if (e.target.kind === "plug") {
      const plug = findPlug(plugsFile, e.target.plugId);
      if (plug === undefined) {
        problems.push(`${at}: sound ${e.target.plugId} is not on your OP-Z.`);
        continue;
      }
      const issue = plugSlotProblem(plug, e.track, e.slot, options.catalog?.(plug.id));
      if (issue) {
        problems.push(`${at}: ${issue}.`);
        continue;
      }
    }
    next = setCell(next, e.track, e.slot, targetId);
  }
  const bundles = [...engines.values()];
  const afterPlugs = withPendingEngines(plugsFile, bundles);
  problems.push(...slotMapProblems(next, afterPlugs, slotMap));
  const catalog: CatalogLookup = (id) => manifests.get(id) ?? options.catalog?.(id);
  return {
    nextSlotMap: next,
    baseSlotConfiguration: slotConfiguration,
    engines: bundles,
    changes: cellChanges(slotMap, next, plugsFile, afterPlugs, catalog),
    problems: [...new Set(problems)],
    warnings,
  };
}

export interface RunInstallResult extends InstallResult {
  slotsWritten: boolean;
}

/** Install the plan's engines, then write its slot map (verified, rolled back on a difference). */
export async function runInstall(
  opz: Opz,
  plan: InstallPlan,
  options: { onProgress?: ProgressFn; allowCaution?: boolean } = {},
): Promise<RunInstallResult> {
  if (plan.problems.length) {
    throw new OpzRefusedError(`This change can't be made: ${plan.problems.join(" ")} ${NOTHING_CHANGED}`, {
      details: plan.problems,
    });
  }
  let result: InstallResult = { installed: [], skipped: [], restartNeeded: false };
  if (plan.engines.length) result = await opz.install(plan.engines, options);
  let slotsWritten = false;
  if (plan.changes.length) {
    try {
      await opz.writeSlotMap(plan.nextSlotMap, plan.baseSlotConfiguration, { onProgress: options.onProgress });
    } catch (e) {
      throw keptSteps(e, result.installed.length ? [`installed ${result.installed.join(", ")}`] : []);
    }
    slotsWritten = true;
  }
  return { ...result, slotsWritten };
}

/** A later step's error, saying what earlier steps left on the OP-Z. */
function keptSteps(e: unknown, applied: string[]): unknown {
  if (!applied.length) return e;
  const done = `Already done and kept on your OP-Z: ${applied.join("; ")}.`;
  const change = e instanceof OpzError && e.deviceChange === "unknown" ? "unknown" : "partial";
  return afterWrite(e, change, "", done);
}

// -- tape FX ------------------------------------------------------------------------------------------------------

export interface TapeState {
  /** The plug in tape slot 1 (teenage engineering's tape), or null. */
  defaultPlugId: number | null;
  /** Some used pattern's tape track plays another plug. */
  replaced: boolean;
  /** The other plugs the used patterns' tape track plays. */
  plugIds: number[];
  names: string[];
  /** Used patterns (1–16) whose tape track plays another plug. */
  patterns: number[];
}

/** Whether a project's tape track is switched away from tape slot 1's plug, and to which plugs. */
export function projectTapeState(
  project: Uint8Array,
  slotMap: SlotMap,
  plugs: PlugsFile,
  catalog?: CatalogLookup,
): TapeState {
  const defaultPlugId = getCell(slotMap, TRACK_TAPE, 1);
  const patterns: number[] = [];
  const ids = new Set<number>();
  for (const p of usedPatterns(project)) {
    const id = getTrackPlug(project, p, TRACK_TAPE);
    if (id !== 0 && id !== defaultPlugId) {
      patterns.push(p);
      ids.add(id);
    }
  }
  const plugIds = [...ids].sort((a, b) => a - b);
  return {
    defaultPlugId,
    replaced: patterns.length > 0,
    plugIds,
    names: plugIds.map((id) => plugName(id, findPlug(plugs, id), catalog)),
    patterns,
  };
}

export interface TapeFxPlan {
  project: number;
  /** The plug the tape track plays after the change. */
  plugId: number;
  engines: EngineBundle[];
  nextSlotMap: SlotMap;
  slotChanges: SlotCellChange[];
  baseSlotConfiguration: Uint8Array;
  /** The project as read: the run refuses if the OP-Z's copy changed since. */
  baseProject: Uint8Array;
  nextProject: Uint8Array;
  /** Patterns (1–16) whose tape track changes. */
  patterns: number[];
  problems: string[];
  warnings: string[];
}

function projectChecks(snapshot: DeviceSnapshot, project: number, problems: string[]): Uint8Array | null {
  if (!Number.isInteger(project) || project < 1 || project > 10) {
    problems.push(`There is no project ${project}.`);
    return null;
  }
  const base = snapshot.projects.get(project);
  if (base === undefined) {
    problems.push(`Project ${project} was not read from the OP-Z.`);
    return null;
  }
  if (snapshot.active === null) {
    problems.push("The OP-Z did not say which project is open, so no project is changed. Try again.");
  } else if (snapshot.active.project === project) {
    problems.push(
      `Project ${project} is open on your OP-Z. Switch to another project on the OP-Z first, then try again.`,
    );
  }
  if (projectProblems(base).length) {
    problems.push(
      `Project ${project} was saved by an older OP-Z firmware or holds something unexpected; open it on the OP-Z, ` +
        "change something so it is saved again, then try again.",
    );
  }
  return base;
}

/**
 * Put an effect on a project's tape track: the effect goes into a free tape slot (2–10) if it is not on the tape track
 * yet, and the tape track's plug is switched in the patterns the OP-Z has used (it ignores changes to patterns it has
 * never used, op-free Q-50). Refuses the open project.
 */
export function planTapeFx(
  snapshot: DeviceSnapshot,
  request: { project: number; fx: EngineBundle | number; slot?: number },
  options: PlanOptions = {},
): TapeFxPlan {
  const problems: string[] = [];
  const warnings: string[] = [];
  const { slotMap, plugsFile, slotConfiguration } = snapshot.settings;
  const base = projectChecks(snapshot, request.project, problems) ?? new Uint8Array(0);
  const bundle = typeof request.fx === "number" ? null : request.fx;
  const plugId = bundle ? bundle.manifest.plug.id : (request.fx as number);
  const engines: EngineBundle[] = [];
  const plug: DevicePlug | undefined = findPlug(plugsFile, plugId);
  if (bundle) {
    const m = bundle.manifest;
    problems.push(...bundleProblems(bundle), ...deviceInstallProblems(bundle, plugsFile));
    if (m.caution && !options.allowCaution) problems.push(`${m.name} is not offered for a real OP-Z: ${m.caution}`);
    const issue = engineSlotProblem(m, TRACK_TAPE, request.slot ?? 2);
    if (issue) problems.push(issue);
    if (needsInstall(bundle, plugsFile)) engines.push(bundle);
  } else if (plug === undefined) {
    problems.push(`Sound ${plugId} is not on your OP-Z.`);
  } else {
    const issue = plugSlotProblem(plug, TRACK_TAPE, request.slot ?? 2, options.catalog?.(plugId));
    if (issue) problems.push(issue);
  }
  const defaultPlugId = getCell(slotMap, TRACK_TAPE, 1);
  if (plugId === defaultPlugId) problems.push("That is the OP-Z's own tape: use the revert instead.");

  let next = structuredClone(slotMap);
  let onTape: number | null = null;
  for (let s = 2; s <= SLOTS_PER_TRACK; s++) if (getCell(slotMap, TRACK_TAPE, s) === plugId) onTape ??= s;
  if (onTape === null) {
    let slot = request.slot;
    if (slot !== undefined) {
      const there = getCell(slotMap, TRACK_TAPE, slot);
      if (slot < 2 || slot > SLOTS_PER_TRACK) problems.push(`Tape slot ${slot} can't be used (2 to 10).`);
      else if (there !== null) {
        problems.push(
          `Tape slot ${slot} holds ${plugName(there, findPlug(plugsFile, there), options.catalog)}; pick a free slot.`,
        );
      }
    } else {
      for (let s = 2; s <= SLOTS_PER_TRACK && slot === undefined; s++)
        if (getCell(slotMap, TRACK_TAPE, s) === null) slot = s;
      if (slot === undefined) problems.push("The tape track has no free slot (2 to 10). Free one first.");
    }
    if (slot !== undefined && slot >= 2 && slot <= SLOTS_PER_TRACK) next = setCell(next, TRACK_TAPE, slot, plugId);
  }
  const afterPlugs = withPendingEngines(plugsFile, engines);
  problems.push(...slotMapProblems(next, afterPlugs, slotMap));

  let patterns: number[] = [];
  let nextProject = base;
  if (base.length) {
    patterns = usedPatterns(base).filter((p) => getTrackPlug(base, p, TRACK_TAPE) !== plugId);
    if (usedPatterns(base).length === 0) {
      problems.push(
        `Project ${request.project} has no pattern with notes yet, and the OP-Z ignores changes to patterns it has ` +
          "never used. Play something in it first.",
      );
    } else if (patterns.length) {
      nextProject = setTrackPlug(base, TRACK_TAPE, plugId, patterns);
      warnings.push("Patterns without notes keep the OP-Z's own tape.");
    }
  }
  const catalog: CatalogLookup = (id) => (bundle && id === plugId ? bundle.manifest : options.catalog?.(id));
  return {
    project: request.project,
    plugId,
    engines,
    nextSlotMap: next,
    slotChanges: cellChanges(slotMap, next, plugsFile, afterPlugs, catalog),
    baseSlotConfiguration: slotConfiguration,
    baseProject: base,
    nextProject,
    patterns,
    problems: [...new Set(problems)],
    warnings,
  };
}

/** Put teenage engineering's tape (tape slot 1) back on a project's tape track, in every used pattern. */
export function planTapeRevert(snapshot: DeviceSnapshot, request: { project: number }): TapeFxPlan {
  const problems: string[] = [];
  const { slotMap, slotConfiguration } = snapshot.settings;
  const base = projectChecks(snapshot, request.project, problems) ?? new Uint8Array(0);
  const plugId = getCell(slotMap, TRACK_TAPE, 1);
  if (plugId === null) problems.push("Tape slot 1 is empty, so there is no OP-Z tape to go back to.");
  let patterns: number[] = [];
  let nextProject = base;
  if (base.length && plugId !== null) {
    patterns = usedPatterns(base).filter((p) => getTrackPlug(base, p, TRACK_TAPE) !== plugId);
    if (patterns.length) nextProject = setTrackPlug(base, TRACK_TAPE, plugId, patterns);
  }
  return {
    project: request.project,
    plugId: plugId ?? 0,
    engines: [],
    nextSlotMap: structuredClone(slotMap),
    slotChanges: [],
    baseSlotConfiguration: slotConfiguration,
    baseProject: base,
    nextProject,
    patterns,
    problems,
    warnings: [],
  };
}

/**
 * Run a tape plan: refuse if the project changed on the OP-Z since it was read, install the effect if needed, write
 * the slot map if it changes, then write the project (verified, rolled back on a difference).
 */
export async function runTapeFx(
  opz: Opz,
  plan: TapeFxPlan,
  options: { onProgress?: ProgressFn; allowCaution?: boolean } = {},
): Promise<{ restartNeeded: boolean; slotsWritten: boolean; projectWritten: boolean }> {
  if (plan.problems.length) {
    throw new OpzRefusedError(`This change can't be made: ${plan.problems.join(" ")} ${NOTHING_CHANGED}`, {
      details: plan.problems,
    });
  }
  const changesProject = !bytesEqual(plan.baseProject, plan.nextProject);
  if (changesProject) {
    const active = await opz.readActive();
    if (active === null || active.project === plan.project) {
      throw new OpzConflictError(
        active === null
          ? `Your OP-Z did not say which project is open, so project ${plan.project} was not changed. Try again.`
          : `Project ${plan.project} is open on your OP-Z now. Switch to another project on the OP-Z, then try again. ${NOTHING_CHANGED}`,
      );
    }
    const now = await opz.readProject(plan.project, options.onProgress);
    if (!bytesEqual(now, plan.baseProject)) {
      throw new OpzConflictError(
        `Project ${plan.project} changed on your OP-Z since it was read. ${NOTHING_CHANGED} Read it again, then retry.`,
      );
    }
  }
  let restartNeeded = false;
  const applied: string[] = [];
  if (plan.engines.length) {
    const r = await opz.install(plan.engines, options);
    restartNeeded = r.restartNeeded;
    if (r.installed.length) applied.push(`installed ${r.installed.join(", ")}`);
  }
  let slotsWritten = false;
  try {
    if (plan.slotChanges.length) {
      await opz.writeSlotMap(plan.nextSlotMap, plan.baseSlotConfiguration, { onProgress: options.onProgress });
      slotsWritten = true;
      applied.push("the effect is in its tape slot");
    }
    if (changesProject) await opz.writeProject(plan.project, plan.nextProject, { onProgress: options.onProgress });
  } catch (e) {
    throw keptSteps(e, applied);
  }
  return { restartNeeded, slotsWritten, projectWritten: changesProject };
}
