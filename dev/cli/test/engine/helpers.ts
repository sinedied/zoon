/** Scratch folders for the engine tests, inside the repository (git-ignored), removed after each test file. */

import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { paths } from "../../src/engine/util.ts";

const SCRATCH = join(import.meta.dirname, ".scratch");

export function scratchDir(prefix: string): string {
  mkdirSync(SCRATCH, { recursive: true });
  return mkdtempSync(join(SCRATCH, `${prefix}-`));
}

/** A fake repository root with the SDK templates and the slot table, and an empty engines/ folder. */
export function fakeRoot(prefix: string): string {
  const root = scratchDir(prefix);
  const p = paths();
  cpSync(p.templates, join(root, "dev/sdk/templates"), {
    recursive: true,
    filter: (src) => !/[/\\]build$/.test(src),
  });
  cpSync(p.slotsTable, join(root, "dev/sdk/memory-slots.md"));
  mkdirSync(join(root, "engines"));
  return root;
}

export function removeScratch(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}
