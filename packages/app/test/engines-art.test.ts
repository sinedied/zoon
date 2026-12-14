// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ART_FILES,
  artEngines,
  missingReleased,
  README,
  renderEnginesArt,
  type Theme,
  withEngineCount,
} from "../scripts/make-engines-art.ts";

const ROOT = resolve(import.meta.dirname, "../../..");

// without internal/ (a fork), the private released engines are missing: the committed art can't be drawn again
describe.skipIf(missingReleased().length > 0)("the README's engines art", () => {
  const engines = artEngines();

  it.each(Object.keys(ART_FILES) as Theme[])("%s is drawn from the released engines", (theme) => {
    const committed = readFileSync(resolve(ROOT, ART_FILES[theme]), "utf8");
    expect(
      committed === renderEnginesArt(theme, engines),
      `${ART_FILES[theme]} is stale: run node packages/app/scripts/make-engines-art.ts`,
    ).toBe(true);
  });

  it("counts them in the README's engines badge", () => {
    const readme = readFileSync(resolve(ROOT, README), "utf8");
    expect(readme).toMatch(/img\.shields\.io\/badge\/engines-\d+-/);
    expect(
      withEngineCount(readme, engines.length) === readme,
      `${README}'s engines badge is stale: run node packages/app/scripts/make-engines-art.ts`,
    ).toBe(true);
  });
});

describe("the released engines missing from engines/", () => {
  it("are the status table's released rows with no folder, matched by folder or plug name", () => {
    const dir = mkdtempSync(join(tmpdir(), "zoon-art-"));
    try {
      const engine = (folder: string, name: string) => {
        mkdirSync(join(dir, folder));
        writeFileSync(join(dir, folder, "plug.json"), JSON.stringify({ name }));
      };
      engine("saw", "saw");
      engine("rebound", "pingpong");
      const rows = ["saw", "pingpong", "secret"].map((e) => `| \`${e}\` | synth | released | 100 |`);
      const table = [
        "| Engine | Kind | Status | CPU |",
        "|---|---|---|---|",
        ...rows,
        "| `wip` | synth | in development | |",
      ];
      writeFileSync(join(dir, "README.md"), ["# Engines", "", ...table, ""].join("\n"));
      expect(missingReleased(dir)).toEqual(["secret"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
