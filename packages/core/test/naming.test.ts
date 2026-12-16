import { describe, expect, it } from "vitest";
import type { EngineManifest } from "../src/engine/manifest.ts";
import type { DevicePlug } from "../src/formats/settings.ts";
import { allKnobs, describePlug, knobView, pageFor, trackPages } from "../src/play/naming.ts";

function manifest(over: Partial<EngineManifest>, plug: Partial<EngineManifest["plug"]>): EngineManifest {
  return {
    name: "x",
    kind: "synth",
    summary: "",
    memoryslot: 0,
    engine_version: 1,
    presets: "presets.json",
    ...over,
    plug: { id: 62000, version: 1, name: "x", trackmask: 0xf0, flags: 0, parameter_names: ["a", "b"], ...plug },
  };
}

const zed = manifest(
  {
    name: "zed",
    doc: {
      type: "made-up test synth",
      p1: {
        text: "Four shapes.",
        zones: [
          { to: 63, name: "one" },
          { to: 127, name: "two" },
          { to: 191, name: "three" },
          { to: 255, name: "four" },
        ],
      },
      p2: { text: "Colour." },
      knobs: {
        attack: {
          text: "Upper half adds a swell.",
          zones: [
            { to: 127, name: "attack" },
            { to: 255, name: "+ swell" },
          ],
        },
        release: { name: "grit", text: "Not a release on this engine." },
      },
    },
  },
  { id: 62999, name: "zed", parameter_names: ["shape", "colour"] },
);
const push = manifest(
  {
    name: "push",
    kind: "fx",
    master: true,
    doc: { type: "master compressor", p1: { text: "Amount." }, p2: false },
  },
  { id: 62930, name: "push", trackmask: 0x800, parameter_names: ["amount", "drive"] },
);
const gater = manifest(
  { name: "gater", kind: "fx", tape: true },
  { id: 62940, name: "gater", trackmask: 0x400, parameter_names: ["length", "shape"] },
);
const engines = [zed, push, gater];
const plugs: DevicePlug[] = [
  { id: 3, engine: "engines/analoga.engine", samples: "", flags: 20, version: 1 },
  { id: 38, engine: "engines/tapetwo.engine", samples: "", flags: 1, version: 1 },
  { id: 101, engine: "engines/sampleplayergain.engine", samples: "samplepacks/TeKicks.aif", flags: 0, version: 1 },
  { id: 7, engine: "engines/sampleplayergain.engine", samples: "samplepacks/user/my-kit.aif", flags: 2, version: 1 },
  { id: 34, engine: "engines/delay.engine", samples: "", flags: 1, version: 1 },
];
const ctx = { plugs, engines };
const bytes = (over: Record<number, number> = {}) => Array.from({ length: 18 }, (_, i) => over[i] ?? 128);

describe("describePlug", () => {
  it("names zoon's engines by their manifest, TE's by TE_SOUNDS, samples by their pack", () => {
    expect(describePlug(62999, ctx)).toMatchObject({ name: "zed", source: "zoon", labels: ["shape", "colour"] });
    expect(describePlug(3, ctx)).toMatchObject({
      name: "analog",
      source: "te",
      labels: ["oscillator mix", "envelope amount"],
      p2Bipolar: true,
    });
    expect(describePlug(101, ctx)).toMatchObject({ name: "te-kicks", source: "te", labels: ["pitch", "accent"] });
    expect(describePlug(7, ctx)).toMatchObject({ name: "my-kit", source: "sample" });
    expect(describePlug(0, ctx).source).toBe("none");
    expect(describePlug(999, ctx)).toMatchObject({
      name: "plug 999",
      source: "unknown",
      labels: ["param 1", "param 2"],
    });
  });
});

