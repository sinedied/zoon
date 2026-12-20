import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readAllocations, updateAllocation } from "../../src/engine/allocations.ts";
import { loadEngine } from "../../src/engine/engine-dir.ts";
import { readEngineStatus } from "../../src/engine/engine-status.ts";
import { move, planMove } from "../../src/engine/move.ts";
import { planScaffold, scaffold } from "../../src/engine/scaffold.ts";
import {
  CURRENT_SDK,
  forVerification,
  publicationProblem,
  sdkDigest,
  snapshot,
  workingSdk,
} from "../../src/engine/sdk.ts";
import { codeProblems, identityProblems, zoonStep } from "../../src/engine/verify.ts";
import { buildDistWasm, buildWasm } from "../../src/engine/wasm.ts";
import { fakeCommunity, fakeRoot, removeScratch } from "./helpers.ts";

const root = fakeRoot("community");
fakeCommunity(root);
afterAll(() => removeScratch(root));
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));

describe("opz community move", () => {
  it("makes an engine made among zoon's a community engine: folder, slot, plug id, rows, versions, link", () => {
    scaffold(planScaffold({ name: "stray", kind: "synth", range: "zoon" }, root), root);
    const plan = planMove({ dir: join(root, "engines/stray"), author: "maker" }, root);
    expect(plan).toMatchObject({
      action: "adopt",
      from: { slot: 87, plugId: 62900 },
      to: { slot: 63, plugId: 62500, classKb: 5, dir: join(root, "community/engines/stray") },
      versions: { engine: 2, plug: 2 },
    });
    move(plan, root);
    expect(readlinkSync(join(root, "engines/stray"))).toBe(join("..", "community", "engines", "stray"));
    const m = json(join(root, "community/engines/stray/plug.json"));
    expect(m).toMatchObject({ memoryslot: 63, engine_version: 2, plug: { id: 62500, version: 2 }, author: "maker" });
    expect(readAllocations(root)).toEqual([]);
    expect(readEngineStatus(root)).toEqual([]);
    expect(readAllocations(root, "community")).toEqual([
      { slot: 63, engine: "stray", plugId: 62500, kind: "synth", status: "scaffolded" },
    ]);
    expect(readEngineStatus(root, "community")).toEqual([
      { engine: "stray", kind: "synth", status: "in development", cpu: "" },
    ]);
  });

  it("moves a community engine to another of the community's slots, its plug id and released status kept", () => {
    updateAllocation("stray", { status: "released" }, root, "community");
    expect(() => planMove({ dir: join(root, "engines/stray"), slot: 87 }, root)).toThrow(/not one of the community's/);
    const plan = planMove({ dir: join(root, "engines/stray") }, root);
    expect(plan).toMatchObject({ action: "reslot", to: { slot: 64, plugId: 62500 }, versions: { engine: 3 } });
    move(plan, root);
    expect(json(join(root, "engines/stray/plug.json"))).toMatchObject({
      memoryslot: 64,
      plug: { id: 62500, version: 3 },
    });
    expect(readAllocations(root, "community")).toEqual([
      { slot: 64, engine: "stray", plugId: 62500, kind: "synth", status: "released" },
    ]);
  });

  it("refuses a released zoon engine and a private one", () => {
    scaffold(planScaffold({ name: "keeper", kind: "fx", range: "zoon" }, root), root);
    updateAllocation("keeper", { status: "released" }, root);
    expect(() => planMove({ dir: join(root, "engines/keeper") }, root)).toThrow(/released among zoon's/);
    mkdirSync(join(root, "internal/engines"), { recursive: true });
    scaffold(planScaffold({ name: "secret", kind: "fx", into: join(root, "internal/engines") }, root), root);
    expect(() => planMove({ dir: join(root, "internal/engines/secret") }, root)).toThrow(/private engine/);
  });
});

describe("release SDKs", () => {
  it("keeps every published snapshot intact and the latest one in sync with the development SDK", () => {
    for (let v = 1; v <= CURRENT_SDK; v++) expect(() => snapshot(v)).not.toThrow();
    expect(sdkDigest(snapshot(CURRENT_SDK))).toBe(sdkDigest(workingSdk));
  });

  it("requires a known pin on community releases, never picks one by guessing", () => {
    const local = fakeRoot("pins");
    try {
      fakeCommunity(local);
      const plan = planScaffold({ name: "unpin", kind: "fx", range: "community" }, local);
      scaffold(plan, local);
      const e = loadEngine(plan.dest);
      expect(() => forVerification(e, local)).toThrow(/missing sdk_version/);
      expect(publicationProblem(e, local)).toMatch(/sdk_version/);
      e.manifest.sdk_version = CURRENT_SDK + 1;
      expect(() => forVerification(e, local)).toThrow(/Unknown sdk_version/);
      e.manifest.sdk_version = 1;
      expect(forVerification(e, local).sdk).toEqual(snapshot(1));
      expect(publicationProblem(e, local)).toContain(`sdk_version to ${CURRENT_SDK}`);
      expect(buildDistWasm(e)).toMatchObject({ ok: false, log: expect.stringContaining("sdk_version") });
      expect(buildWasm(e, join(e.dir, "dist", `${e.name}.wasm`)).ok).toBe(false);
      expect(existsSync(join(e.dir, "dist"))).toBe(false);
    } finally {
      removeScratch(local);
    }
  });

  it("selects per engine without changing development builds or unpinned zoon engines", () => {
    const local = fakeRoot("mixed");
    try {
      const dirs = [1, CURRENT_SDK, undefined].map((sdk_version, i) => {
        const plan = planScaffold({ name: `voice${i}`, kind: "synth" }, local);
        scaffold(plan, local);
        const path = join(plan.dest, "plug.json");
        writeFileSync(path, JSON.stringify({ ...json(path), sdk_version }));
        return plan.dest;
      });
      const old = loadEngine(dirs[0], true);
      const latest = loadEngine(dirs[1], true);
      expect(old.sdk).toEqual(snapshot(1));
      expect(latest.sdk).toEqual(snapshot(CURRENT_SDK));
      expect(loadEngine(dirs[2], true).sdk).toEqual(workingSdk);
      expect(loadEngine(dirs[0]).sdk).toEqual(workingSdk);
      expect(old.build).not.toBe(loadEngine(dirs[0]).build);
      expect(publicationProblem(loadEngine(dirs[2]), local)).toBeUndefined();
      expect(publicationProblem(loadEngine(dirs[0]), local)).toMatch(/sdk_version/);
      const file = join(old.dir, "voice0.c");
      writeFileSync(file, `#if __has_include("opz_genome.h")\n#error not SDK 1\n#endif\n${readFileSync(file, "utf8")}`);
      expect(codeProblems(old)).toEqual([]);
      expect(codeProblems(loadEngine(old.dir)).join()).toMatch(/preprocessor failed/);
    } finally {
      removeScratch(local);
    }
  });
});

describe("opz community verify", () => {
  it("checks a community engine's identity against both ranges", () => {
    expect(identityProblems(loadEngine(join(root, "engines/stray")), root)).toEqual([]);
    expect(identityProblems(loadEngine(join(root, "engines/keeper")), root)[0]).toMatch(/not a community engine/);
    const plug = join(root, "community/engines/stray/plug.json");
    const text = readFileSync(plug, "utf8");
    writeFileSync(plug, text.replace('"memoryslot": 64', '"memoryslot": 87').replace('"id": 62500', '"id": 62901'));
    const problems = identityProblems(loadEngine(join(root, "engines/stray")), root).join("\n");
    expect(problems).toMatch(/memory slot 87 is zoon's/);
    expect(problems).toMatch(/plug id 62901 is not in the community's/);
    expect(problems).toMatch(/has it in slot 64, plug.json 87/);
    expect(problems).toMatch(/memory slot 87 is keeper's/);
    writeFileSync(plug, text);
  });

  it("allows the SDK's headers and the engine's own files only, and no asm the host would run", () => {
    const dir = join(root, "community/engines/stray");
    const e = loadEngine(dir);
    expect(codeProblems(e)).toEqual([]);
    const c = join(dir, "stray.c");
    const source = readFileSync(c, "utf8");
    writeFileSync(join(dir, "notes.txt"), "x");
    writeFileSync(c, `#include <stdio.h>\n#include "../other/x.h"\n${source}`);
    const problems = codeProblems(e).join("\n");
    expect(problems).toMatch(/notes\.txt: no file of that kind/);
    expect(problems).toMatch(/#include <stdio\.h>/);
    expect(problems).toMatch(/#include "\.\.\/other\/x\.h"/);
    rmSync(join(dir, "notes.txt"));
    const asm = (body: string) =>
      `${source}\n#if defined(__bfin__)\nvoid a(void) { __asm__("nop"); }\n#else\n${body}\n#endif\n`;
    writeFileSync(c, asm('void b(void) { __asm__ volatile("" ::: "memory"); }'));
    expect(codeProblems(e)).toEqual([]);
    writeFileSync(c, asm('void b(void) { __asm__("nop"); }'));
    expect(codeProblems(e).join("\n")).toMatch(/inline asm outside #if defined\(__bfin__\)/);
    writeFileSync(c, source);
    expect(existsSync(join(dir, "build/gen"))).toBe(true);
  });

  it("warns when zoon isn't the main CI verifies with: its CLI, SDK or simulator ahead, behind or edited", () => {
    const scratch = mkdtempSync(join(tmpdir(), "zoon-zoonstep-"));
    const [origin, zoon, other] = ["origin.git", "zoon", "other"].map((d) => join(scratch, d));
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { stdio: "pipe" });
    const commit = (cwd: string, file: string) => {
      mkdirSync(join(cwd, file, ".."), { recursive: true });
      writeFileSync(join(cwd, file), `${Math.random()}`);
      git(cwd, "add", "-A");
      git(cwd, "commit", "-qm", file);
    };
    try {
      execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
      execFileSync("git", ["clone", "-q", origin, zoon], { stdio: "pipe" });
      commit(zoon, "packages/cli/a.ts");
      git(zoon, "push", "-q", "origin", "main");
      const step = (fetch = false) => zoonStep(zoon, fetch).step;
      expect(step()).toMatchObject({ status: "ok" });
      commit(zoon, "docs/a.md");
      expect(step()).toMatchObject({ status: "ok" });
      commit(zoon, "dev/sim/a.c");
      expect(step()).toMatchObject({ status: "warn", detail: expect.stringMatching(/^1 commit\(s\) .* push zoon$/) });
      git(zoon, "push", "-q", "origin", "main");
      writeFileSync(join(zoon, "dev/sim/a.c"), "edited");
      expect(step().detail).toMatch(/1 uncommitted change/);
      git(zoon, "checkout", "-q", "--", ".");
      execFileSync("git", ["clone", "-q", origin, other], { stdio: "pipe" });
      commit(other, "dev/sdk/a.h");
      git(other, "push", "-q", "origin", "main");
      expect(step()).toMatchObject({ status: "ok" });
      expect(step(true)).toMatchObject({
        status: "warn",
        detail: expect.stringMatching(/behind origin\/main.*git pull/),
      });
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 30_000);
});
