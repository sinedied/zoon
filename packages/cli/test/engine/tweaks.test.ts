import { spawnSync } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadEngine } from "../../src/engine/engine-dir.ts";
import { planScaffold, scaffold } from "../../src/engine/scaffold.ts";
import { buildEngineForSim, readGolden, runScenario } from "../../src/engine/sim.ts";
import {
  columnMacro,
  TWEAK_HEADER,
  tableMacro,
  tableType,
  tweakHeader,
  tweakMacro,
  writeTweakHeader,
} from "../../src/engine/tweaks.ts";
import { fakeRoot, removeScratch, scratchDir } from "./helpers.ts";

const hasClang = spawnSync("clang", ["--version"]).status === 0 && spawnSync("make", ["--version"]).status === 0;
const root = fakeRoot("tweaks");
afterAll(() => removeScratch(root));

describe("tweak headers", () => {
  it("names each tweak's index and lists the defaults", () => {
    const h = tweakHeader([
      { name: "voices", default: 7, min: 1, max: 9, unit: "saws" },
      { name: "detune_curve", default: -3, min: -10, max: 10 },
    ]);
    expect(tweakMacro("detune_curve")).toBe("OPZ_TWEAK_DETUNE_CURVE");
    expect(h).toMatch(/#define OPZ_TWEAK_COUNT 2\n/);
    expect(h).toMatch(/#define OPZ_TWEAK_VOICES 0 \/\* default 7, 1\.\.9 saws \*\//);
    expect(h).toMatch(/#define OPZ_TWEAK_DETUNE_CURVE 1 /);
    expect(h).toMatch(/#define OPZ_TWEAK_DEFAULTS \{ 7, -3 \}/);
  });

  it("has an empty table without tweaks, and refuses a bad list", () => {
    expect(tweakHeader()).toMatch(/OPZ_TWEAK_COUNT 0\n[\s\S]*OPZ_TWEAK_DEFAULTS \{ 0 \}/);
    expect(tweakHeader()).toMatch(/OPZ_TABLE_COUNT 0\n[\s\S]*OPZ_TABLE_CELLS 0\n#define OPZ_TABLE_DEFAULTS \{ 0 \}/);
    expect(() => tweakHeader([{ name: "Bad", default: 0, min: 0, max: 1 }])).toThrow(/name/);
    expect(() => tweakHeader([], [{ name: "kit", rows: ["a"], columns: [], values: [] }])).toThrow(/columns/);
  });
});

const KIT = {
  name: "kit",
  description: "one sound per key",
  rows: ["deep", "tight"],
  columns: [
    { name: "model", min: 0, max: 5 },
    { name: "hz", min: 20, max: 5000, unit: "Hz" },
  ],
  values: [
    [0, 45],
    [3, 180],
  ],
};
const TINY = { name: "tiny", rows: ["only"], columns: [{ name: "db", min: -12, max: 12 }], values: [[-3]] };
const BIG = { name: "big", rows: ["only"], columns: [{ name: "x", min: 0, max: 100000 }], values: [[70000]] };

describe("table headers", () => {
  it("names each table, its sizes, offset and columns, and lists the values", () => {
    const h = tweakHeader([], [KIT, BIG]);
    expect(tableMacro("kit")).toBe("OPZ_TABLE_KIT");
    expect(columnMacro("kit", "hz")).toBe("OPZ_COL_KIT_HZ");
    expect(h).toMatch(/#define OPZ_TABLE_COUNT 2\n/);
    expect(h).toMatch(
      /#define OPZ_TABLE_KIT 0\n#define OPZ_TABLE_KIT_ROWS 2\n#define OPZ_TABLE_KIT_COLS 2\n#define OPZ_TABLE_KIT_OFFSET 0\n/,
    );
    expect(h).toMatch(/#define OPZ_COL_KIT_HZ 1 \/\* 20\.\.5000 Hz \*\//);
    expect(h).toMatch(
      /static const int16_t opz_table_KIT_\[2 \* 2\] = \{\n {4}0, 45, \/\* deep \*\/\n {4}3, 180, \/\* tight \*\/\n\};/,
    );
    expect(h).toMatch(/#define OPZ_TABLE_BIG_OFFSET 4\n/);
    expect(h).toMatch(/static const int32_t opz_table_BIG_\[1 \* 1\]/);
    expect(h).toMatch(/#define OPZ_TABLE_CELLS 5\n#define OPZ_TABLE_DEFAULTS \{ 0, 45, 3, 180, 70000 \}/);
    expect(tableType(TINY)).toBe("int8_t");
    expect(tableType(KIT)).toBe("int16_t");
    expect(tableType(BIG)).toBe("int32_t");
  });

  const hasCc = spawnSync("cc", ["--version"]).status === 0;
  it.skipIf(!hasCc)("compiles opz_table() to the constants, and to the live table in the workbench build", () => {
    const dir = scratchDir("tables");
    writeFileSync(join(dir, TWEAK_HEADER), tweakHeader([{ name: "gain", default: 3, min: 0, max: 9 }], [KIT, BIG]));
    const sdk = join(import.meta.dirname, "../../../../dev/sdk/include");
    const main = (live: boolean) =>
      [
        "#include <stdio.h>",
        '#include "opz_tweak.h"',
        live ? "int32_t opz_tweak_live[OPZ_TWEAK_MAX] = OPZ_TWEAK_DEFAULTS;" : "",
        live ? "int32_t opz_table_live[OPZ_TABLE_CELLS] = OPZ_TABLE_DEFAULTS;" : "",
        "int main(void) {",
        live ? "    opz_table_live[OPZ_TABLE_KIT_OFFSET + 1 * OPZ_TABLE_KIT_COLS + OPZ_COL_KIT_HZ] = 200;" : "",
        '    printf("%d %d %d %d %d", (int)opz_table(KIT, 0, HZ), (int)opz_table(KIT, 1, HZ), (int)opz_table(BIG, 0, X),',
        "           (int)opz_tweak(OPZ_TWEAK_GAIN), (int)opz_table_at(KIT, 1, OPZ_COL_KIT_MODEL));",
        "    return 0;",
        "}",
      ].join("\n");
    for (const live of [false, true]) {
      writeFileSync(join(dir, "main.c"), main(live));
      const exe = join(dir, live ? "live" : "const");
      const cc = spawnSync(
        "cc",
        [
          ...(live ? ["-DOPZ_TWEAKS_LIVE"] : []),
          "-Wall",
          "-Werror",
          `-I${dir}`,
          `-I${sdk}`,
          "-o",
          exe,
          join(dir, "main.c"),
        ],
        {
          encoding: "utf8",
        },
      );
      expect(cc.status, cc.stderr).toBe(0);
      expect(spawnSync(exe, { encoding: "utf8" }).stdout).toBe(live ? "45 200 70000 3 3" : "45 180 70000 3 3");
    }
  });
});

describe.skipIf(!hasClang)("tweaks in the host build", () => {
  it("compile to plug.json's defaults", () => {
    const plan = planScaffold({ name: "t_tweak", kind: "synth" }, root);
    scaffold(plan, root);
    const src = join(plan.dest, "t_tweak.c");
    const code = readFileSync(src, "utf8");
    const amp = "s->amp = opz_mul_q31(opz_velocity_q31(velocity), s->track_gain);";
    expect(code).toContain(amp);
    writeFileSync(
      src,
      code
        .replace('#include "opz_env.h"', '#include "opz_env.h"\n#include "opz_tweak.h"')
        .replace(amp, amp.replace(";", " >> opz_tweak(OPZ_TWEAK_SHIFT);")),
    );
    const setDefault = (value: number) => {
      const plug = JSON.parse(readFileSync(join(plan.dest, "plug.json"), "utf8"));
      plug.tweaks = [{ name: "shift", default: value, min: 0, max: 4 }];
      writeFileSync(join(plan.dest, "plug.json"), JSON.stringify(plug));
      return loadEngine(plan.dest);
    };
    const render = (value: number) => {
      const e = setDefault(value);
      const r = runScenario(e, buildEngineForSim(e), e.scenarios[0]!);
      expect(r.exit, r.log).toBe(0);
      expect(readFileSync(join(e.build, "gen", TWEAK_HEADER), "utf8")).toMatch(`OPZ_TWEAK_DEFAULTS { ${value} }`);
      return { hash: r.sha256, golden: readGolden(e, r.name) };
    };
    const unity = render(0);
    expect(unity.hash).toBe(unity.golden);
    expect(render(1).hash).not.toBe(unity.golden);
  }, 120_000);

  it("rewrites the header only when it changes", () => {
    const e = loadEngine(join(root, "engines", "t_tweak"));
    const path = join(writeTweakHeader(e), TWEAK_HEADER);
    const before = statSync(path).mtimeMs;
    writeTweakHeader(e);
    expect(statSync(path).mtimeMs).toBe(before);
  });
});
