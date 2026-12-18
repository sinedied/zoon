/** `opz new`: start an engine from an SDK template with a free plug id and memory slot. */

import { cpSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  AUTHOR_RE,
  type EngineKind,
  type EngineRange,
  engineNameProblem,
  type SlotClassKb,
  slotClassOf,
} from "@zoon/core";
import { pickPlugId, pickSlot, plugIdRefusal, recordAllocation, slotRefusal, usedResources } from "./allocations.ts";
import { writeEngineStatus } from "./engine-status.ts";
import { rangeTables } from "./ranges.ts";
import { linkSource } from "./sources.ts";
import { exists, paths, ROOT } from "./util.ts";

export const TEMPLATE_NAME = "my_engine";
const KINDS: readonly EngineKind[] = ["synth", "drum", "fx"];

export interface ScaffoldRequest {
  name: string;
  kind: string;
  /** Slot class in KB; undefined: 5 KB, then 10 KB when 5 KB is full. */
  size?: number;
  slot?: number;
  plugId?: number;
  /** Folder that receives `<name>/` (default: engines/). */
  into?: string;
  /** An effect for the tape track only (trackmask 0x400, "tape": true). */
  tape?: boolean;
  /** An effect for the master track only, in place (the master template: trackmask 0x800, "master": true). */
  master?: boolean;
  /** Whose slot and plug id: zoon's (default) or the community's (community/engines/, its tables). */
  range?: EngineRange;
  /** plug.json's author, a GitHub handle. */
  author?: string;
}

export interface ScaffoldPlan {
  name: string;
  kind: EngineKind;
  slot: number;
  classKb: SlotClassKb;
  plugId: number;
  template: string;
  dest: string;
  tape: boolean;
  master: boolean;
  range: EngineRange;
  author?: string;
}

/** The range `opz new` takes without --zoon or --community: zoon's for a maintainer (internal/ is there), else the community's. */
export function defaultRange(root = ROOT): EngineRange {
  return exists(paths(root).internal) ? "zoon" : "community";
}

/** Check everything and choose the slot and plug id. Writes nothing; throws an Error with the reason. */
export function planScaffold(req: ScaffoldRequest, root = ROOT): ScaffoldPlan {
  const p = paths(root);
  const nameProblem = engineNameProblem(req.name);
  if (nameProblem) throw new Error(nameProblem);
  if (!KINDS.includes(req.kind as EngineKind)) throw new Error(`--kind must be one of ${KINDS.join(", ")}`);
  const kind = req.kind as EngineKind;
  if (req.tape && kind !== "fx")
    throw new Error("--tape is for effects (--kind fx): only effects run on the tape track");
  if (req.master && kind !== "fx")
    throw new Error("--master is for effects (--kind fx): only effects run on the master track");
  if (req.master && req.tape) throw new Error("--master and --tape: an engine is made for one of them");
  const range = req.range ?? "zoon";
  const tables = rangeTables(range, root);
  if (range === "community" && !exists(tables.slotsTable)) {
    throw new Error("no community/ (or its memory-slots.md): run npm run community first");
  }
  if (req.author !== undefined && !AUTHOR_RE.test(req.author))
    throw new Error(`--author ${req.author} is no GitHub handle`);
  const dest = join(resolve(req.into ?? tables.engines), req.name);
  if (exists(dest)) throw new Error(`${dest} already exists`);
  const used = usedResources(root);
  if ([...used.slots.values(), ...used.ids.values()].includes(req.name) || exists(join(p.engines, req.name))) {
    throw new Error(
      `an engine named ${req.name} is already allocated (dev/sdk/memory-slots.md, community/memory-slots.md)`,
    );
  }

  let slot = req.slot;
  if (slot !== undefined) {
    const refusal = slotRefusal(slot, used.slots, req.name, range);
    if (refusal) throw new Error(refusal);
    if (req.size !== undefined && slotClassOf(slot) !== req.size) {
      throw new Error(`memory slot ${slot} is in the ${slotClassOf(slot)} KB class, not ${req.size} KB`);
    }
  } else {
    if (req.size !== undefined && ![5, 10, 50].includes(req.size)) throw new Error("--size is 5, 10 or 50 (KB)");
    const classes: SlotClassKb[] = req.size === undefined ? [5, 10] : [req.size as SlotClassKb];
    for (const c of classes) {
      slot = pickSlot(used.slots, c, req.name, range) ?? undefined;
      if (slot !== undefined) break;
    }
    if (slot === undefined) {
      const whose = range === "community" ? "the community's" : "zoon's";
      const hint = range === "community" ? "try --size 10" : "try --size 10 or --size 50";
      throw new Error(`no free slot left in ${whose} ${classes.join(" and ")} KB range (${tables.slotsName}); ${hint}`);
    }
  }

  let plugId = req.plugId;
  if (plugId !== undefined) {
    const refusal = plugIdRefusal(plugId, used.ids, range);
    if (refusal) throw new Error(refusal);
  } else {
    plugId = pickPlugId(used.ids, range) ?? undefined;
    if (plugId === undefined)
      throw new Error(`every plug id of ${range === "community" ? "the community's" : "zoon's"} range is taken`);
  }
  return {
    name: req.name,
    kind,
    slot,
    classKb: slotClassOf(slot),
    plugId,
    template: join(p.templates, req.master ? "master" : kind),
    dest,
    tape: !!req.tape,
    master: !!req.master,
    range,
    ...(req.author ? { author: req.author } : {}),
  };
}

