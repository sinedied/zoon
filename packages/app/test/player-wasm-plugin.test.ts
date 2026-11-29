import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type PlayerWasmOptions, playerWasm } from "../scripts/player-wasm-plugin.ts";

let root = "";
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** engines/ with a synth (supasaw, the effects' source) and an effect in folder rebound named pingpong. */
function setup() {
  root = mkdtempSync(join(tmpdir(), "oz-player-wasm-"));
  const engines = join(root, "engines");
  const shared = join(root, "dev", "sim", "src");
  mkdirSync(shared, { recursive: true });
  writeFileSync(join(shared, "host.c"), "");
  for (const [folder, name, kind] of [
    ["supasaw", "supasaw", "synth"],
    ["rebound", "pingpong", "fx"],
  ] as const) {
    mkdirSync(join(engines, folder, "build", "wasm"), { recursive: true });
    writeFileSync(join(engines, folder, "plug.json"), JSON.stringify({ name, kind }));
    writeFileSync(join(engines, folder, `${name}.c`), "");
  }
  const builds: Array<[string, string | null]> = [];
  let result: Awaited<ReturnType<PlayerWasmOptions["build"]>> = { ok: true, log: "" };
  const options: PlayerWasmOptions = {
    enginesDir: engines,
    shared: [shared],
    build: async (dir, source) => {
      builds.push([dir, source]);
      return result;
    },
  };
  const at = (file: string, s: number) => utimesSync(file, s, s);
  return { engines, shared, builds, options, at, fail: (r: typeof result) => (result = r) };
}

describe("the dev server's player builds", () => {
  it("builds an engine missing its module, an effect with supasaw, then serves it until a source changes", async () => {
    const { engines, shared, builds, options, at } = setup();
    const file = join(engines, "rebound", "build", "wasm", "pingpong+supasaw.wasm");
    expect(await playerWasm("pingpong", options)).toEqual({ file });
    expect(builds).toEqual([[join(engines, "rebound"), join(engines, "supasaw")]]);
    writeFileSync(file, "");
    for (const f of [
      join(engines, "rebound", "pingpong.c"),
      join(engines, "supasaw", "supasaw.c"),
      join(shared, "host.c"),
    ]) {
      at(f, 1_000);
    }
    at(join(engines, "rebound", "plug.json"), 1_000);
    at(join(engines, "supasaw", "plug.json"), 1_000);
    at(file, 2_000);
    expect(await playerWasm("pingpong", options)).toEqual({ file });
    expect(builds).toHaveLength(1);
    // the source synth's code changed: built again
    at(join(engines, "supasaw", "supasaw.c"), 3_000);
    await playerWasm("pingpong", options);
    expect(builds).toHaveLength(2);
    // the host model changed
    at(file, 4_000);
    at(join(shared, "host.c"), 5_000);
    await playerWasm("pingpong", options);
    expect(builds).toHaveLength(3);
  });

  it("builds a synth alone, answers a build's first error, and nothing for an unknown engine", async () => {
    const { engines, builds, options, fail } = setup();
    fail({ ok: false, log: "make: entering\nsupasaw.c:3:1: error: unknown type name 'x'\n1 error generated." });
    expect(await playerWasm("supasaw", options)).toEqual({ error: "supasaw.c:3:1: error: unknown type name 'x'" });
    expect(builds).toEqual([[join(engines, "supasaw"), null]]);
    expect(await playerWasm("nope", options)).toBeNull();
  });

  it("plays the released module without the WebAssembly toolchain", async () => {
    const { engines, options, fail } = setup();
    fail({ ok: false, missing: true, log: "no WebAssembly toolchain: wasm-ld not found (dev/sim/README.md)" });
    expect(await playerWasm("supasaw", options)).toEqual({ error: expect.stringMatching(/no WebAssembly toolchain/) });
    mkdirSync(join(engines, "supasaw", "dist"));
    writeFileSync(join(engines, "supasaw", "dist", "supasaw.wasm"), "");
    expect(await playerWasm("supasaw", options)).toEqual({ file: join(engines, "supasaw", "dist", "supasaw.wasm") });
  });
});
