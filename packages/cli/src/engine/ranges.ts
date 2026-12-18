/**
 * The two allocation ranges an engine belongs to (dev/sdk/memory-slots.md): zoon's (its private engines too) and the
 * community's (sinedied/zoon-community, linked by opz community). Each has its tables: the status table and the slot
 * allocations. An engine's range is where its folder really lives: community/engines/ (through its link) or not.
 */

import {
  COMMUNITY_PLUG_IDS,
  type EngineManifest,
  type EngineRange,
  isCommunityPlugId,
  PLUG_IDS,
  slotRange,
} from "@zoon/core";
import { engineSource } from "./sources.ts";
import { paths, ROOT } from "./util.ts";

export interface RangeTables {
  range: EngineRange;
  /** The status table (in development, experimental, released; CPU). */
  statusTable: string;
  /** The slot and plug id allocations. */
  slotsTable: string;
  /** Where `opz new` puts a new engine of the range. */
  engines: string;
  /** How messages name the tables' files. */
  statusName: string;
  slotsName: string;
}

export function rangeTables(range: EngineRange = "zoon", root = ROOT): RangeTables {
  const p = paths(root);
  return range === "community"
    ? {
        range,
        statusTable: p.communityStatusTable,
        slotsTable: p.communitySlotsTable,
        engines: p.communityEngines,
        statusName: "community/engines/README.md",
        slotsName: "community/memory-slots.md",
      }
    : {
        range,
        statusTable: p.statusTable,
        slotsTable: p.slotsTable,
        engines: p.engines,
        statusName: "engines/README.md",
        slotsName: "dev/sdk/memory-slots.md",
      };
}

/** The range of the engine folder `dir`: the community's when it lives in community/, else zoon's. */
export function engineRange(dir: string, root = ROOT): EngineRange {
  return engineSource(dir, root) === "community" ? "community" : "zoon";
}

/** The range a plug id belongs to, or null outside zoon's range. */
export function plugIdRange(id: number): EngineRange | null {
  if (!Number.isInteger(id) || id < PLUG_IDS.first || id > PLUG_IDS.last) return null;
  return isCommunityPlugId(id) ? "community" : "zoon";
}

const RANGE_NAMES: Record<EngineRange, string> = { zoon: "zoon's", community: "the community's" };

/** Why an engine's slot or plug id is outside its range (a community engine in zoon's, or the other way round). */
export function rangeProblems(m: Pick<EngineManifest, "memoryslot" | "plug">, range: EngineRange): string[] {
  const problems: string[] = [];
  const slot = slotRange(m.memoryslot);
  if (slot !== null && slot !== range) {
    problems.push(
      `memory slot ${m.memoryslot} is ${RANGE_NAMES[slot]}, not ${RANGE_NAMES[range]} (dev/sdk/memory-slots.md)`,
    );
  }
  const id = plugIdRange(m.plug?.id);
  if (id !== null && id !== range) {
    const where =
      range === "community"
        ? `the community's ${COMMUNITY_PLUG_IDS.first}–${COMMUNITY_PLUG_IDS.last}`
        : `zoon's (outside ${COMMUNITY_PLUG_IDS.first}–${COMMUNITY_PLUG_IDS.last})`;
    problems.push(`plug id ${m.plug.id} is not in ${where}`);
  }
  return problems;
}
