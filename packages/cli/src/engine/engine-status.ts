/**
 * The status table of engines/README.md (in development, experimental, released; CPU), through @zoon/core's
 * parser: `opz new` adds a row, `opz release` marks it released, `opz catalog` checks it. Each engine's README
 * mirrors its row in a status badge: `opz release` sets it, `opz catalog` and `opz check` compare them.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type EngineStatus,
  type EngineStatusRow,
  parseEngineStatus,
  readmeStatus,
  setEngineStatus,
  setReadmeStatus,
} from "@zoon/core";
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

/** Sets the status badge of the engine's README (adds it under the title). False without a README. */
export function writeReadmeStatus(dir: string, status: EngineStatus): boolean {
  const file = join(dir, "README.md");
  if (!exists(file)) return false;
  writeFileSync(file, setReadmeStatus(readFileSync(file, "utf8"), status));
  return true;
}

/** The status the engine's README badge shows; undefined without a README or a badge. */
export function readReadmeStatus(dir: string): string | undefined {
  const file = join(dir, "README.md");
  return exists(file) ? readmeStatus(readFileSync(file, "utf8")) : undefined;
}

/** A message when the README badge and the engine's status row both exist and disagree. */
export function badgeMismatch(dir: string, engine: string, root?: string): string | undefined {
  const badge = readReadmeStatus(dir);
  const row = readEngineStatus(root).find((r) => r.engine === engine)?.status;
  if (badge === undefined || row === undefined || badge === row) return undefined;
  return `README.md's status badge says "${badge}", engines/README.md's status table "${row}"`;
}
