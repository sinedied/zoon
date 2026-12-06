import { describe, expect, it } from "vitest";
import { readmeDescription } from "../../src/engine/readme.ts";

describe("readmeDescription", () => {
  it("skips the icon, title and status badge above the description", () => {
    const md = [
      '<img src="icon.svg" width="80" align="right" alt="">',
      "# bonze",
      "![status: experimental](https://img.shields.io/badge/status-experimental-orange)",
      "A singing monk\nfor the synth tracks.",
      "Inspired by a favourite synth.",
    ].join("\n\n");
    expect(readmeDescription(md)).toBe("A singing monk for the synth tracks.");
  });

  it("skips HTML comments, even across blank lines, and linked badges", () => {
    const md = "# x\n\n<!-- a note\n\nstill the note -->\n\n[![b](b.svg)](https://b)\n\nThe text.";
    expect(readmeDescription(md)).toBe("The text.");
  });

  it("is undefined without a paragraph of text", () => {
    expect(readmeDescription("# x\n\n| a | b |\n|---|---|\n\n![b](b.svg)")).toBeUndefined();
  });
});
