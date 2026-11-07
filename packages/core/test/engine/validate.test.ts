import { describe, expect, it } from "vitest";
import {
  type EngineManifest,
  engineNameProblem,
  inferSlot,
  OP_FREE_SLOTS,
  OP_ZOO_SLOTS,
  slotClassOf,
  slotProblem,
  slotWindow,
  TE_SLOTS,
  validateManifest,
  validatePresets,
} from "../../src/engine/index.ts";

const manifest = (over: Partial<EngineManifest> = {}, plug: Partial<EngineManifest["plug"]> = {}): EngineManifest => ({
  name: "fuzz",
  kind: "fx",
  summary: "A fuzz.",
  memoryslot: 58,
  engine_version: 1,
  plug: { id: 62900, version: 1, name: "fuzz", trackmask: 0x300, flags: 1, parameter_names: ["gain", "tone"], ...plug },
  presets: "presets.json",
  ...over,
});

const preset = (over: Record<string, unknown> = {}) => ({
  slot: 0,
  index: 0,
  name: "init",
  default_octave: 0,
  values: new Array(18).fill(128),
  ...over,
});

describe("memory slots", () => {
  it("computes the three classes' windows", () => {
    expect(slotWindow(0)).toEqual({ slot: 0, base: 0x81b00000, size: 0xc800, classKb: 50 });
    expect(slotWindow(7).base).toBe(0x81b00000 + 7 * 0xc800);
    expect(slotWindow(8)).toEqual({ slot: 8, base: 0x81b64000, size: 0x2800, classKb: 10 });
    expect(slotWindow(57).base + 0x2800).toBe(0x81be1000);
    expect(slotWindow(58)).toEqual({ slot: 58, base: 0x81be1000, size: 0x1400, classKb: 5 });
    expect(slotWindow(89).base + 0x1400).toBe(0x81c09000);
    expect(() => slotWindow(256)).toThrow(RangeError);
    expect(() => slotWindow(-1)).toThrow(RangeError);
  });

  it("infers a slot from address ranges", () => {
    const w = slotWindow(21);
    expect(inferSlot([[w.base, 100]])).toBe(21);
    expect(inferSlot([[0x1000, 4]])).toBeNull();
  });

  it("keeps op-zoo's range clear of teenage engineering, op-free and unproven slots", () => {
    for (const [kb, slots] of Object.entries(OP_ZOO_SLOTS)) {
      for (const s of slots) {
        expect(slotProblem(s)).toBeNull();
        expect(slotClassOf(s)).toBe(Number(kb));
        expect(TE_SLOTS[s]).toBeUndefined();
        expect(OP_FREE_SLOTS).not.toContain(s);
      }
    }
    // every slot 1-89 is TE's, op-free's or op-zoo's
    const ours = Object.values(OP_ZOO_SLOTS).flat();
    for (let s = 1; s <= 89; s++)
      expect(Boolean(TE_SLOTS[s]) || OP_FREE_SLOTS.includes(s) || ours.includes(s)).toBe(true);
  });

  it("explains why a slot is refused", () => {
    expect(slotProblem(0)).toMatch(/without a memory slot/);
    expect(slotProblem(61)).toMatch(/teenage engineering's delay/);
    expect(slotProblem(57)).toMatch(/op-free/);
    expect(slotProblem(90)).toMatch(/not proven safe/);
    expect(slotProblem(256)).toMatch(/aliases slot 0/);
    expect(slotProblem(58)).toBeNull();
  });
});

describe("engine names", () => {
  it("refuses bad, teenage engineering and op-free names", () => {
    expect(engineNameProblem("fuzz")).toBeNull();
    expect(engineNameProblem("Fuzz")).toMatch(/lowercase/);
    expect(engineNameProblem("x")).toMatch(/2–24/);
    for (const n of ["delay", "sampleplayergain", "tapetwo", "synthsampler", "reverb", "chorus", "dist", "crush"]) {
      expect(engineNameProblem(n)).toMatch(/teenage engineering/);
    }
    expect(engineNameProblem("swirl")).toMatch(/op-free/);
    expect(engineNameProblem("opz_test_sine")).toMatch(/op-free/);
  });
});

describe("validateManifest", () => {
  it("accepts a valid manifest", () => {
    expect(validateManifest(manifest())).toEqual({ errors: [], warnings: [] });
  });

  it("needs a released plug id for a release", () => {
    expect(validateManifest(manifest(), { release: true }).errors.join()).toMatch(/62900 is a test id/);
    expect(validateManifest(manifest({}, { id: 62001 }), { release: true }).errors).toEqual([]);
    expect(validateManifest(manifest({}, { id: 61001 })).errors.join()).toMatch(/outside op-zoo's range/);
  });

  it("checks versions, flags, trackmask and slot", () => {
    const errors = (m: EngineManifest) => validateManifest(m).errors.join("\n");
    expect(errors(manifest({ engine_version: 128 }))).toMatch(/engine_version/);
    expect(errors(manifest({}, { version: 0 }))).toMatch(/plug.version/);
    expect(errors(manifest({}, { flags: 2 }))).toMatch(/never set 0x02/);
    expect(errors(manifest({}, { trackmask: 0xf0 }))).toMatch(/can't play on/);
    expect(errors(manifest({ kind: "synth" }, { trackmask: 0xf0, flags: 0 }))).toBe("");
    expect(errors(manifest({}, { trackmask: 0x700 }))).toMatch(/tape bit needs "tape": true/);
    expect(errors(manifest({ tape: true }, { trackmask: 0x700 }))).toBe("");
    expect(errors(manifest({ memoryslot: 61 }))).toMatch(/memoryslot: .*delay/);
    expect(errors(manifest({ name: "delay" }))).toMatch(/name: .*teenage engineering/);
    expect(errors(manifest({}, { parameter_names: ["one"] as unknown as [string, string] }))).toMatch(
      /parameter_names/,
    );
    expect(validateManifest(manifest({}, { trackmask: 0xb00 })).warnings.join()).toMatch(/master passes out = NULL/);
  });

  it("refuses what is not an object", () => {
    expect(validateManifest(null).errors).toEqual(["plug.json must be a JSON object"]);
  });

  it("checks tweaks", () => {
    const tweak = (over: Record<string, unknown> = {}) => ({ name: "voices", default: 7, min: 1, max: 9, ...over });
    const check = (tweaks: unknown) => validateManifest(manifest({ tweaks } as Partial<EngineManifest>));
    expect(check([tweak(), tweak({ name: "mode", default: 0, min: 0, max: 1, labels: ["free", "reset"] })])).toEqual({
      errors: [],
      warnings: [],
    });
    const errors = (tweaks: unknown) => check(tweaks).errors.join("\n");
    expect(errors({})).toMatch(/an array/);
    expect(errors([tweak({ name: "Voices" })])).toMatch(/name: lowercase/);
    expect(errors([tweak(), tweak()])).toMatch(/appears twice/);
    expect(errors([tweak({ default: 10 })])).toMatch(/outside 1…9/);
    expect(errors([tweak({ min: 5, max: 2, default: 3 })])).toMatch(/min is above max/);
    expect(errors([tweak({ default: 1.5 })])).toMatch(/default: a 32-bit integer/);
    expect(errors([tweak({ step: 0 })])).toMatch(/step/);
    expect(errors([tweak({ labels: ["a", "b"] })])).toMatch(/one label per value/);
    expect(errors(new Array(33).fill(0).map((_, i) => tweak({ name: `t${i}` })))).toMatch(/at most 32/);
    expect(check([tweak({ colour: "red" })]).warnings.join()).toMatch(/unknown field "colour"/);
  });
});

describe("validatePresets", () => {
  it("accepts valid presets", () => {
    expect(validatePresets([preset(), preset({ slot: 1 })], "synth")).toEqual({ errors: [], warnings: [] });
  });

  it("finds bad values, slots, indexes and duplicates", () => {
    const errors = (p: unknown, kind?: "synth" | "drum" | "fx") => validatePresets(p, kind).errors.join("\n");
    expect(errors([preset({ values: [1, 2, 3] })])).toMatch(/18 parameter bytes/);
    expect(errors([preset({ values: new Array(18).fill(256) })])).toMatch(/18 parameter bytes/);
    expect(errors([preset({ slot: 4 })])).toMatch(/slot: 0–3/);
    expect(errors([preset({ slot: 1 })], "drum")).toMatch(/slot 0 only/);
    expect(errors([preset({ index: 14 })])).toMatch(/index: 0–13/);
    expect(errors([preset({ default_octave: 5 })])).toMatch(/default_octave/);
    expect(errors([preset(), preset()])).toMatch(/appears twice/);
    expect(errors([])).toMatch(/at least one preset/);
    expect(errors({})).toMatch(/JSON array/);
  });

  it("warns about long names, FX presets beyond 0/0 and the camelCase octave key", () => {
    const w = validatePresets(
      [preset({ name: "a very long name" }), preset({ index: 1, defaultOctave: 0 })],
      "fx",
    ).warnings.join("\n");
    expect(w).toMatch(/cut to 11 characters/);
    expect(w).toMatch(/FX tracks only apply slot 0, index 0/);
    expect(w).toMatch(/use "default_octave"/);
  });

  it("warns when an arp-slot preset holds the LFO's off bytes, which drive the arpeggiator there", () => {
    const lfoOff = new Array(18).fill(0);
    lfoOff.splice(13, 4, 128, 100, 255, 0);
    const arp = [...lfoOff];
    arp.splice(13, 4, 127, 0, 0, 0);
    const w = (slot: number, values: number[], kind?: "synth" | "drum") =>
      validatePresets([preset(), preset({ slot, values })], kind).warnings.join("\n");
    expect(w(2, lfoOff, "synth")).toMatch(/arp track \(slot 2\).*use 127, 0, 0, 0/);
    expect(w(2, arp, "synth")).toBe("");
    expect(w(1, lfoOff, "synth")).toBe("");
  });
});
