/**
 * The status tables (in development, experimental, released; CPU), through @zoon/core's parser: zoon's in
 * engines/README.md, the community's in community/engines/README.md. `opz new` adds a row, `opz release` marks it released,
 * `opz catalog` checks it. Each engine's README mirrors its row in a status badge: `opz release` sets it, `opz
 * catalog` and `opz check` compare them.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type EngineRange,
  type EngineStatus,
  type EngineStatusRow,
  parseEngineStatus,
  readmeStatus,
  setEngineStatus,
  setReadmeStatus,
} from "@zoon/core";
import { engineRange, rangeTables } from "./ranges.ts";
import { exists, ROOT } from "./util.ts";

export function readEngineStatus(root?: string, range: EngineRange = "zoon"): EngineStatusRow[] {
  const file = rangeTables(range, root).statusTable;
  return exists(file) ? parseEngineStatus(readFileSync(file, "utf8")) : [];
}

/** Sets (or adds) an engine's row. Returns false when the range's README has no status table. */
export function writeEngineStatus(
  update: Pick<EngineStatusRow, "engine"> & Partial<EngineStatusRow>,
  root?: string,
  range: EngineRange = "zoon",
): boolean {
  const file = rangeTables(range, root).statusTable;
  if (!exists(file)) return false;
  try {
    writeFileSync(file, setEngineStatus(readFileSync(file, "utf8"), update));
    return true;
  } catch {
    return false;
  }
}

/** Removes an engine's row from a range's status table. Returns false when it has none. */
export function removeEngineStatus(engine: string, root?: string, range: EngineRange = "zoon"): boolean {
  const file = rangeTables(range, root).statusTable;
  if (!exists(file)) return false;
  const lines = readFileSync(file, "utf8").split("\n");
  const i = lines.findIndex((l) => l.startsWith("|") && l.split("|")[1]?.trim().replace(/`/g, "") === engine);
  if (i < 0 || !readEngineStatus(root, range).some((r) => r.engine === engine)) return false;
  lines.splice(i, 1);
  writeFileSync(file, lines.join("\n"));
  return true;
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

/** A message when the README badge and the engine's status row (in its range's table) both exist and disagree. */
export function badgeMismatch(dir: string, engine: string, root = ROOT): string | undefined {
  const badge = readReadmeStatus(dir);
  const range = engineRange(dir, root);
  const row = readEngineStatus(root, range).find((r) => r.engine === engine)?.status;
  if (badge === undefined || row === undefined || badge === row) return undefined;
  return `README.md's status badge says "${badge}", ${rangeTables(range, root).statusName}'s status table "${row}"`;
}
