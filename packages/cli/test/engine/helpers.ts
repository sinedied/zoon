/** Scratch folders for the engine tests, inside the repository (git-ignored), removed after each test file. */

import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALLOCATION_HEADER } from "../../src/engine/allocations.ts";
import { paths } from "../../src/engine/util.ts";

const SCRATCH = join(import.meta.dirname, ".scratch");

export function scratchDir(prefix: string): string {
  mkdirSync(SCRATCH, { recursive: true });
  return mkdtempSync(join(SCRATCH, `${prefix}-`));
}

/**
 * A fake repository root with the SDK templates and the slot table, and an empty engines/ folder. The table keeps its
 * rules but none of the repository's own allocations, so the tests don't depend on the engines zoon has.
 */
export function fakeRoot(prefix: string): string {
  const root = scratchDir(prefix);
  const p = paths();
  cpSync(p.templates, join(root, "dev/sdk/templates"), {
    recursive: true,
    filter: (src) => !/[/\\]build$/.test(src),
  });
  const lines = readFileSync(p.slotsTable, "utf8").split("\n");
  const header = lines.findIndex((l) => l.startsWith(ALLOCATION_HEADER));
  const rows = (l: string, i: number) => i <= header + 1 || !/^\|\s*\d/.test(l);
  writeFileSync(join(root, "dev/sdk/memory-slots.md"), lines.filter(rows).join("\n"));
  mkdirSync(join(root, "engines"));
  writeFileSync(
    join(root, "engines/README.md"),
    "# Engines\n\n## Status\n\n| Engine | Kind | Status | CPU |\n|---|---|---|---|\n\n## Folder layout\n",
  );
  return root;
}

/** A community clone in a fake root: its README's status table and its empty allocation table. */
export function fakeCommunity(root: string): void {
  mkdirSync(join(root, "community/engines"), { recursive: true });
  writeFileSync(
    join(root, "community/engines/README.md"),
    "# zoon-community\n\n## Engines\n\n| Engine | Kind | Status | CPU |\n|---|---|---|---|\n\n## Contributing\n",
  );
  writeFileSync(
    join(root, "community/memory-slots.md"),
    `# Memory slots\n\n## Allocations\n\n${ALLOCATION_HEADER}\n|---|---|---|---|---|---|\n`,
  );
}

export function removeScratch(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}
