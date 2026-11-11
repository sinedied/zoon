/**
 * The status table of engines/README.md (in development, experimental, released; CPU), through @op-zoo/core's
 * parser: `opz new` adds a row, `opz release` marks it released, `opz catalog` checks it.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { type EngineStatusRow, parseEngineStatus, setEngineStatus } from "@op-zoo/core";
import { exists, paths } from "./util.ts";

export function readEngineStatus(root?: string): EngineStatusRow[] {
  const file = paths(root).statusTable;
  return exists(file) ? parseEngineStatus(readFileSync(file, "utf8")) : [];
}

/** Sets (or adds) an engine's row. Returns false when engines/README.md has no status table. */
export function writeEngineStatus(
  update: Pick<EngineStatusRow, "engine"> & Partial<EngineStatusRow>,
  root?: string,
): boolean {
  const file = paths(root).statusTable;
  if (!exists(file)) return false;
  try {
    writeFileSync(file, setEngineStatus(readFileSync(file, "utf8"), update));
    return true;
  } catch {
    return false;
  }
}
