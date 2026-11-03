import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import check from "../../src/commands/check.ts";
import { loadEngine } from "../../src/engine/engine-dir.ts";
import { planScaffold, scaffold } from "../../src/engine/scaffold.ts";
import { buildEngineForSim, readGolden, runScenario } from "../../src/engine/sim.ts";
import { fakeRoot, removeScratch } from "./helpers.ts";

const hasClang = spawnSync("clang", ["--version"]).status === 0 && spawnSync("make", ["--version"]).status === 0;
const root = fakeRoot("sim");
afterAll(() => removeScratch(root));

describe.skipIf(!hasClang)("the native simulator on scaffolded templates", () => {
  for (const kind of ["synth", "drum", "fx"] as const) {
    it(`renders every ${kind} template scenario to its golden hash`, () => {
      const plan = planScaffold({ name: `t_${kind}`, kind }, root);
      scaffold(plan, root);
      const e = loadEngine(plan.dest);
      expect(e.scenarios.length).toBeGreaterThan(1);
      const dylib = buildEngineForSim(e);
      for (const s of e.scenarios) {
        const r = runScenario(e, dylib, s);
        expect(r.exit, r.log).toBe(0);
        expect(r.report?.errors).toEqual([]);
        expect(r.report?.expectations.every((x) => x.ok)).toBe(true);
        expect(r.sha256).toBe(readGolden(e, r.name));
      }
    }, 120_000);
  }

  it("opz check passes a scaffolded engine without the device build", async () => {
    const log = console.log;
    const lines: string[] = [];
    console.log = (...a: unknown[]) => lines.push(a.join(" "));
    try {
      const code = await check.run([join(root, "engines", "t_fx"), "--no-device"]);
      expect(code, lines.join("\n")).toBe(0);
    } finally {
      console.log = log;
    }
    expect(lines.join("\n")).toMatch(/ok\s+golden\s+2 match/);
  }, 120_000);
});
