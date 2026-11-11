import type { CatalogEntry, EngineManifest } from "@op-zoo/core";
import { describe, expect, it } from "vitest";
import {
  docSections,
  documented,
  docView,
  iconMask,
  keyMap,
  knobPlace,
  tracksOf,
  zonesOf,
} from "../src/services/engine-docs.ts";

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
    const released = entry();
    const test = entry({}, { id: 62907 });
    const undocumented = entry({ doc: undefined });
    expect(documented([released, test, undocumented])).toEqual([released]);
    expect(documented([released, test, undocumented], true)).toEqual([released, test]);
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
    expect(knobPlace("portamento", "synth")).toBeNull();
  });

  it("names the 24 keys from the key table, F to E twice", () => {
    const rows = Array.from({ length: 24 }, (_, i) => `key ${i + 1}`);
    const table = { name: "keys", follow: "key" as const, rows, columns: [], values: [] };
    const keys = keyMap(entry({ tables: [table] }))!;
    expect(keys).toHaveLength(24);
    expect(keys[0]).toEqual({ index: 0, note: "F", black: false, name: "key 1" });
    expect(keys[1]).toMatchObject({ note: "F♯", black: true });
    expect(keys.filter((k) => k.black)).toHaveLength(10);
    expect(keys[23]).toMatchObject({ note: "E", black: false, name: "key 24" });
    expect(keyMap(entry())).toBeNull();
  });

  it("lists the tracks an engine plays on", () => {
    expect(tracksOf(0xf0)).toEqual(["bass", "lead", "arp", "chord"]);
    expect(tracksOf(0x400)).toEqual(["tape"]);
  });

  it("reads an engine as the guide does, its knobs in page and dial order", () => {
    const e = entry({
      doc: {
        type: "saw synth",
        p1: { text: "spread", name: "spread" },
        p2: { text: "mix" },
        knobs: { pan: { name: "width", text: "stereo width" }, attack: { text: "a click" }, portamento: { text: "x" } },
      },
    });
    const v = docView({ ...e, icon: "<svg/>", status: "experimental" });
    expect(v).toMatchObject({ name: "saw", group: "synth", type: "saw synth", icon: "<svg/>", status: "experimental" });
    expect(v.p1.name).toBe("spread");
    expect(v.p2.name).toBe("mix");
    expect(v.knobs.map((k) => [k.knob, k.name, k.page, k.colour])).toEqual([
      ["attack", "attack", "envelope", "green"],
      ["pan", "width", "mix", "yellow"],
      ["portamento", "portamento", null, null],
    ]);
  });

  it("sorts engines into the guide's sections", () => {
    const tape = docView(entry({ name: "gate", kind: "fx", tape: true }, { name: "gate", trackmask: 0x400 }));
    const b = docView(entry({}, { name: "b" }));
    const a = docView(entry({}, { name: "a" }));
    expect(docSections([tape, b, a]).map((s) => [s.group, s.engines.map((v) => v.name)])).toEqual([
      ["synth", ["a", "b"]],
      ["tape fx", ["gate"]],
    ]);
  });

  it("turns an icon into a CSS mask", () => {
    expect(iconMask('<svg viewBox="0 0 1 1"/>')).toBe(
      'url("data:image/svg+xml;charset=utf-8,%3Csvg%20viewBox%3D%220%200%201%201%22%2F%3E")',
    );
  });
});