function fill(text: string, plan: ScaffoldPlan): string {
  return text
    .replaceAll(TEMPLATE_NAME, plan.name)
    .replaceAll("@SLOT@", String(plan.slot))
    .replaceAll("@SLOT_CLASS@", `${plan.classKb} KB`)
    .replaceAll("@PLUG_ID@", String(plan.plugId));
}

/** The tape template's first scenario (the FX template's scenarios and goldens are FX1/FX2's). */
const TAPE_SCENARIO = `# ${TEMPLATE_NAME}: on the tape track, fed by the tracks marked for tape (the input plays as the lead, marked). The
# tape has no LFO and two pages (P1, P2, filter, resonance; FX1, FX2, pan, level): P1, P2, pan and level are swept,
# notes 53-76 are its keys. Listen, then \`opz golden\`.
tempo 120
steps 32
tail 1.0
track tape
input saw 110 0.4
gain 1
sweep p1 0 255 4 12
sweep p2 0 255 12 20
sweep pan 0 255 20 24
sweep level 255 64 24 28
note 8 53 4 100
note 16 54 4 100
note 24 76 4 100
expect sound 0 32
expect peak_below 0
`;

/** Make a fresh effect a tape effect: trackmask 0x400, "tape": true, no flags; a tape scenario, no goldens. */
function makeTape(dest: string): void {
  const plug = join(dest, "plug.json");
  let text = readFileSync(plug, "utf8");
  for (const [from, to] of [
    ['"kind": "fx",', '"kind": "fx",\n  "tape": true,'],
    ['"trackmask": 768,', '"trackmask": 1024,'],
    ['"flags": 1,', '"flags": 0,'],
  ] as const) {
    if (!text.includes(from)) throw new Error(`template plug.json has no ${from}`);
    text = text.replace(from, to);
  }
  writeFileSync(plug, text);
  const tests = join(dest, "tests");
  for (const f of readdirSync(tests)) if (f.endsWith(".scn")) rmSync(join(tests, f));
  rmSync(join(tests, "golden"), { recursive: true, force: true });
  writeFileSync(join(tests, "basic.scn"), TAPE_SCENARIO);
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const path = join(dir, f);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

/** Copy the template, fill in name, slot and id, record the slot. Returns the files written. */
export function scaffold(plan: ScaffoldPlan, root = ROOT): string[] {
  if (exists(plan.dest)) throw new Error(`${plan.dest} already exists`);
  cpSync(plan.template, plan.dest, {
    recursive: true,
    filter: (src) => !/[/\\](build|dist|node_modules)$/.test(src) && !src.endsWith(".DS_Store"),
  });
  renameSync(join(plan.dest, "engine.c"), join(plan.dest, `${plan.name}.c`));
  if (plan.tape) makeTape(plan.dest);
  const files = walk(plan.dest);
  for (const file of files) {
    if (file.endsWith(".sha256")) continue;
    let text = readFileSync(file, "utf8");
    if (file === join(plan.dest, "plug.json")) {
      for (const [from, to] of [
        ['"memoryslot": 0,', `"memoryslot": ${plan.slot},`],
        ['"id": 0,', `"id": ${plan.plugId},`],
      ] as const) {
        if (!text.includes(from)) throw new Error(`template plug.json has no ${from}`);
        text = text.replace(from, to);
      }
      if (plan.author) text = text.replace(/\n}\s*$/, `,\n  "author": "${plan.author}"\n}\n`);
    }
    writeFileSync(file, fill(text, plan));
  }
  const p = paths(root);
  const tables = rangeTables(plan.range, root);
  const parent = resolve(plan.dest, "..");
  const inactive = parent === resolve(p.inactiveEngines);
  const written = [...files.sort()];
  if (!inactive) {
    recordAllocation(
      { slot: plan.slot, engine: plan.name, plugId: plan.plugId, kind: plan.kind, status: "scaffolded" },
      root,
      plan.range,
    );
    written.push(tables.slotsTable);
  }
  if (parent === resolve(tables.engines)) {
    const kind = plan.tape ? "tape fx" : plan.master ? "master fx" : plan.kind;
    const row = { engine: plan.name, kind, status: "in development" };
    if (writeEngineStatus(row, root, plan.range)) written.push(tables.statusTable);
  }
  if (plan.range === "community" && parent === resolve(p.communityEngines)) {
    const link = linkSource("community", root);
    if (link.blocked.length) throw new Error(`engines/${plan.name} is in the way of the community engine's link`);
  }
  return written;
}
