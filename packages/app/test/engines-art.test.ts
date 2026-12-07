// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ART_FILES, artEngines, renderEnginesArt, type Theme } from "../scripts/make-engines-art.ts";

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
});
