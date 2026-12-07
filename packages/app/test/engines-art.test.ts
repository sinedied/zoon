// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ART_FILES,
  artEngines,
  README,
  renderEnginesArt,
  type Theme,
  withEngineCount,
} from "../scripts/make-engines-art.ts";

const ROOT = resolve(import.meta.dirname, "../../..");

describe("the README's engines art", () => {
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
