import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import build from "../../src/commands/build.ts";
import crashcheck from "../../src/commands/crashcheck.ts";
import cycles from "../../src/commands/cycles.ts";
import newCommand from "../../src/commands/new.ts";
import verify from "../../src/commands/verify.ts";
import { paths } from "../../src/engine/util.ts";
import { removeScratch, scratchDir } from "./helpers.ts";

let out: string[] = [];
const saved = { log: console.log, error: console.error };
beforeEach(() => {
  out = [];
  console.log = (...a: unknown[]) => out.push(a.join(" "));
  console.error = (...a: unknown[]) => out.push(a.join(" "));
});
afterEach(() => {
  console.log = saved.log;
  console.error = saved.error;
});

const missing = join(paths().root, "dev/cli/test/engine/.scratch/no-toolchain");
const template = join(paths().templates, "fx");

describe("exit codes", () => {
  it("exits 3 with the setup hint when the Blackfin toolchain is missing", async () => {
    for (const cmd of [build, crashcheck, cycles]) {
      const engine = cmd === build ? template : join(paths().templates, "synth");
      const args = cmd === build ? [engine, "--slot", "58", "--toolchain", missing] : [engine, "--toolchain", missing];
      const code = await cmd.run(args);
      if (cmd === build) {
        expect(code).toBe(3);
        expect(out.join("\n")).toMatch(/no Blackfin toolchain .*dev\/toolchain\/setup\.sh/);
      } else {
        expect(code).toBe(2); // templates have no slot: refused before the toolchain is looked for
      }
    }
  });

  it("exits 2 on usage errors", async () => {
    expect(await build.run([])).toBe(2);
    expect(await newCommand.run(["fuzz"])).toBe(2);
    expect(await newCommand.run(["fuzz", "--kind", "fx", "--bogus"])).toBe(2);
    expect(await verify.run(["/nonexistent.engine"])).toBe(2);
  });

  it("exits 1 when new refuses a name, and dry runs write nothing", async () => {
    expect(await newCommand.run(["delay", "--kind", "fx", "--dry-run"])).toBe(1);
    expect(out.join("\n")).toMatch(/teenage engineering/);
    const dir = scratchDir("dry");
    try {
      expect(await newCommand.run(["fuzzy", "--kind", "fx", "--dir", dir, "--dry-run", "--json"])).toBe(0);
      const plan = JSON.parse(out.at(-1)!);
      expect(plan).toMatchObject({ name: "fuzzy", kind: "fx", dryRun: true, files: [] });
    } finally {
      removeScratch(dir);
    }
  });
});
