import type { CatalogEntry, EngineManifest } from "@zoon/core";
import { describe, expect, it } from "vitest";
import { docSections, documented, docView, iconMask, keyMap, knobPlace, zonesOf } from "../src/services/engine-docs.ts";

const entry = (over: Partial<EngineManifest> = {}, plug: Partial<EngineManifest["plug"]> = {}): CatalogEntry => ({
  manifest: {
    name: "saw",
    kind: "synth",
    summary: "A saw.",
    memoryslot: 20,
    engine_version: 1,
    plug: {
      id: 62000,
      version: 1,
      name: "saw",
      trackmask: 0xf0,
      flags: 0,
      parameter_names: ["detune", "mix"],
      ...plug,
    },
    presets: "presets.json",
    doc: { type: "saw synth", p1: { text: "detune" }, p2: { text: "mix" } },
    ...over,
  },
  presets: [],
  engine: "",
  sha256: "x",
});

describe("engine docs", () => {
  it("documents released engines with a doc, and in progress ones only in a preview", () => {
    const released = { ...entry({}, { id: 62907 }), status: "released" as const };
    const experimental = { ...entry({}, { id: 62908 }), status: "experimental" as const };
    const undocumented = { ...entry({ doc: undefined }), status: "released" as const };
    expect(documented([released, experimental, undocumented])).toEqual([released]);
    expect(documented([released, experimental, undocumented], true)).toEqual([released, experimental]);
  });

  it("splits a knob's travel into zones", () => {
    expect(
      zonesOf({
        text: "",
        zones: [
          { to: 128, name: "detune" },
          { to: 255, name: "drive" },
        ],
      }),
    ).toEqual([
      { from: 0, to: 128, name: "detune" },
      { from: 129, to: 255, name: "drive" },
    ]);
    expect(zonesOf({ text: "" })).toEqual([]);
  });

  it("puts each knob on its track's page and dial colour", () => {
    expect(knobPlace("pan", "synth")).toEqual({ page: "mix", colour: "yellow" });
    expect(knobPlace("release", "drum")).toEqual({ page: "envelope", colour: "red" });
    expect(knobPlace("lfo_depth", "fx")).toEqual({ page: "lfo", colour: "green" });
    expect(knobPlace("level", "fx")).toBeNull();
    expect(knobPlace("level", "tape fx")).toEqual({ page: "mix", colour: "red" });
    expect(knobPlace("attack", "tape fx")).toBeNull();
    expect(knobPlace("filter", "master fx")).toEqual({ page: "sound", colour: "yellow" });
    expect(knobPlace("level", "master fx")).toBeNull();
    expect(knobPlace("portamento", "synth")).toEqual({ page: "track", colour: "red" });
    expect(knobPlace("note_style", "tape fx")).toEqual({ page: "track", colour: "blue" });
    expect(knobPlace("note_style", "fx")).toBeNull();
  });

  it("names the 24 keys from the key table or the doc, F to E twice, black keys numbered as on the OP-Z", () => {
    const rows = Array.from({ length: 24 }, (_, i) => `key ${i + 1}`);
    const table = { name: "keys", follow: "key" as const, rows, columns: [], values: [] };
    const keys = keyMap(entry({ tables: [table] }))!;
    expect(keys).toHaveLength(24);
    expect(keys[0]).toEqual({ index: 0, note: "F", black: false, name: "key 1" });
    expect(keys[1]).toEqual({ index: 1, note: "F♯", black: true, digit: "1", name: "key 2" });
    expect(keys.filter((k) => k.black).map((k) => k.digit)).toEqual([..."1234567890"]);
    expect(keys[23]).toMatchObject({ note: "E", black: false, name: "key 24" });
    expect(keyMap(entry())).toBeNull();
    const doc = {
      type: "gate",
      p1: { text: "a" },
      p2: { text: "b" },
      keys: { name: "gate", text: "what the keys do" },
    };
    expect(docView(entry({ doc, tables: [table] })).keys).toEqual({ name: "gate", text: "what the keys do", keys });
  });

  it("reads an engine as the guide does, its knobs on their pages in dial order", () => {
    const e = entry({
      doc: {
        type: "saw synth",
        p1: { text: "spread", name: "spread" },
        p2: { text: "mix" },
        knobs: {
          pan: { name: "width", text: "stereo width" },
          resonance: { text: "q" },
          attack: { text: "a click" },
          note_style: { text: "y" },
          portamento: { text: "x" },
        },
      },
    });
    const v = docView({ ...e, icon: "<svg/>", status: "experimental" });
    expect(v).toMatchObject({ name: "saw", group: "synth", type: "saw synth", icon: "<svg/>", status: "experimental" });
    expect(v.p1?.name).toBe("spread");
    expect(v.p2?.name).toBe("mix");
    expect(v.pages.map((p) => [p.page, p.knobs.map((k) => [k.name, k.label, k.colour])])).toEqual([
      [
        "sound",
        [
          ["spread", "p1", "green"],
          ["mix", "p2", "blue"],
          ["resonance", "resonance", "red"],
        ],
      ],
      ["envelope", [["attack", "attack", "green"]]],
      ["mix", [["width", "pan", "yellow"]]],
      [
        "track",
        [
          ["note style", "note style", "blue"],
          ["portamento", "portamento", "red"],
        ],
      ],
    ]);
  });

  it("shows note style's modes with their LED colours, and the tape's red hold-track dial as its dry level", () => {
    const modes = (e: CatalogEntry) =>
      docView(e)
        .pages.flatMap((p) => p.knobs)
        .find((k) => k.label === "note style")
        ?.zones.map((z) => [z.name, z.colour]);
    const knobs = { note_style: { text: "y", zones: [{ to: 255, name: "any" }] }, portamento: { text: "x" } };
    const synth = entry({ doc: { type: "saw", p1: { text: "a" }, p2: { text: "b" }, knobs } });
    expect(modes(synth)).toEqual([
      ["poly", "green"],
      ["mono", "blue"],
      ["legato", "yellow"],
    ]);
    const tape = entry(
      { kind: "fx", tape: true, doc: { type: "gate", p1: { text: "a" }, p2: { text: "b" }, knobs } },
      { trackmask: 0x400 },
    );
    expect(modes(tape)).toEqual([
      ["retrig", "green"],
      ["mono", "blue"],
      ["gate", "yellow"],
      ["loop", "red"],
    ]);
    expect(
      docView(tape)
        .pages.at(-1)
        ?.knobs.map((k) => [k.name, k.label]),
    ).toEqual([
      ["note style", "note style"],
      ["dry level", "dry level"],
    ]);
  });

  it("leaves a knob the engine doesn't use off its page", () => {
    const v = docView(entry({ doc: { type: "squash", p1: { text: "amount" }, p2: false } }));
    expect(v.p1?.name).toBe("detune");
    expect(v.p2).toBeNull();
    expect(v.pages.map((p) => [p.page, p.knobs.map((k) => k.label)])).toEqual([["sound", ["p1"]]]);
  });

  it("puts the knobs of a page an fx track lacks with the ones with no dial", () => {
    const fx = entry({
      kind: "fx",
      doc: {
        type: "delay",
        p1: { text: "time" },
        p2: { text: "feedback" },
        knobs: { lfo_speed: { text: "rate" }, attack: { text: "a" } },
      },
    });
    expect(docView(fx).pages.map((p) => [p.page, p.knobs.map((k) => k.label)])).toEqual([
      ["sound", ["p1", "p2"]],
      ["lfo", ["lfo speed"]],
      [null, ["attack"]],
    ]);
  });

  it("sorts engines into the guide's sections, in the status table's order", () => {
    const tape = docView(entry({ name: "gate", kind: "fx", tape: true }, { name: "gate", trackmask: 0x400 }));
    const b = docView(entry({}, { name: "b" }));
    const a = docView(entry({}, { name: "a" }));
    const z = docView({ ...entry({}, { name: "z" }), order: 9 });
    const y = docView({ ...entry({}, { name: "y" }), order: 2 });
    const master = docView(entry({ name: "glue", kind: "fx", master: true }, { name: "glue", trackmask: 0x800 }));
    expect(docSections([master, tape, b, z, a, y]).map((s) => [s.group, s.engines.map((v) => v.name)])).toEqual([
      ["synth", ["y", "z", "a", "b"]],
      ["tape fx", ["gate"]],
      ["master fx", ["glue"]],
    ]);
  });

  it("reads notes, a table's rows as the keys with their names, a knob's header with its dial", () => {
    const names = Array.from({ length: 24 }, (_, i) => `fx ${i}`);
    const rows = Array.from({ length: 24 }, (_, i) => [`len ${i}`, `amt ${i}`]);
    const doc = {
      type: "glitch",
      p1: { text: "a" },
      p2: { text: "b" },
      keys: { name: "effect", text: "what the keys play", names },
      notes: [
        { title: "by effect", text: "why", keys: true, columns: ["p1", "p2"], rows },
        { title: "levels", columns: ["model", "level"], rows: [["fuzz", "-3 dB"]] },
      ],
    };
    const [byKey, plain] = docView(entry({ kind: "fx", tape: true, doc }, { trackmask: 0x400 })).notes;
    expect(byKey).toMatchObject({ title: "by effect", text: "why", keyHeader: "effect" });
    expect(byKey!.columns).toEqual([
      { name: "p1", colour: "green" },
      { name: "p2", colour: "blue" },
    ]);
    expect(byKey!.rows[1]).toEqual({
      key: { index: 1, note: "F♯", black: true, digit: "1", name: "fx 1" },
      cells: rows[1],
    });
    expect(plain).toEqual({
      title: "levels",
      text: undefined,
      keyHeader: undefined,
      columns: [
        { name: "model", colour: null },
        { name: "level", colour: "red" },
      ],
      rows: [{ cells: ["fuzz", "-3 dB"] }],
    });
    expect(docView(entry()).notes).toEqual([]);
  });

  it("turns an icon into a CSS mask", () => {
    expect(iconMask('<svg viewBox="0 0 1 1"/>')).toBe(
      'url("data:image/svg+xml;charset=utf-8,%3Csvg%20viewBox%3D%220%200%201%201%22%2F%3E")',
    );
  });
});
