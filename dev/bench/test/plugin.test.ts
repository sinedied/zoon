import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { affected, listEngines, ROOT } from "../scripts/engine-plugin.ts";

describe("the dev server's engine plugin", () => {
  it("lists the SDK templates with their manifests", () => {
    const list = listEngines();
    const ids = list.map((e) => e.id);
    expect(ids).toEqual(expect.arrayContaining(["templates/synth", "templates/drum", "templates/fx"]));
    const synth = list.find((e) => e.id === "templates/synth")!;
    expect(synth.template).toBe(true);
    expect(synth.kind).toBe("synth");
    expect(synth.presets.length).toBeGreaterThan(0);
    expect(synth.dir).toBe(join("dev", "sdk", "templates", "synth"));
  });

  it("knows what a saved file rebuilds", () => {
    const active = ["engines/saw", "templates/synth"];
    expect(affected(join(ROOT, "engines/saw/saw.c"), active)).toEqual({ ids: ["engines/saw"], rebuild: true });
    expect(affected(join(ROOT, "engines/saw/plug.json"), active)).toEqual({ ids: ["engines/saw"], rebuild: true });
    expect(affected(join(ROOT, "engines/saw/presets.json"), active)).toEqual({ ids: ["engines/saw"], rebuild: false });
    expect(affected(join(ROOT, "engines/saw/build/wasm/saw.wasm"), active)).toEqual({ ids: [], rebuild: false });
    expect(affected(join(ROOT, "engines/saw/tests/basic.scn"), active)).toEqual({ ids: [], rebuild: false });
    expect(affected(join(ROOT, "dev/sdk/templates/synth/engine.c"), active)).toEqual({
      ids: ["templates/synth"],
      rebuild: true,
    });
    expect(affected(join(ROOT, "dev/sdk/include/opz_dsp.h"), active)).toEqual({ ids: active, rebuild: true });
    expect(affected(join(ROOT, "dev/sim/src/host.c"), active)).toEqual({ ids: active, rebuild: true });
    expect(affected(join(ROOT, "app/src/main.ts"), active)).toEqual({ ids: [], rebuild: false });
  });
});
