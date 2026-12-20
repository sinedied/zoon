import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import release from "../../src/commands/release.ts";
import { readAllocations, recordAllocation, updateAllocation } from "../../src/engine/allocations.ts";
import { loadEngine } from "../../src/engine/engine-dir.ts";
import {
  badgeMismatch,
  readEngineStatus,
  readReadmeStatus,
  writeEngineStatus,
  writeReadmeStatus,
} from "../../src/engine/engine-status.ts";
import { planScaffold, scaffold } from "../../src/engine/scaffold.ts";
import { CURRENT_SDK } from "../../src/engine/sdk.ts";
import { paths } from "../../src/engine/util.ts";
import { fakeCommunity, fakeRoot, removeScratch } from "./helpers.ts";

const root = fakeRoot("release");
afterAll(() => removeScratch(root));

describe("release", () => {
  it("previews and stamps the first community release only, leaving the device versions alone", async () => {
    const local = fakeRoot("release-pin");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      fakeCommunity(local);
      for (const range of ["community", "zoon"] as const) {
        const plan = planScaffold({ name: `pin_${range}`, kind: "synth", range }, local);
        scaffold(plan, local);
        const { dest } = plan;
        const file = join(dest, "plug.json");
        const before = readFileSync(file, "utf8");
        const args = [dest, "--json"];
        expect(await release.run([...args, "--dry-run"], local)).toBe(0);
        expect(JSON.parse(log.mock.calls.at(-1)![0]).sdk_version).toBe(range === "community" ? CURRENT_SDK : undefined);
        expect(readFileSync(file, "utf8")).toBe(before);
        expect(await release.run(args, local)).toBe(0);
        if (range === "zoon") {
          expect(readFileSync(file, "utf8")).toBe(before);
          continue;
        }
        expect(loadEngine(dest).manifest).toEqual({ ...JSON.parse(before), sdk_version: CURRENT_SDK });
        const old = JSON.stringify({ ...JSON.parse(before), sdk_version: 1 });
        writeFileSync(file, old);
        expect(await release.run(args, local)).toBe(0);
        expect(readFileSync(file, "utf8")).toBe(old);
      }
    } finally {
      log.mockRestore();
      removeScratch(local);
    }
  });

  it("marks an engine's row released and keeps its plug id", () => {
    recordAllocation({ slot: 58, engine: "fuzz", plugId: 62900, kind: "fx", status: "scaffolded" }, root);
    recordAllocation({ slot: 26, engine: "bass", plugId: 62901, kind: "synth", status: "scaffolded" }, root);
    expect(updateAllocation("fuzz", { status: "released" }, root)).toBe(true);
    expect(readAllocations(root)).toEqual([
      { slot: 58, engine: "fuzz", plugId: 62900, kind: "fx", status: "released" },
      { slot: 26, engine: "bass", plugId: 62901, kind: "synth", status: "scaffolded" },
    ]);
    expect(readFileSync(paths(root).slotsTable, "utf8")).toContain("| 58 | 5 KB | `fuzz` | 62900 | fx | released |");
    expect(updateAllocation("nobody", { status: "released" }, root)).toBe(false);
  });

  it("rewrites the engine's own row, never an earlier one whose note names it", () => {
    recordAllocation({ slot: 24, engine: "old", plugId: 62902, kind: "fx", status: "retired: renamed `pad`" }, root);
    recordAllocation({ slot: 23, engine: "pad", plugId: 62903, kind: "synth", status: "scaffolded" }, root);
    expect(updateAllocation("pad", { status: "released" }, root)).toBe(true);
    const table = readFileSync(paths(root).slotsTable, "utf8");
    expect(table).toContain("| 24 | 10 KB | `old` | 62902 | fx | retired: renamed `pad` |");
    expect(table).toContain("| 23 | 10 KB | `pad` | 62903 | synth | released |");
  });

  it("marks the status table row released and keeps its CPU", () => {
    expect(writeEngineStatus({ engine: "fuzz", kind: "fx" }, root)).toBe(true);
    expect(writeEngineStatus({ engine: "fuzz", cpu: "180" }, root)).toBe(true);
    expect(writeEngineStatus({ engine: "fuzz", status: "released" }, root)).toBe(true);
    expect(readEngineStatus(root)).toEqual([{ engine: "fuzz", kind: "fx", status: "released", cpu: "180" }]);
    expect(writeEngineStatus({ engine: "fuzz" }, `${root}/nowhere`)).toBe(false);
  });

  it("sets the README's status badge and tells when it and the status row disagree", () => {
    const dir = join(root, "engines/fuzz");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "README.md"), "# fuzz\n\nA fuzz.\n");
    expect(writeEngineStatus({ engine: "fuzz", kind: "fx", status: "experimental" }, root)).toBe(true);
    expect(badgeMismatch(dir, "fuzz", root)).toBeUndefined(); // no badge yet
    expect(writeReadmeStatus(dir, "released")).toBe(true);
    expect(readReadmeStatus(dir)).toBe("released");
    expect(badgeMismatch(dir, "fuzz", root)).toMatch(/badge says "released", .* "experimental"/);
    expect(writeEngineStatus({ engine: "fuzz", status: "released" }, root)).toBe(true);
    expect(badgeMismatch(dir, "fuzz", root)).toBeUndefined();
    expect(writeReadmeStatus(join(root, "engines/none"), "released")).toBe(false);
  });
});
