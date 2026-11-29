/**
 * Put plugs in slots, installing zoon engines as needed. Plans are pure: they check every rule and list problems;
 * `runInstall` refuses a plan with problems and writes in a safe order (engines, then one verified slot-map write).
 */

import type { InstallResult, Opz, ProgressFn } from "./device.ts";
import type { EngineBundle, EngineManifest } from "./engine/index.ts";
import { afterWrite, NOTHING_CHANGED, OpzError, OpzRefusedError } from "./errors.ts";
import { bundleProblems, deviceInstallProblems, enginePath } from "./formats/patch.ts";
import {
  type CatalogLookup,
  fileStem,
  findPlug,
  getCell,
  isUserSample,
  type PlugsFile,
  type SlotMap,
  setCell,
  slotCells,
  slotMapProblems,
  trackLabel,
  unknownEnginesProblem,
} from "./formats/settings.ts";
import { cellChanges, type DeviceSnapshot, type SlotCellChange, withPendingEngines } from "./restore.ts";
import { engineSlotProblem, lockedSlot, plugSlotProblem } from "./trackrules.ts";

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

/** An engine the OP-Z has in an older version, replaced by a newer one (every slot holding it gets the new one). */
export interface EngineUpdate {
  name: string;
  plugId: number;
  /** The plug version on the OP-Z. */
  from: number;
  /** The plug version that replaces it. */
  to: number;
}

export interface InstallPlan {
  nextSlotMap: SlotMap;
  /** The slot map the plan started from (writeSlotMap refuses if the OP-Z changed since). */
  baseSlotConfiguration: Uint8Array;
  /** Engines to install first (missing or older on the OP-Z). */
  engines: EngineBundle[];
  /** Those of `engines` that replace an older version on the OP-Z. */
  updates: EngineUpdate[];
  changes: SlotCellChange[];
  /** Reasons not to run (nothing is written while any is listed). */
  problems: string[];
  warnings: string[];
  /** Your samples this plan replaces in the last slot that held them (content mode deletes a sample in no slot). */
  releasedSamples: number[];
}

export interface PlanOptions {
  /** zoon manifests by plug id, to check where installed zoon plugs may go and to name them. */
  catalog?: CatalogLookup;
  /** Allow engines with a `caution` (the demo OP-Z only). */
  allowCaution?: boolean;
  /** Engines already on the OP-Z to bring up to date where they are, without changing a slot. */
  updates?: readonly EngineBundle[];
}

function where(track: number, slot: number): string {
  return `${trackLabel(track)} slot ${slot}`;
}

/** Whether a bundle must be sent: its plug is missing or older on the device. */
function needsInstall(bundle: EngineBundle, plugs: PlugsFile): boolean {
  const plug = findPlug(plugs, bundle.manifest.plug.id);
  return plug === undefined || plug.version < bundle.manifest.plug.version;
}

/** An engine of `entries` that the OP-Z holding `plugs` has in an older version. */
export interface OutdatedEngine<T> {
  entry: T;
  /** The plug version on the OP-Z. */
  from: number;
  /** The entry's plug version. */
  to: number;
}

/** The entries (catalog entries or bundles) whose plug the OP-Z has, from the same engine, in an older version. */
export function outdatedEngines<T extends { manifest: EngineManifest }>(
  plugs: PlugsFile,
  entries: readonly T[],
): OutdatedEngine<T>[] {
  const out = new Map<number, OutdatedEngine<T>>();
  for (const entry of entries) {
    const m = entry.manifest;
    const plug = findPlug(plugs, m.plug.id);
    if (out.has(m.plug.id) || !plug || plug.engine !== enginePath(m.name) || plug.version >= m.plug.version) continue;
    out.set(m.plug.id, { entry, from: plug.version, to: m.plug.version });
  }
  return [...out.values()];
}

/** Why `b` can't go to the OP-Z holding `plugs` along with the plan's other engines (empty: fine). */
function engineProblems(
  b: EngineBundle,
  plugs: PlugsFile,
  manifests: ReadonlyMap<number, EngineManifest>,
  allowCaution?: boolean,
): string[] {
  const m = b.manifest;
  const issues = [...bundleProblems(b), ...deviceInstallProblems(b, plugs)];
  if (m.caution && !allowCaution) issues.push(`${m.name} is not offered for a real OP-Z: ${m.caution}`);
  const other = manifests.get(m.plug.id);
  if (other && other.name !== m.name) issues.push(`${other.name} and ${m.name} share plug id ${m.plug.id}`);
  for (const [id, o] of manifests) {
    if (id !== m.plug.id && o.memoryslot === m.memoryslot)
      issues.push(`${o.name} and ${m.name} share memory slot ${m.memoryslot}`);
  }
  return issues;
}

