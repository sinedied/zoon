import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readCatalog } from "../scripts/catalog-plugin.ts";

const FIXTURE = join(import.meta.dirname, "fixtures/fx_fixture");
let root = "";

/** The fixture engine in `parent/folder`: its plug id, where its binary sits (dist/ or build/), the binary's mtime. */
function engine(parent: string, folder: string, plugId: number, where: "dist" | "build", corrupt = false, mtime = 0) {
  const dir = join(parent, folder);
  mkdirSync(join(dir, where), { recursive: true });
  const manifest = JSON.parse(readFileSync(join(FIXTURE, "plug.json"), "utf8"));
  manifest.plug.id = plugId;
  writeFileSync(join(dir, "plug.json"), JSON.stringify(manifest));
  cpSync(join(FIXTURE, "presets.json"), join(dir, "presets.json"));
  const bytes = readFileSync(join(FIXTURE, "fx_fixture.engine"));
  if (corrupt) bytes[20] ^= 0xff;
  const file = join(dir, where, "fx_fixture.engine");
  writeFileSync(file, bytes);
  if (mtime) utimesSync(file, mtime, mtime);
}

/** An engines/ folder with one engine: its plug id, and where its binary sits (dist/ or build/). */
function engines(plugId: number, where: "dist" | "build", corrupt = false): string {
  root = mkdtempSync(join(tmpdir(), "oz-catalog-"));
  engine(root, "fx_fixture", plugId, where, corrupt);
  return root;
}

/** engines/ (one dev build with `engineId`, or none) and test-engines/ with two builds sharing the probe id 62901. */
function withTestEngines(engineId = 0): { enginesDir: string; testEnginesDir: string } {
  root = mkdtempSync(join(tmpdir(), "oz-catalog-"));
  const enginesDir = join(root, "engines");
  const testEnginesDir = join(root, "test-engines");
  mkdirSync(enginesDir);
  if (engineId) engine(enginesDir, "fx_fixture", engineId, "build");
  engine(testEnginesDir, "older_probe", 62901, "build", false, 1_000_000);
  engine(testEnginesDir, "newer_probe", 62901, "build", false, 2_000_000);
  return { enginesDir, testEnginesDir };
}

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("engine catalog", () => {
  it("embeds released engines from dist/", () => {
    const [entry] = readCatalog(engines(62000, "dist"));
    expect(entry.manifest.name).toBe("fx_fixture");
    expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("never embeds test ids in a production build", () => {
    expect(readCatalog(engines(62900, "dist"))).toEqual([]);
  });

  it("embeds work in progress from build/ on the dev server only", () => {
    const dir = engines(62900, "build");
    expect(readCatalog(dir)).toEqual([]);
    expect(readCatalog(dir, { includeBuilds: true })[0].manifest.summary).toMatch(/dev build/);
  });

  it("embeds the newest test-engine build per plug id on the dev server only", () => {
    const { enginesDir, testEnginesDir } = withTestEngines();
    expect(readCatalog(enginesDir, { testEnginesDir })).toEqual([]);
    const entries = readCatalog(enginesDir, { includeBuilds: true, testEnginesDir });
    expect(entries).toHaveLength(1);
    expect(entries[0].manifest.plug.id).toBe(62901);
    expect(entries[0].manifest.summary).toMatch(/test engine newer_probe$/);
  });

  it("never lets a test engine shadow an engine with the same plug id", () => {
    const { enginesDir, testEnginesDir } = withTestEngines(62901);
    const entries = readCatalog(enginesDir, { includeBuilds: true, testEnginesDir });
    expect(entries).toHaveLength(1);
    expect(entries[0].manifest.summary).toMatch(/dev build$/);
  });

  it("fails the build on a binary the OP-Z loader would refuse", () => {
    expect(() => readCatalog(engines(62000, "dist", true))).toThrow(/loader checks/);
  });
});
