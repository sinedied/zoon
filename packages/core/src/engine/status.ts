/**
 * The status table of engines/README.md: one row per op-zoo engine, its state and CPU cost. Pure text in, text out:
 * the dev CLI updates it (`opz new`, `opz release`) and checks it (`opz catalog`), the app's catalog build reads it.
 *
 * | Engine | Kind | Status | CPU |
 * |---|---|---|---|
 * | `supasaw` | synth | experimental | 121 per voice |
 */

import { ENGINE_STATUSES, type EngineStatus } from "./manifest.ts";

export interface EngineStatusRow {
  engine: string;
  /** synth, drum, fx or tape fx (EngineGroup). */
  kind: string;
  /** Kept as written; `isEngineStatus` tells a known one. */
  status: string;
  /** `opz cycles`: cycles per sample (per voice for synths and drums); empty until measured. */
  cpu: string;
}

const HEADER_RE = /^\|\s*Engine\s*\|\s*Kind\s*\|\s*Status\s*\|\s*CPU\s*\|\s*$/;

export function isEngineStatus(s: string): s is EngineStatus {
  return (ENGINE_STATUSES as readonly string[]).includes(s);
}

function cells(line: string): string[] {
  return line
    .trim()
    .slice(1, line.trim().endsWith("|") ? -1 : undefined)
    .split("|")
    .map((c) => c.trim());
}

/** The table's rows and where they sit (`end` = the line after the last row); null when there is no table. */
function locate(lines: string[]): { header: number; end: number } | null {
  const header = lines.findIndex((l) => HEADER_RE.test(l));
  if (header < 0) return null;
  let end = header + 2;
  while (end < lines.length && lines[end]!.trim().startsWith("|")) end++;
  return { header, end };
}

export function parseEngineStatus(markdown: string): EngineStatusRow[] {
  const lines = markdown.split("\n");
  const at = locate(lines);
  if (!at) return [];
  return lines.slice(at.header + 2, at.end).flatMap((line) => {
    const [engine = "", kind = "", status = "", cpu = ""] = cells(line);
    const name = engine.replace(/`/g, "");
    return name ? [{ engine: name, kind, status, cpu }] : [];
  });
}

const row = (r: EngineStatusRow) =>
  `|${[`\`${r.engine}\``, r.kind, r.status, r.cpu].map((c) => (c ? ` ${c} ` : " ")).join("|")}|`;

/**
 * Sets an engine's row: the fields given replace its own; an engine without a row gets one at the end (status "in
 * development" by default). Throws when the markdown has no status table.
 */
export function setEngineStatus(
  markdown: string,
  update: Pick<EngineStatusRow, "engine"> & Partial<EngineStatusRow>,
): string {
  const lines = markdown.split("\n");
  const at = locate(lines);
  if (!at) throw new Error("no status table (| Engine | Kind | Status | CPU |)");
  for (let i = at.header + 2; i < at.end; i++) {
    const [first = ""] = cells(lines[i]!);
    if (first.replace(/`/g, "") !== update.engine) continue;
    const [, kind = "", status = "", cpu = ""] = cells(lines[i]!);
    lines[i] = row({ kind, status, cpu, ...update });
    return lines.join("\n");
  }
  lines.splice(at.end, 0, row({ kind: "", status: "in development", cpu: "", ...update }));
  return lines.join("\n");
}
