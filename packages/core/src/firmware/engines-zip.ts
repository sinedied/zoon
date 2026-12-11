/**
 * The engine check and the cleanup as .zip files, as the recovery page saves them. The check's: its reads (both
 * registries, the slot maps, every engine file), its report and the cleanup plan. The cleanup's: its copies of every
 * file it replaced or deleted, its report and log. One folder each, named like the zip.
 */

import { type Zippable, zipSync } from "fflate";
import type { EngineCheck } from "./check.ts";
import type { EngineClean } from "./clean.ts";
import { infoText } from "./dump-zip.ts";
import { storePlan } from "./engines.ts";
import { INFO } from "./protocol.ts";

const UTF8 = new TextEncoder();
const two = (n: number) => String(n).padStart(2, "0");

function stamp(date: Date): string {
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}`;
}

function zip(name: string, files: Record<string, Uint8Array | string>, date: Date): Uint8Array {
  const tree: Zippable = {};
  for (const [path, data] of Object.entries(files)) {
    tree[`${name}/${path}`] = [typeof data === "string" ? UTF8.encode(data) : data, { level: 0 }];
  }
  return zipSync(tree, { mtime: date });
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

export interface ZipMeta {
  createdAt: Date;
  tool: string;
  build?: string;
  browser?: string;
}

/** opz-engines-2026-12-11-1713: the check's reads, report.json, plan.json (when there is one), log and listing. */
export function engineCheckZip(c: EngineCheck, meta: ZipMeta): { name: string; zip: Uint8Array } {
  const name = `opz-engines-${stamp(meta.createdAt)}`;
  const r = c.report;
  const files: Record<string, Uint8Array | string> = {
    "report.json": json({
      tool: meta.tool,
      build: meta.build,
      browser: meta.browser,
      createdAt: meta.createdAt.toISOString(),
      serial: c.serial,
      os: c.os?.version ?? null,
      error: c.error,
      pageWrites: { before: c.pageWritesBefore, after: c.pageWritesAfter },
      systemClean: r?.systemClean ?? null,
      engines: r?.engines ?? [],
      refusals: r?.refusals ?? [],
      warnings: r?.warnings ?? [],
    }),
    "log.txt": `${c.log.join("\n")}\n`,
  };
  for (const i of INFO) {
    const data = c.info[i.name];
    if (data) files[`${i.name}.txt`] = infoText(data);
  }
  if (c.listingBytes) files["listing.txt"] = c.listingBytes;
  for (const [n, data] of c.files) files[`files/${n}`] = data;
  if (r && (r.plan.edits.length || r.plan.deletes.length)) {
    files["plan.json"] = json(storePlan(r.plan, { createdAt: meta.createdAt, serial: c.serial }));
  }
  return { name, zip: zip(name, files, meta.createdAt) };
}

/** opz-clean-2026-12-11-1740: backups/ (every file as it was before), clean.json and the log. */
export function engineCleanZip(c: EngineClean, meta: ZipMeta): { name: string; zip: Uint8Array } {
  const name = `opz-clean-${stamp(meta.createdAt)}`;
  const files: Record<string, Uint8Array | string> = {
    "clean.json": json({
      tool: meta.tool,
      build: meta.build,
      browser: meta.browser,
      createdAt: meta.createdAt.toISOString(),
      serial: c.serial,
      os: c.os?.version ?? null,
      done: c.done,
      problems: c.problems,
      error: c.error,
      pageWrites: { before: c.pageWritesBefore, after: c.pageWritesAfter },
    }),
    "log.txt": `${c.log.join("\n")}\n`,
  };
  for (const [n, data] of c.backups) files[`backups/${n}`] = data;
  return { name, zip: zip(name, files, meta.createdAt) };
}