/** Plan slot edits: each cell gets an engine (installed if needed), an installed plug, or nothing. */
export function planInstall(
  snapshot: Pick<DeviceSnapshot, "settings">,
  edits: readonly InstallEdit[],
  options: PlanOptions = {},
): InstallPlan {
  const { slotMap, plugsFile, slotConfiguration } = snapshot.settings;
  const unknown = unknownEnginesProblem(plugsFile);
  const problems: string[] = unknown ? [unknown] : [];
  const warnings: string[] = [];
  const engines = new Map<number, EngineBundle>();
  const manifests = new Map<number, EngineManifest>();
  const seen = new Set<string>();
  /** Send `b` when the OP-Z lacks it or has an older version; keep a newer one. */
  const queue = (b: EngineBundle) => {
    const m = b.manifest;
    manifests.set(m.plug.id, m);
    const installed = findPlug(plugsFile, m.plug.id);
    if (needsInstall(b, plugsFile)) engines.set(m.plug.id, b);
    else if (installed && installed.version > m.plug.version) {
      warnings.push(`Your OP-Z has a newer version of ${m.name} (${installed.version}); it is kept.`);
    }
  };
  let next = structuredClone(slotMap);
  const replaced = new Map<number, string>();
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
    if (current && isUserSample(current) && targetId !== currentId) replaced.set(current.id, fileStem(current.samples));
    if (e.target.kind === "engine") {
      const b = e.target.bundle;
      const issues = engineProblems(b, plugsFile, manifests, options.allowCaution);
      const slotIssue = engineSlotProblem(b.manifest, e.track, e.slot);
      if (slotIssue) issues.push(slotIssue);
      if (issues.length) {
        problems.push(...issues.map((i) => `${at}: ${i}.`));
        continue;
      }
      queue(b);
    } else if (e.target.kind === "plug") {
      const plug = findPlug(plugsFile, e.target.plugId);
      if (plug === undefined) {
        problems.push(`${at}: plug ${e.target.plugId} is not on your OP-Z.`);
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
  for (const b of options.updates ?? []) {
    const m = b.manifest;
    if (!findPlug(plugsFile, m.plug.id)) {
      problems.push(`${m.name} is not on your OP-Z: pick a slot for it to install it.`);
      continue;
    }
    const issues = engineProblems(b, plugsFile, manifests, options.allowCaution);
    if (issues.length) {
      problems.push(...issues.map((i) => `${i}.`));
      continue;
    }
    queue(b);
  }
  const bundles = [...engines.values()];
  const afterPlugs = withPendingEngines(plugsFile, bundles);
  const placed = new Set(slotCells(next).values());
  const released = [...replaced.keys()].filter((id) => !placed.has(id));
  for (const id of released) {
    warnings.push(
      `Your sample "${replaced.get(id)}" is in no slot now: the OP-Z deletes it the next time it goes into content mode.`,
    );
  }
  problems.push(...slotMapProblems(next, afterPlugs, slotMap, { release: new Set(released) }));
  const catalog: CatalogLookup = (id) => manifests.get(id) ?? options.catalog?.(id);
  return {
    nextSlotMap: next,
    baseSlotConfiguration: slotConfiguration,
    engines: bundles,
    updates: bundles.flatMap((b) => {
      const m = b.manifest;
      const plug = findPlug(plugsFile, m.plug.id);
      return plug ? [{ name: m.name, plugId: m.plug.id, from: plug.version, to: m.plug.version }] : [];
    }),
    changes: cellChanges(slotMap, next, plugsFile, afterPlugs, catalog),
    problems: [...new Set(problems)],
    warnings: [...new Set(warnings)],
    releasedSamples: released,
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
  let result: InstallResult = { installed: [], added: [], skipped: [], restartNeeded: false };
  if (plan.engines.length) result = await opz.install(plan.engines, options);
  let slotsWritten = false;
  if (plan.changes.length) {
    try {
      await opz.writeSlotMap(plan.nextSlotMap, plan.baseSlotConfiguration, {
        onProgress: options.onProgress,
        releaseSamples: plan.releasedSamples,
      });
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
