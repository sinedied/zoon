/**
 * Slot and plug id allocations: zoon's table in dev/sdk/memory-slots.md and the community's in
 * community/memory-slots.md (machine-readable, `opz new` appends to them), plus every engine folder's plug.json. Each
 * range allocates only its own slots and ids (ranges.ts), but a clash is checked against both.
 */

import { readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  COMMUNITY_PLUG_IDS,
  type EngineRange,
  isSamplePlugId,
  PLUG_IDS,
  rangeSlots,
  SAMPLE_PLUG_IDS,
  type SlotClassKb,
  sharedSlotProblem,
  slotClassOf,
  slotProblem,
  slotRange,
} from "@zoon/core";
import { listEngines, listTestEngines, readJson } from "./engine-dir.ts";
import { plugIdRange, rangeTables } from "./ranges.ts";
import { exists, paths } from "./util.ts";

export const ALLOCATION_HEADER = "| Slot | Class | Engine | Plug id | Kind | Status |";

export interface Allocation {
  slot: number;
  engine: string;
  plugId: number | null;
  kind: string;
  status: string;
}

const tableOf = (root: string | undefined, range: EngineRange) => rangeTables(range, root).slotsTable;

/** The rows of a range's allocation table (none when the table isn't there: the community's without its clone). */
export function readAllocations(root?: string, range: EngineRange = "zoon"): Allocation[] {
  const file = tableOf(root, range);
  if (!exists(file)) return [];
  const lines = readFileSync(file, "utf8").split("\n");
  const start = lines.findIndex((l) => l.startsWith(ALLOCATION_HEADER));
  if (start < 0) return [];
  const rows: Allocation[] = [];
  for (const line of lines.slice(start + 2)) {
    if (!line.startsWith("|")) break;
    const cells = line
      .slice(1, line.endsWith("|") ? -1 : undefined)
      .split("|")
      .map((c) => c.trim());
    const slot = Number.parseInt(cells[0] ?? "", 10);
    if (Number.isNaN(slot)) continue;
    const id = Number.parseInt(cells[3] ?? "", 10);
    rows.push({
      slot,
      engine: (cells[2] ?? "").replace(/`/g, ""),
      plugId: Number.isNaN(id) ? null : id,
      kind: cells[4] ?? "",
      status: cells[5] ?? "",
    });
  }
  return rows;
}

/** The rows of both tables. */
export function readAllAllocations(root?: string): Allocation[] {
  return [...readAllocations(root, "zoon"), ...readAllocations(root, "community")];
}

const allocationRow = (a: Allocation) =>
  `| ${a.slot} | ${slotClassOf(a.slot)} KB | \`${a.engine}\` | ${a.plugId ?? "—"} | ${a.kind} | ${a.status} |`;

/** Append a row to a range's allocation table. */
export function recordAllocation(a: Allocation, root?: string, range: EngineRange = "zoon"): void {
  const file = tableOf(root, range);
  if (!exists(file))
    throw new Error(`no ${file}: ${range === "community" ? "run npm run community first" : "missing"}`);
  const lines = readFileSync(file, "utf8").split("\n");
  const start = lines.findIndex((l) => l.startsWith(ALLOCATION_HEADER));
  if (start < 0) throw new Error(`${file} has no allocation table (${ALLOCATION_HEADER})`);
  let end = start + 2;
  while (end < lines.length && lines[end]!.startsWith("|")) end++;
  lines.splice(end, 0, allocationRow(a));
  writeFileSync(file, lines.join("\n"));
}

/** Removes an engine's row from a range's allocation table. Returns false when it has none. */
export function removeAllocation(engine: string, root?: string, range: EngineRange = "zoon"): boolean {
  const file = tableOf(root, range);
  if (!exists(file)) return false;
  const lines = readFileSync(file, "utf8").split("\n");
  const start = lines.findIndex((l) => l.startsWith(ALLOCATION_HEADER));
  if (start < 0) return false;
  for (let i = start + 2; i < lines.length && lines[i]!.startsWith("|"); i++) {
    const cells = lines[i]!.split("|").map((c) => c.trim());
    if ((cells[3] ?? "").replace(/`/g, "") !== engine || (cells[6] ?? "").startsWith("retired")) continue;
    lines.splice(i, 1);
    writeFileSync(file, lines.join("\n"));
    return true;
  }
  return false;
}

/** Every engine folder: engines/ (links included), the test engines, the community's clone. */
export function engineFolders(root?: string): string[] {
  const community = paths(root).communityEngines;
  const cloned = exists(community)
    ? readdirSync(community)
        .filter((f) => exists(join(community, f, "plug.json")))
        .map((f) => join(community, f))
    : [];
  const linked = listEngines(root);
  const real = new Set(linked.map((d) => realpathSync(d)));
  return [...linked, ...listTestEngines(root), ...cloned.filter((d) => !real.has(realpathSync(d)))];
}

/**
 * Slots and plug ids already taken, in both ranges: both tables' rows, every engine folder's and the test engines'.
 */
export function usedResources(root?: string): { slots: Map<number, string>; ids: Map<number, string> } {
  const slots = new Map<number, string>();
  const ids = new Map<number, string>();
  for (const a of readAllAllocations(root)) {
    slots.set(a.slot, a.engine);
    if (a.plugId !== null) ids.set(a.plugId, a.engine);
  }
  for (const dir of engineFolders(root)) {
    const m = readJson(`${dir}/plug.json`) as { name?: string; memoryslot?: unknown; plug?: { id?: unknown } };
    const name = m.name ?? dir;
    if (Number.isInteger(m.memoryslot)) slots.set(m.memoryslot as number, name);
    if (Number.isInteger(m.plug?.id)) ids.set(m.plug!.id as number, name);
  }
  return { slots, ids };
}

/**
 * The next free slot of a range in a class (zoon's top down, the community's bottom up), or null when the class is
 * full. A slot a TE unreleased engine shares is skipped when engine `name` would load before it.
 */
export function pickSlot(
  used: ReadonlyMap<number, string>,
  classKb: SlotClassKb,
  name?: string,
  range: EngineRange = "zoon",
): number | null {
  return (
    rangeSlots(range)[classKb].find(
      (s) => !used.has(s) && slotProblem(s) === null && (name === undefined || sharedSlotProblem(s, name) === null),
    ) ?? null
  );
}

/** Why `slot` can't go to new engine `name` of a range, or null. */
export function slotRefusal(
  slot: number,
  used: ReadonlyMap<number, string>,
  name?: string,
  range: EngineRange = "zoon",
): string | null {
  const p = slotProblem(slot) ?? (name === undefined ? null : sharedSlotProblem(slot, name));
  if (p) return p;
  const owner = used.get(slot);
  if (owner) return `memory slot ${slot} is already taken by ${owner}`;
  const r = slotRange(slot);
  if (r !== range) {
    return r === "community"
      ? `memory slot ${slot} is the community's (dev/sdk/memory-slots.md): zoon's engines never take one`
      : `memory slot ${slot} is not one of the community's (dev/sdk/memory-slots.md § Community range)`;
  }
  return null;
}

/**
 * The first free plug id of a range: zoon's from PLUG_IDS.next up, then from the start of its range (skipping the
 * community's and the sample plugs'); the community's from its first up. Null when all are taken.
 */
export function pickPlugId(used: ReadonlyMap<number, string>, range: EngineRange = "zoon"): number | null {
  const order =
    range === "community"
      ? [[COMMUNITY_PLUG_IDS.first, COMMUNITY_PLUG_IDS.last]]
      : [
          [PLUG_IDS.next, PLUG_IDS.last],
          [PLUG_IDS.first, PLUG_IDS.next - 1],
        ];
  for (const [from, to] of order) {
    for (let id = from!; id <= to!; id++)
      if (plugIdRange(id) === range && !isSamplePlugId(id) && !used.has(id)) return id;
  }
  return null;
}

export function plugIdRefusal(
  id: number,
  used: ReadonlyMap<number, string>,
  range: EngineRange = "zoon",
): string | null {
  const r = plugIdRange(id);
  if (r === null) return `plug id ${id} is outside zoon's range ${PLUG_IDS.first}–${PLUG_IDS.last}`;
  const owner = used.get(id);
  if (owner) return `plug id ${id} is already taken by ${owner}`;
  if (isSamplePlugId(id)) {
    return `plug id ${id} is a sample plug's (${SAMPLE_PLUG_IDS.first}–${SAMPLE_PLUG_IDS.last}): engines never take one`;
  }
  if (r !== range) {
    return range === "community"
      ? `plug id ${id} is not one of the community's ${COMMUNITY_PLUG_IDS.first}–${COMMUNITY_PLUG_IDS.last}`
      : `plug id ${id} is the community's (${COMMUNITY_PLUG_IDS.first}–${COMMUNITY_PLUG_IDS.last}): zoon's engines never take one`;
  }
  return null;
}

/** Rewrite an engine's row in a range's table (plug id and status). Returns false when the engine has no row. */
export function updateAllocation(
  engine: string,
  patch: Partial<Pick<Allocation, "plugId" | "status">>,
  root?: string,
  range: EngineRange = "zoon",
): boolean {
  const file = tableOf(root, range);
  if (!exists(file)) return false;
  const lines = readFileSync(file, "utf8").split("\n");
  const start = lines.findIndex((l) => l.startsWith(ALLOCATION_HEADER));
  if (start < 0) return false;
  const rows = readAllocations(root, range);
  const row =
    rows.find((r) => r.engine === engine && !r.status.startsWith("retired")) ?? rows.find((r) => r.engine === engine);
  if (!row) return false;
  for (let i = start + 2; i < lines.length && lines[i]!.startsWith("|"); i++) {
    const cells = lines[i]!.split("|").map((c) => c.trim());
    // cells[0] is the empty text before the first "|": slot, class, engine follow.
    if (Number.parseInt(cells[1] ?? "", 10) !== row.slot || (cells[3] ?? "").replace(/`/g, "") !== engine) continue;
    lines[i] = allocationRow({ ...row, ...patch });
    writeFileSync(file, lines.join("\n"));
    return true;
  }
  return false;
}