describe("track pages", () => {
  it("gives a zoon synth's knobs its own names and zones", () => {
    const view = { track: 5, plug: describePlug(62999, ctx), bytes: bytes({ 0: 100, 2: 200, 5: 40 }) };
    expect(knobView(view, 0)).toMatchObject({ label: "shape", zone: "two", display: "100", custom: true });
    // attack keeps the OS's meaning, its upper half named
    expect(knobView(view, 2)).toMatchObject({ label: "attack", zone: "+ swell", display: "200", custom: true });
    // release is another knob on this engine: its value is shown as is
    expect(knobView(view, 5)).toMatchObject({ label: "grit", display: "40", custom: true, bipolar: false });
    expect(knobView(view, 8)).toMatchObject({ label: "filter", display: "flat", custom: false });
    expect(trackPages(view).map((p) => p.key)).toEqual(["sound", "envelope", "lfo", "mix", "track"]);
  });

  it("uses TE's words: a drum's envelope, the arp's page, the sends' FX", () => {
    const drum = { track: 0, plug: describePlug(101, ctx), bytes: bytes(), fx: ["delay", "reverb"] as const };
    expect(pageFor(drum, 1)!.knobs.map((k) => k.label)).toEqual(["start", "attack", "hold", "decay"]);
    expect(
      pageFor(drum, 3)!
        .knobs.slice(0, 2)
        .map((k) => k.sublabel),
    ).toEqual(["delay", "reverb"]);
    const arp = { track: 6, plug: describePlug(3, ctx), bytes: bytes({ 13: 127, 14: 0, 15: 0, 16: 0 }) };
    expect(pageFor(arp, 2)!.knobs.map((k) => `${k.label} ${k.display}`)).toEqual([
      "speed 1/16",
      "pattern manual",
      "style 1 plain",
      "range 1 oct",
    ]);
  });

  it("names the tape and master by what plays there", () => {
    const tape = { track: 10, plug: describePlug(38, ctx), bytes: bytes() };
    expect(trackPages(tape).map((p) => p.key)).toEqual(["sound", "mix", "track"]);
    expect(pageFor(tape, 0)!.knobs.map((k) => k.label)).toEqual(["speed", "fine", "filter", "resonance"]);
    const zoonTape = { track: 10, plug: describePlug(62940, ctx), bytes: bytes() };
    expect(
      pageFor(zoonTape, 0)!
        .knobs.map((k) => k.label)
        .slice(0, 2),
    ).toEqual(["length", "shape"]);
    const master = { track: 11, plug: describePlug(62930, ctx), bytes: bytes({ 17: 200 }) };
    expect(knobView(master, 1)).toMatchObject({ label: "drive", inert: true });
    expect(trackPages(master).map((p) => p.key)).toEqual(["sound", "track"]);
    expect(allKnobs(master)[17]).toMatchObject({ label: "style", display: "free" });
  });

  it("names the module and motion tracks as TE's app does", () => {
    const module = { track: 13, plug: describePlug(0, ctx), bytes: bytes() };
    expect(trackPages(module).map((p) => p.title)).toEqual(["params", "params 2", "lfo", "levels", "track"]);
    expect(pageFor(module, 1)!.knobs.map((k) => k.label)).toEqual(["p5", "p6", "p7", "p8"]);
    const motion = { track: 15, plug: describePlug(0, ctx), bytes: bytes() };
    expect(pageFor(motion, 3)!.knobs.map((k) => k.label)).toEqual(["13", "14", "15", "16"]);
    expect(trackPages({ track: 14, plug: describePlug(0, ctx), bytes: bytes() })).toEqual([]);
  });

  it("shows a FX track's timing on its track page", () => {
    const record = { plugId: 34, stepCount: 16, timing: 5, stepLength: 1, quantize: 0, noteStyle: 0, noteLength: 64 };
    const fx = { track: 8, plug: describePlug(34, ctx), bytes: bytes(), record };
    const page = trackPages(fx).at(-1)!;
    expect(page.knobs[0]).toMatchObject({ label: "timing", display: "3/16", index: null });
    expect(pageFor(fx, 1)!.key).toBe("lfo");
  });
});
