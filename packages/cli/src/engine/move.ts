/**
 * `opz community move`: an engine made among zoon's (engines/<name>/, zoon's slot and plug id, its rows in zoon's
 * tables) becomes a community engine (community/engines/<name>/, linked back, the community's slot and plug id, its
 * rows in the community's tables, both versions raised so a unit that had it re-imports it). Within the community,
 * it moves an engine to another slot (the fix when two contributions took the same one).
 */

import { cpSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AUTHOR_RE, engineGroup, type SlotClassKb, slotClassOf } from "@zoon/core";
import {
  pickPlugId,
  pickSlot,
  plugIdRefusal,
  readAllocations,
  recordAllocation,
  removeAllocation,
  slotRefusal,
  usedResources,
} from "./allocations.ts";
import { type EngineDir, loadEngine } from "./engine-dir.ts";
import { readEngineStatus, removeEngineStatus, writeEngineStatus } from "./engine-status.ts";
import { rangeTables } from "./ranges.ts";
import { engineSource, linkSource } from "./sources.ts";
import { exists, paths, ROOT } from "./util.ts";

export interface MoveRequest {
  dir: string;
  /** A specific free slot of the community's (default: the next one of its class). */
  slot?: number;
  /** A specific free plug id of the community's (default: the next one; an engine already the community's keeps its own). */
  plugId?: number;
  author?: string;
}

export interface MovePlan {
  name: string;
  /** "adopt": zoon's → the community's. "reslot": within the community. */
  action: "adopt" | "reslot";
  from: { dir: string; slot: number; plugId: number };
  to: { dir: string; slot: number; plugId: number; classKb: SlotClassKb };
  versions: { engine: number; plug: number };
  author?: string;
}

/** Checks everything and chooses the slot and plug id. Writes nothing; throws an Error with the reason. */
export function planMove(req: MoveRequest, root = ROOT): MovePlan {
  const e: EngineDir = loadEngine(req.dir);
  const p = paths(root);
  const name = e.manifest.name;
  const source = engineSource(e.dir, root);
  if (source === "internal") throw new Error(`${name} is a private engine (internal/): it never leaves zoon-internal`);
  if (e.dir.startsWith(p.testEngines) || e.dir.startsWith(p.inactiveEngines) || e.template) {
    throw new Error(`${name} is not an engine of engines/ (test, inactive or template)`);
  }
  if (!exists(rangeTables("community", root).slotsTable)) throw new Error("no community/: run npm run community first");
  const action = source === "community" ? "reslot" : "adopt";
  if (action === "adopt") {
    const released =
      readAllocations(root).some((a) => a.engine === name && a.status === "released") ||
      readEngineStatus(root).some((r) => r.engine === name && r.status === "released");
    if (released) throw new Error(`${name} is released among zoon's engines: its slot and plug id stay zoon's`);
  }
  if (req.author !== undefined && !AUTHOR_RE.test(req.author))
    throw new Error(`--author ${req.author} is no GitHub handle`);

  const used = usedResources(root);
  for (const map of [used.slots, used.ids]) for (const [k, v] of map) if (v === name) map.delete(k);
  const from = { dir: e.dir, slot: e.manifest.memoryslot, plugId: e.manifest.plug.id };
  let slot = req.slot;
  if (slot !== undefined) {
    const refusal = slotRefusal(slot, used.slots, name, "community");
    if (refusal) throw new Error(refusal);
  } else {
    const classKb = slotClassOf(from.slot);
    const classes: SlotClassKb[] = classKb === 5 ? [5, 10] : [classKb];
    // moving within the community: never back to the slot it has
    const taken = new Map(used.slots);
    if (action === "reslot") taken.set(from.slot, name);
    for (const c of classes) {
      slot = pickSlot(taken, c, name, "community") ?? undefined;
      if (slot !== undefined) break;
    }
    if (slot === undefined) {
      throw new Error(
        classKb === 50
          ? "the community has no 50 KB slots: fit the engine in 10 KB, then pass --slot with one of the community's"
          : `no free slot left in the community's ${classes.join(" and ")} KB range (community/memory-slots.md)`,
      );
    }
  }
  if (action === "reslot" && slot === from.slot) throw new Error(`${name} is in memory slot ${slot} already`);
  let plugId = req.plugId;
  if (plugId !== undefined) {
    const refusal = plugIdRefusal(plugId, used.ids, "community");
    if (refusal) throw new Error(refusal);
  } else if (action === "reslot") plugId = from.plugId;
  else {
    plugId = pickPlugId(used.ids, "community") ?? undefined;
    if (plugId === undefined) throw new Error("every plug id of the community's range is taken");
  }
  const versions = { engine: e.manifest.engine_version + 1, plug: e.manifest.plug.version + 1 };
  if (versions.engine > 127 || versions.plug > 127) throw new Error(`${name}'s versions would pass 127 (one byte)`);
  const dir = action === "adopt" ? join(p.communityEngines, name) : e.dir;
  if (action === "adopt" && exists(dir)) throw new Error(`${dir} already exists`);
  return {
    name,
    action,
    from,
    to: { dir, slot, plugId, classKb: slotClassOf(slot) },
    versions,
    ...(req.author ? { author: req.author } : {}),
  };
}

