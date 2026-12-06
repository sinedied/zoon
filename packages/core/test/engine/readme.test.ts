import { describe, expect, it } from "vitest";
import { readmeDescription, readmeStatus, setReadmeStatus, statusBadge } from "../../src/engine/readme.ts";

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

describe("README status badge", () => {
  const md = "# fuzz\n\nA fuzz.\n";

  it("is shields.io's, its colour by status", () => {
    expect(statusBadge("in development")).toBe(
      "![status: in development](https://img.shields.io/badge/status-in%20development-lightgrey)",
    );
    expect(statusBadge("released")).toBe(
      "![status: released](https://img.shields.io/badge/status-released-brightgreen)",
    );
  });

  it("is added under the title, then replaced, never doubled", () => {
    const added = setReadmeStatus(md, "experimental");
    expect(added).toBe(`# fuzz\n\n${statusBadge("experimental")}\n\nA fuzz.\n`);
    expect(readmeDescription(added)).toBe("A fuzz.");
    const released = setReadmeStatus(added, "released");
    expect(released).toBe(`# fuzz\n\n${statusBadge("released")}\n\nA fuzz.\n`);
    expect(readmeStatus(released)).toBe("released");
  });

  it("reads none without a badge", () => {
    expect(readmeStatus(md)).toBeUndefined();
  });
});
