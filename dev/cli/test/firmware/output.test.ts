import { spawnSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { REPO_ROOT } from "../../src/firmware/context.ts";
import { FirmwareError } from "../../src/firmware/errors.ts";
import { checkOutputDir, resolveReal, safeJoin, utcStamp, writeInside } from "../../src/firmware/output.ts";
import { removeScratch, scratchDir } from "./helpers.ts";

const roots = { repoRoot: REPO_ROOT, dumpRoot: join(REPO_ROOT, "dev", "firmware-dump") };

describe("checkOutputDir", () => {
  const scratch = scratchDir("output");
  afterAll(() => removeScratch(scratch));

  it("accepts folders inside dev/firmware-dump/", () => {
    const out = join(roots.dumpRoot, "1.2.45", "zfw");
    expect(checkOutputDir(out, roots)).toBe(resolveReal(out));
    expect(checkOutputDir(join(roots.dumpRoot, "unknown", "device", "20261103T140000Z"), roots)).toContain("unknown");
  });

  it("refuses every folder git would track", () => {
    for (const out of [
      REPO_ROOT,
      roots.dumpRoot,
      join(REPO_ROOT, "dev"),
      join(REPO_ROOT, "dev", "cli", "src", "firmware-out"),
      join(REPO_ROOT, "dev", "cli", "test", "firmware"),
      join(REPO_ROOT, "packages"),
      join(REPO_ROOT, "dev", "firmware-dump", "..", "cli"),
    ]) {
      expect(() => checkOutputDir(out, roots), out).toThrow(FirmwareError);
    }
    expect(() => checkOutputDir(join(REPO_ROOT, "dev", "cli", "out"), roots)).toThrow(/would be tracked by git/);
  });

  it("accepts a git-ignored folder (this test's scratch folder) and a folder outside every checkout", () => {
    expect(checkOutputDir(join(scratch, "fw"), roots)).toBe(resolveReal(join(scratch, "fw")));
    const outside = "/op-zoo-nonexistent-test-root/fw";
    expect(checkOutputDir(outside, roots)).toBe(outside);
  });

  it("asks the innermost checkout: refused until its .gitignore ignores the folder", () => {
    const repo = join(scratch, "other-repo");
    mkdirSync(repo, { recursive: true });
    expect(spawnSync("git", ["init", "-q", repo]).status).toBe(0);
    const out = join(repo, "build", "firmware");
    expect(() => checkOutputDir(out, roots)).toThrow(/would be tracked by git/);
    writeFileSync(join(repo, ".gitignore"), "build/\n");
    expect(checkOutputDir(out, roots)).toBe(resolveReal(out));
    expect(() => checkOutputDir(join(repo, "src"), roots)).toThrow(FirmwareError);
  });

  it("refuses a folder with tracked files below it, even when ignored", () => {
    const repo = join(scratch, "tracked-repo");
    mkdirSync(join(repo, "build"), { recursive: true });
    spawnSync("git", ["init", "-q", repo]);
    writeFileSync(join(repo, "build", "keep.txt"), "x");
    spawnSync("git", ["-C", repo, "add", "build/keep.txt"]);
    writeFileSync(join(repo, ".gitignore"), "build/\n");
    expect(() => checkOutputDir(join(repo, "build"), roots)).toThrow(/would be tracked by git/);
  });

  it("refuses a checkout git cannot answer for", () => {
    const fake = join(scratch, "not-a-repo");
    mkdirSync(fake, { recursive: true });
    writeFileSync(join(fake, ".git"), "gitdir: /op-zoo-nonexistent-gitdir\n");
    expect(() => checkOutputDir(join(fake, "fw"), roots)).toThrow(/git cannot tell/);
  });
});

describe("writing", () => {
  const scratch = scratchDir("write");
  afterAll(() => removeScratch(scratch));

  it("keeps names inside their folder", () => {
    expect(safeJoin("/x/files", "a/b.txt")).toBe(join("/x/files", "a", "b.txt"));
    for (const bad of ["../a", "a/../../b", "/etc/passwd", ""]) expect(() => safeJoin("/x/files", bad)).toThrow();
  });

  it("never overwrites without force, and never follows a link out of the folder", async () => {
    const dir = join(scratch, "dump");
    mkdirSync(dir, { recursive: true });
    await writeInside(dir, join(dir, "a.bin"), "1", false);
    await expect(writeInside(dir, join(dir, "a.bin"), "2", false)).rejects.toThrow(/exists/);
    await writeInside(dir, join(dir, "a.bin"), "2", true);
    mkdirSync(join(scratch, "elsewhere"));
    symlinkSync(join(scratch, "elsewhere"), join(dir, "link"));
    await expect(writeInside(dir, join(dir, "link", "x.bin"), "3", false)).rejects.toThrow(/outside/);
  });

  it("names folders by UTC time", () => {
    expect(utcStamp(new Date("2026-11-02T09:05:07.123Z"))).toBe("20261102T090507Z");
  });
});
