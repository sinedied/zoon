/**
 * zoon's slot and plug id allocations: the table in dev/sdk/memory-slots.md (machine-readable, `opz new` appends
 * to it) plus every `engines/<name>/plug.json` and `dev/engines/test/<name>/plug.json`.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { PLUG_IDS, type SlotClassKb, sharedSlotProblem, slotClassOf, slotProblem, ZOON_SLOTS } from "@zoon/core";
import { listEngines, listTestEngines, readJson } from "./engine-dir.ts";
import { exists, paths } from "./util.ts";

export const ALLOCATION_HEADER = "| Slot | Class | Engine | Plug id | Kind | Status |";

export interface Allocation {
  slot: number;
  engine: string;
  plugId: number | null;
  kind: string;
  status: string;
}

/** The rows of the allocation table. */
export function readAllocations(root?: string): Allocation[] {
  const file = paths(root).slotsTable;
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

/** Append a row to the allocation table. */
export function recordAllocation(a: Allocation, root?: string): void {
  const file = paths(root).slotsTable;
  const lines = readFileSync(file, "utf8").split("\n");
  const start = lines.findIndex((l) => l.startsWith(ALLOCATION_HEADER));
  if (start < 0) throw new Error(`${file} has no allocation table (${ALLOCATION_HEADER})`);
  let end = start + 2;
  while (end < lines.length && lines[end]!.startsWith("|")) end++;
  lines.splice(
    end,
    0,
    `| ${a.slot} | ${slotClassOf(a.slot)} KB | \`${a.engine}\` | ${a.plugId ?? "—"} | ${a.kind} | ${a.status} |`,
  );
  writeFileSync(file, lines.join("\n"));
}

/** Slots and plug ids already taken by zoon engines (table rows, engines/*\/plug.json and the test engines'). */
export function usedResources(root?: string): { slots: Map<number, string>; ids: Map<number, string> } {
  const slots = new Map<number, string>();
  const ids = new Map<number, string>();
  for (const a of readAllocations(root)) {
    slots.set(a.slot, a.engine);
    if (a.plugId !== null) ids.set(a.plugId, a.engine);
  }
  for (const dir of [...listEngines(root), ...listTestEngines(root)]) {
    const m = readJson(`${dir}/plug.json`) as { name?: string; memoryslot?: unknown; plug?: { id?: unknown } };
    const name = m.name ?? dir;
    if (Number.isInteger(m.memoryslot)) slots.set(m.memoryslot as number, name);
    if (Number.isInteger(m.plug?.id)) ids.set(m.plug!.id as number, name);
  }
  return { slots, ids };
}

/**
 * The next free slot of zoon's range in a class (top down), or null when the class is full. A slot a TE unreleased
 * engine shares is skipped when engine `name` would load before it.
 */
export function pickSlot(used: ReadonlyMap<number, string>, classKb: SlotClassKb, name?: string): number | null {
  return (
    ZOON_SLOTS[classKb].find(
      (s) => !used.has(s) && slotProblem(s) === null && (name === undefined || sharedSlotProblem(s, name) === null),
    ) ?? null
  );
}

/** Why `slot` can't go to new engine `name`, or null. */
export function slotRefusal(slot: number, used: ReadonlyMap<number, string>, name?: string): string | null {
  const p = slotProblem(slot) ?? (name === undefined ? null : sharedSlotProblem(slot, name));
  if (p) return p;
  const owner = used.get(slot);
  return owner ? `memory slot ${slot} is already taken by ${owner}` : null;
}

/** The first free plug id, from PLUG_IDS.next up, then from the start of the range; null when all are taken. */
export function pickPlugId(used: ReadonlyMap<number, string>): number | null {
  for (let id = PLUG_IDS.next; id <= PLUG_IDS.last; id++) if (!used.has(id)) return id;
  for (let id = PLUG_IDS.first; id < PLUG_IDS.next; id++) if (!used.has(id)) return id;
  return null;
}

export function plugIdRefusal(id: number, used: ReadonlyMap<number, string>): string | null {
  if (!Number.isInteger(id) || id < PLUG_IDS.first || id > PLUG_IDS.last) {
    return `plug id ${id} is outside zoon's range ${PLUG_IDS.first}–${PLUG_IDS.last}`;
  }
  const owner = used.get(id);
  return owner ? `plug id ${id} is already taken by ${owner}` : null;
}

/** Rewrite the table row of `engine` (plug id and status). Returns false when the engine has no row. */
export function updateAllocation(
  engine: string,
  patch: Partial<Pick<Allocation, "plugId" | "status">>,
  root?: string,
): boolean {
  const file = paths(root).slotsTable;
  const lines = readFileSync(file, "utf8").split("\n");
  const start = lines.findIndex((l) => l.startsWith(ALLOCATION_HEADER));
  if (start < 0) return false;
  const rows = readAllocations(root);
  const row =
    rows.find((r) => r.engine === engine && !r.status.startsWith("retired")) ?? rows.find((r) => r.engine === engine);
  if (!row) return false;
  for (let i = start + 2; i < lines.length && lines[i]!.startsWith("|"); i++) {
    const cells = lines[i]!.split("|").map((c) => c.trim());
    // cells[0] is the empty text before the first "|": slot, class, engine follow.
    if (Number.parseInt(cells[1] ?? "", 10) !== row.slot || (cells[3] ?? "").replace(/`/g, "") !== engine) continue;
    const next = { ...row, ...patch };
    lines[i] =
      `| ${next.slot} | ${slotClassOf(next.slot)} KB | \`${next.engine}\` | ${next.plugId ?? "—"} | ${next.kind} | ${next.status} |`;
    writeFileSync(file, lines.join("\n"));
    return true;
  }
  return false;
}