/** plug.json with its slot, plug id, versions (and author) replaced, its formatting kept. */
function rewriteManifest(text: string, plan: MovePlan): string {
  const set = (t: string, re: RegExp, value: string) => {
    if (!re.test(t)) throw new Error(`plug.json has no ${re.source}`);
    return t.replace(re, (_m, head: string) => `${head}${value}`);
  };
  let out = set(text, /("memoryslot":\s*)\d+/, String(plan.to.slot));
  out = set(out, /("engine_version":\s*)\d+/, String(plan.versions.engine));
  out = set(out, /("plug":\s*\{[^}]*?"id":\s*)\d+/, String(plan.to.plugId));
  out = set(out, /("plug":\s*\{[^}]*?"version":\s*)\d+/, String(plan.versions.plug));
  if (plan.author) {
    out = /"author":/.test(out)
      ? out.replace(/("author":\s*)"[^"]*"/, `$1"${plan.author}"`)
      : out.replace(/\n}\s*$/, `,\n  "author": "${plan.author}"\n}\n`);
  }
  return out;
}

/** Moves the engine and its rows. Returns the files written or moved. */
export function move(plan: MovePlan, root = ROOT): string[] {
  const p = paths(root);
  const written: string[] = [];
  const statusRow =
    readEngineStatus(root, plan.action === "adopt" ? "zoon" : "community").find((r) => r.engine === plan.name) ?? null;
  const allocation = readAllocations(root, plan.action === "adopt" ? "zoon" : "community").find(
    (a) => a.engine === plan.name && !a.status.startsWith("retired"),
  );
  if (plan.action === "adopt") {
    try {
      renameSync(plan.from.dir, plan.to.dir);
    } catch {
      cpSync(plan.from.dir, plan.to.dir, { recursive: true });
      rmSync(plan.from.dir, { recursive: true, force: true });
    }
    written.push(plan.to.dir);
    if (removeAllocation(plan.name, root, "zoon")) written.push(p.slotsTable);
    if (removeEngineStatus(plan.name, root, "zoon")) written.push(p.statusTable);
  } else {
    removeAllocation(plan.name, root, "community");
  }
  const manifest = join(plan.to.dir, "plug.json");
  writeFileSync(manifest, rewriteManifest(readFileSync(manifest, "utf8"), plan));
  written.push(manifest);
  const e = loadEngine(plan.to.dir);
  // a released community engine moved to another slot stays released
  const status = plan.action === "reslot" && allocation ? allocation.status : "scaffolded";
  recordAllocation(
    { slot: plan.to.slot, engine: plan.name, plugId: plan.to.plugId, kind: e.kind, status },
    root,
    "community",
  );
  written.push(p.communitySlotsTable);
  if (plan.action === "adopt" || !statusRow) {
    writeEngineStatus(
      {
        engine: plan.name,
        kind: engineGroup(e.manifest),
        status: statusRow?.status === "experimental" ? "experimental" : "in development",
        cpu: statusRow?.cpu ?? "",
      },
      root,
      "community",
    );
    written.push(p.communityStatusTable);
  }
  if (plan.action === "adopt") {
    const link = linkSource("community", root);
    if (link.blocked.length) throw new Error(`engines/${plan.name} is in the way of the community engine's link`);
  }
  return written;
}
