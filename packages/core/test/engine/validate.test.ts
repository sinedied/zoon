import { describe, expect, it } from "vitest";
import {
  COMMUNITY_SLOTS,
  type EngineManifest,
  engineNameProblem,
  inferSlot,
  isProbeIdentity,
  slotClassOf,
  slotProblem,
  slotRange,
  slotWindow,
  svgIconProblems,
  TE_SLOTS,
  validateManifest,
  validatePresets,
  ZOON_RANGE_SLOTS,
  ZOON_SLOTS,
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

const doc = { type: "fuzz pedal", p1: { text: "how hard it clips" }, p2: { text: "dark to bright" } };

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

  it("keeps zoon's range clear of teenage engineering and unproven slots", () => {
    for (const range of [ZOON_SLOTS, COMMUNITY_SLOTS]) {
      for (const [kb, slots] of Object.entries(range)) {
        for (const s of slots) {
          expect(slotProblem(s)).toBeNull();
          expect(slotClassOf(s)).toBe(Number(kb));
          expect(TE_SLOTS[s]).toBeUndefined();
        }
      }
    }
    // every slot 1-90 is TE's, zoon's or the community's, never both of the last two
    for (let s = 1; s <= 90; s++) expect(Boolean(TE_SLOTS[s]) || ZOON_RANGE_SLOTS.has(s)).toBe(true);
    const zoon = Object.values(ZOON_SLOTS).flat();
    expect(
      Object.values(COMMUNITY_SLOTS)
        .flat()
        .filter((s) => zoon.includes(s)),
    ).toEqual([]);
    expect([slotRange(28), slotRange(63), slotRange(57), slotRange(4)]).toEqual([
      "community",
      "community",
      "zoon",
      null,
    ]);
  });

  it("explains why a slot is refused", () => {
    expect(slotProblem(0)).toMatch(/without a memory slot/);
    expect(slotProblem(61)).toMatch(/teenage engineering's delay/);
    expect(slotProblem(57)).toBeNull();
    expect(slotProblem(90)).toBeNull();
    expect(slotProblem(91)).toMatch(/not proven safe/);
    expect(slotProblem(256)).toMatch(/aliases slot 0/);
    expect(slotProblem(58)).toBeNull();
  });

  it("opens the unproven slots to the probe identity only, never in a release", () => {
    expect(slotProblem(91, { probe: true })).toBeNull();
    expect(slotProblem(255, { probe: true })).toBeNull();
    expect(slotProblem(256, { probe: true })).toMatch(/aliases slot 0/);
    expect(slotProblem(61, { probe: true })).toMatch(/teenage engineering's delay/);
    const probe = manifest({ name: "host_probe", kind: "synth", memoryslot: 91 }, { id: 62901, trackmask: 0xf0 });
    expect(isProbeIdentity(probe)).toBe(true);
    expect(validateManifest(probe).errors).toEqual([]);
    expect(validateManifest(probe, { release: true }).errors.join()).toMatch(/memoryslot: .*not proven safe/);
    expect(validateManifest(manifest({ memoryslot: 91 })).errors.join()).toMatch(/memoryslot: .*not proven safe/);
    expect(validateManifest({ ...probe, plug: { ...probe.plug, id: 62902 } }).errors.join()).toMatch(/not proven/);
  });
});

describe("engine names", () => {
  it("refuses bad and teenage engineering names", () => {
    expect(engineNameProblem("fuzz")).toBeNull();
    expect(engineNameProblem("Fuzz")).toMatch(/lowercase/);
    expect(engineNameProblem("x")).toMatch(/2–24/);
    for (const n of [
      "delay",
      "sampleplayergain",
      "tapetwo",
      "synthsampler",
      "reverb",
      "chorus",
      "dist",
      "dxfm",
      "lead",
    ]) {
      expect(engineNameProblem(n)).toMatch(/teenage engineering/);
    }
    expect(engineNameProblem("twirl")).toBeNull();
    expect(engineNameProblem("opz_test_sine")).toBeNull();
  });
});

describe("validateManifest", () => {
  it("accepts a valid manifest", () => {
    expect(validateManifest(manifest())).toEqual({ errors: [], warnings: [] });
  });

  it("takes a GitHub handle as author", () => {
    expect(validateManifest(manifest({ author: "some-one42" }))).toEqual({ errors: [], warnings: [] });
    for (const author of ["-dash", "two--dashes", "a b", "", "x".repeat(40)]) {
      expect(validateManifest(manifest({ author })).errors.join()).toMatch(/author: a GitHub handle/);
    }
  });

  it("releases an engine under the plug id it was tested with, in zoon's range", () => {
    expect(validateManifest(manifest({ doc }), { release: true }).errors).toEqual([]);
    expect(validateManifest(manifest({ doc }, { id: 62001 }), { release: true }).errors).toEqual([]);
    expect(validateManifest(manifest({}, { id: 61001 })).errors.join()).toMatch(/outside zoon's range 62000–62999/);
  });

  it("needs a doc for a release, and lets it keep its tweaks", () => {
    const errors = (m: EngineManifest) => validateManifest(m, { release: true }).errors.join("\n");
    expect(errors(manifest())).toMatch(/doc: a released engine needs its doc block/);
    const tweaks = [{ name: "voices", default: 7, min: 1, max: 9 }];
    expect(validateManifest(manifest({ doc, tweaks }), { release: true }).errors).toEqual([]);
  });

  it("checks the doc", () => {
    const keys = {
      name: "keys",
      follow: "key",
      rows: Array.from({ length: 24 }, (_, i) => `key ${i + 1}`),
      columns: [{ name: "kind", min: 0, max: 3 }],
      values: Array.from({ length: 24 }, () => [0]),
    };
    const check = (d: unknown, over: Partial<EngineManifest> = {}) =>
      validateManifest(manifest({ doc: d, ...over } as Partial<EngineManifest>));
    const errors = (d: unknown, over: Partial<EngineManifest> = {}) => check(d, over).errors.join("\n");
    expect(check(doc)).toEqual({ errors: [], warnings: [] });
    expect(
      check(
        {
          ...doc,
          p1: {
            text: "detune, then drive",
            zones: [
              { to: 128, name: "detune" },
              { to: 255, name: "drive" },
            ],
          },
          knobs: { pan: { name: "width", text: "the stereo width" }, level: { text: "dry/wet" } },
          keys: { name: "pattern", text: "what each key plays" },
        },
        { tables: [keys] as EngineManifest["tables"] },
      ),
    ).toEqual({ errors: [], warnings: [] });
    expect(errors("fuzz")).toMatch(/doc: an object/);
    expect(errors({ ...doc, type: "" })).toMatch(/doc.type/);
    expect(errors({ ...doc, p2: undefined })).toMatch(/doc.p2: \{ text/);
    expect(check({ ...doc, p2: false })).toEqual({ errors: [], warnings: [] });
    expect(errors({ ...doc, p1: { name: "gain" } })).toMatch(/doc.p1.text/);
    expect(errors({ ...doc, knobs: { wobble: { text: "x" } } })).toMatch(/doc.knobs.wobble: not a knob/);
    expect(errors({ ...doc, knobs: { pan: { name: 3, text: "x" } } })).toMatch(/doc.knobs.pan.name/);
    expect(errors({ ...doc, p1: { text: "x", zones: [{ to: 255, name: "all" }] } })).toMatch(/2–8 zones/);
    expect(
      errors({
        ...doc,
        p1: {
          text: "x",
          zones: [
            { to: 128, name: "a" },
            { to: 200, name: "b" },
          ],
        },
      }),
    ).toMatch(/last zone ends at 255/);
    expect(
      errors({
        ...doc,
        p1: {
          text: "x",
          zones: [
            { to: 128, name: "a" },
            { to: 100, name: "b" },
          ],
        },
      }),
    ).toMatch(/zones\[1\].to: an integer 129–255/);
    const tables = { tables: [keys] as EngineManifest["tables"] };
    expect(errors(doc, tables)).toMatch(/doc.keys: \{ name, text \} on what the keys of table "keys" do, or false/);
    expect(check({ ...doc, keys: false }, tables).errors).toEqual([]);
    expect(errors({ ...doc, keys: { name: "pattern", names: "keys" } }, tables)).toMatch(/doc.keys.text/);
    expect(errors({ ...doc, keys: { text: "x" } }, tables)).toMatch(/doc.keys.name: what the keys set/);
    expect(errors({ ...doc, keys: "keys" }, tables)).toMatch(/doc.keys: \{ name, text, names\? \} or false/);
    expect(errors({ ...doc, keys: { name: "k", text: "x" } })).toMatch(/doc.keys.names: the name of a table/);
    expect(errors({ ...doc, keys: { name: "k", text: "x", names: "kit" } })).toMatch(
      /doc.keys.names: the name of a table/,
    );
    expect(
      errors(
        { ...doc, keys: { name: "k", text: "x" } },
        { tables: [{ ...keys, rows: ["a"], values: [[0]] }] as never },
      ),
    ).toMatch(/needs 24 rows/);
    const labels = Array.from({ length: 24 }, (_, i) => `${i + 1}/16`);
    expect(check({ ...doc, keys: { name: "k", text: "x", names: labels } })).toEqual({ errors: [], warnings: [] });
    expect(errors({ ...doc, keys: { name: "k", text: "x", names: labels.slice(1) } })).toMatch(
      /doc.keys.names: 24 names/,
    );
    expect(errors({ ...doc, keys: { name: "k", text: "x", names: [...labels.slice(1), " "] } })).toMatch(/24 names/);
    expect(check({ ...doc, type: "a very long type line for an engine" }).warnings.join()).toMatch(/longer than 32/);
    expect(check({ ...doc, colour: "red" }).warnings.join()).toMatch(/doc: unknown field "colour"/);
  });

  it("checks the doc's notes", () => {
    const keyRows = Array.from({ length: 24 }, (_, i) => [`p1 of ${i}`, ""]);
    const names = Array.from({ length: 24 }, (_, i) => `key ${i}`);
    const keyed = { ...doc, keys: { name: "effect", text: "x", names } };
    const errors = (d: unknown) => validateManifest(manifest({ doc: d } as Partial<EngineManifest>)).errors.join("\n");
    const note = { title: "by key", keys: true, columns: ["p1", "p2"], rows: keyRows };
    expect(
      validateManifest(manifest({ doc: { ...keyed, notes: [note, { title: "why", text: "a paragraph" }] } })),
    ).toEqual({
      errors: [],
      warnings: [],
    });
    expect(errors({ ...doc, notes: [] })).toMatch(/doc.notes: 1–8 notes/);
    expect(errors({ ...doc, notes: [{ title: "empty" }] })).toMatch(/doc.notes\[0\]: a text, a table/);
    expect(errors({ ...doc, notes: [{ text: "x" }] })).toMatch(/doc.notes\[0\].title/);
    expect(errors({ ...keyed, notes: [{ ...note, rows: [["a"], ...keyRows.slice(1)] }] })).toMatch(
      /doc.notes\[0\].rows\[0\]: 2 cells/,
    );
    expect(errors({ ...keyed, notes: [{ ...note, rows: keyRows.slice(1) }] })).toMatch(/keys: 24 rows/);
    expect(errors({ ...doc, keys: false, notes: [note] })).toMatch(/the doc has no key map/);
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
    expect(errors(manifest({}, { trackmask: 0xb00 }))).toMatch(/master bit needs "master": true/);
    expect(errors(manifest({ master: true }, { trackmask: 0x800 }))).toBe("");
    expect(errors(manifest({ master: true }, { trackmask: 0x300 }))).toMatch(/needs the trackmask bit 0x800/);
    expect(errors(manifest({ kind: "synth", master: true }, { trackmask: 0xf0 }))).toMatch(/master: only effects/);
  });

  it("checks a tape effect's pattern: up to 16 steps, a tape key or null each", () => {
    const errors = (pattern: unknown, tape = true) =>
      validateManifest(manifest({ tape, pattern } as Partial<EngineManifest>, { trackmask: 0x400 })).errors.join("\n");
    expect(errors([12, 12, 0, 11, null, 23])).toBe("");
    expect(errors([])).toBe("");
    expect(errors(Array(17).fill(0))).toMatch(/up to 16 steps/);
    expect(errors([24])).toMatch(/tape key 0–23/);
    expect(errors([1.5])).toMatch(/tape key 0–23/);
    expect(errors("12 12 0 11")).toMatch(/up to 16 steps/);
    expect(validateManifest(manifest({ pattern: [0] })).errors.join("\n")).toMatch(/only a tape effect/);
  });

  it("checks cflags: Blackfin anomaly workarounds only", () => {
    const errors = (cflags: unknown) =>
      validateManifest(manifest({ cflags } as Partial<EngineManifest>)).errors.join("\n");
    expect(errors(["-mspecld-anomaly"])).toBe("");
    expect(errors(["-mspecld-anomaly", "-mcsync-anomaly"])).toBe("");
    expect(errors(["-O0"])).toMatch(/cflags/);
    expect(errors("-mspecld-anomaly")).toMatch(/cflags/);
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
    expect(errors([tweak({ decimals: 4 })])).toMatch(/decimals: an integer 0–3/);
    expect(check([tweak({ decimals: 1, unit: "ms" })]).errors).toEqual([]);
  });

  it("checks tables", () => {
    const table = (over: Record<string, unknown> = {}) => ({
      name: "kit",
      follow: "key",
      rows: Array.from({ length: 24 }, (_, i) => `key ${i + 1}`),
      columns: [
        { name: "model", min: 0, max: 2, labels: ["kick", "snare", "hat"] },
        { name: "decay", min: 1, max: 30000, unit: "ms", decimals: 1 },
      ],
      values: Array.from({ length: 24 }, (_, i) => [i % 3, 100 + i]),
      ...over,
    });
    const check = (tables: unknown) => validateManifest(manifest({ tables } as Partial<EngineManifest>));
    const errors = (tables: unknown) => check(tables).errors.join("\n");
    expect(check([table(), table({ name: "zones", follow: undefined })])).toEqual({ errors: [], warnings: [] });
    expect(errors({})).toMatch(/tables: an array/);
    expect(errors([table({ name: "Kit" })])).toMatch(/name: lowercase/);
    expect(errors([table({ name: "tweak" })])).toMatch(/"tweak" is reserved/);
    expect(errors([table(), table()])).toMatch(/"kit" appears twice/);
    expect(errors([table({ follow: "note" })])).toMatch(/follow: "key" or absent/);
    expect(errors([table({ rows: [] })])).toMatch(/rows: an array of row labels/);
    expect(errors([table({ columns: [] })])).toMatch(/columns: an array/);
    expect(
      errors([
        table({
          columns: [
            { name: "a", min: 3, max: 1 },
            { name: "a", min: 0, max: 1 },
          ],
        }),
      ]),
    ).toMatch(/min is above max[\s\S]*"a" appears twice/);
    expect(errors([table({ values: [[0, 1]] })])).toMatch(/values: one array per row \(24\)/);
    const bad = table();
    (bad.values as number[][])[3] = [0];
    expect(errors([bad])).toMatch(/values\[3\]: one value per column \(2\)/);
    (bad.values as number[][])[3] = [5, 0];
    expect(errors([bad])).toMatch(
      /values\[3\]\[0\]: 5 is outside 0…2 \(column "model"\)[\s\S]*values\[3\]\[1\]: 0 is outside/,
    );
    (bad.values as number[][])[3] = [1.5, 10];
    expect(errors([bad])).toMatch(/values\[3\]\[0\]: a 32-bit integer/);
    expect(
      check([
        table({
          rows: ["a", "b"],
          values: [
            [0, 1],
            [1, 2],
          ],
        }),
      ]).warnings.join(),
    ).toMatch(/one of 24 rows/);
    const longer = table({
      rows: Array.from({ length: 27 }, (_, i) => `r${i}`),
      values: Array.from({ length: 27 }, (_, i) => [i % 3, 100 + i]),
    });
    expect(check([longer])).toEqual({ errors: [], warnings: [] });
    expect(check([table({ colour: "red" })]).warnings.join()).toMatch(/unknown field "colour"/);
    const wide = (name: string, cols: number) =>
      table({
        name,
        follow: undefined,
        rows: Array.from({ length: 64 }, (_, i) => `r${i}`),
        columns: Array.from({ length: cols }, (_, j) => ({ name: `c${j}`, min: 0, max: 1 })),
        values: Array.from({ length: 64 }, () => new Array(cols).fill(0)),
      });
    expect(errors([wide("a", 17)])).toMatch(/1088 cells, at most 1024/);
    expect(errors([wide("a", 16), wide("b", 16), wide("c", 1)])).toMatch(/2112 cells in all, at most 2048/);
    expect(
      errors([table({ name: "a" }), table({ name: "b" }), table({ name: "c" }), table({ name: "d" }), table()]),
    ).toMatch(/5 tables, at most 4/);
  });
});

describe("svgIconProblems", () => {
  const icon = (body = '<path d="M0 0h10v10z"/>', box = "0 0 24 24") =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}">${body}</svg>`;

  it("accepts a square, self-contained svg", () => {
    expect(svgIconProblems(icon())).toEqual([]);
    expect(svgIconProblems(`<?xml version="1.0"?>\n<!-- supasaw -->\n${icon('<use href="#a"/>')}`)).toEqual([]);
    expect(svgIconProblems(icon('<path fill="url(#g)" d="M0 0h1z"/>'))).toEqual([]);
  });

  it("refuses what could run, load or not fit", () => {
    const problems = (svg: string) => svgIconProblems(svg).join("\n");
    expect(problems("<div/>")).toMatch(/start with <svg>[\s\S]*needs a viewBox/);
    expect(problems(icon(undefined, "0 0 24 12"))).toMatch(/square/);
    expect(problems(icon("<script>alert(1)</script>"))).toMatch(/no <script>/);
    expect(problems(icon('<rect onclick="x()"/>'))).toMatch(/event handlers/);
    expect(problems(icon('<image href="a.png"/>'))).toMatch(/no <image>[\s\S]*href/);
    expect(problems(icon("<foreignObject/>"))).toMatch(/foreignObject/);
    expect(problems(icon('<rect style="fill: url(https://x/y)"/>'))).toMatch(/url\(\)/);
    expect(problems(icon(`<path d="${"M0 0".repeat(5000)}"/>`))).toMatch(/at most 16384/);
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
