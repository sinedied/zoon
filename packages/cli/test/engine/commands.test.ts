import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import build from "../../src/commands/build.ts";
import catalog from "../../src/commands/catalog.ts";
import crashcheck from "../../src/commands/crashcheck.ts";
import cycles from "../../src/commands/cycles.ts";
import newCommand from "../../src/commands/new.ts";
import verify from "../../src/commands/verify.ts";
import wasm from "../../src/commands/wasm.ts";
import { loadEngine } from "../../src/engine/engine-dir.ts";
import { paths } from "../../src/engine/util.ts";
import { distWasmPath, playerLinks, wasmPath } from "../../src/engine/wasm.ts";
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

const missing = join(paths().root, "packages/cli/test/engine/.scratch/no-toolchain");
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
    const synth = join(paths().templates, "synth");
    expect(await crashcheck.run([synth, "--slot", "58", "--deep"])).toBe(2);
    expect(out.join("\n")).toMatch(/--seed, --jobs and --deep go with --soak/);
  });

  it("keeps an engine without its doc, icon and released status row out of the catalog", async () => {
    expect(await catalog.run([template, "--list", "--json"])).toBe(1);
    const [entry] = JSON.parse(out.join("\n")) as Array<{ ready: boolean; problems: string[] }>;
    const problems = entry!.problems.join("\n");
    expect(entry!.ready).toBe(false);
    expect(problems).toMatch(/doc: a released engine needs its doc block/);
    expect(problems).toMatch(/no icon\.svg/);
    expect(problems).toMatch(/no row for my_engine in the status table of engines\/README\.md/);
  });

  it("links only effects the OP-Z offers on FX1/FX2 into a WebAssembly build, named after them", async () => {
    const synth = join(paths().templates, "synth");
    const gater = join(paths().engines, "gater");
    const rebound = join(paths().engines, "rebound");
    expect(await wasm.run([synth, "--fx1", gater])).toBe(2);
    expect(out.join("\n")).toMatch(/gater is no effect for FX1 \(trackmask 0x100\)/);
    expect(await wasm.run([rebound, "--fx2", rebound])).toBe(2);
    expect(await wasm.run([synth, "--fx2", synth])).toBe(2);
    const s = loadEngine(synth);
    const p = loadEngine(rebound);
    expect(wasmPath(s, { fx1: p, fx2: p })).toBe(join(s.build, "wasm", `${s.name}+fx1-rebound+fx2-rebound.wasm`));
    expect(wasmPath(p, { source: s })).toBe(join(p.build, "wasm", `rebound+${s.name}.wasm`));
  });

  it("builds the app player's module into dist/, an effect with supasaw as its source, nothing else linked", async () => {
    const synth = loadEngine(join(paths().templates, "synth"));
    const space = loadEngine(join(paths().engines, "space"));
    expect(distWasmPath(space)).toBe(join(space.dir, "dist", "space.wasm"));
    expect(playerLinks(synth)).toEqual({});
    expect(playerLinks(space).source?.name).toBe("supasaw");
    for (const extra of [
      ["--source", synth.dir],
      ["--fx1", space.dir],
      ["-o", "x.wasm"],
    ]) {
      expect(await wasm.run([space.dir, "--dist", ...extra])).toBe(2);
    }
    expect(out.join("\n")).toMatch(/--dist links what the app's player needs/);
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
