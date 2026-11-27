/** Synthetic catalog entries for the slot rules: data only, never installed (their engine bytes are made up). */

import { type CatalogEntry, PLUG_IDS } from "@zoon/core";

const fakeEngine = (seed: number) => {
  const bytes = new Uint8Array(512 + seed * 7);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + seed) & 0xff;
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};

const preset = (name: string, slot = 0) => ({
  slot,
  index: 0,
  name,
  values: [128, 128, 0, 80, 200, 60, 0, 0, 128, 0, 128, 200, 0, 128, 100, 255, 0, 0],
});

/** Synthetic catalog entries (not real engines): one per kind of slot, for the slot rules. */
export const CATALOG: CatalogEntry[] = [
  {
    manifest: {
      name: "demo_drift",
      kind: "synth",
      summary: "demo · detuned saw pad that drifts slowly",
      memoryslot: 86,
      engine_version: 1,
      plug: {
        id: PLUG_IDS.next + 80,
        version: 1,
        name: "drift",
        trackmask: 0xf0,
        flags: 0,
        parameter_names: ["drift", "tone"],
      },
      presets: "presets.json",
    },
    presets: [preset("drift", 0), preset("drift", 1), preset("drift", 2), preset("drift", 3)],
    engine: fakeEngine(1),
    sha256: "demo",
    description: "Synthetic demo entry: shows how a curated synth appears. Test data.",
  },
  {
    manifest: {
      name: "demo_tick",
      kind: "drum",
      summary: "demo · 24 tiny FM clicks and ticks",
      memoryslot: 85,
      engine_version: 2,
      plug: {
        id: PLUG_IDS.next + 81,
        version: 2,
        name: "tick",
        trackmask: 0x0f,
        flags: 0,
        parameter_names: ["pitch", "click"],
      },
      presets: "presets.json",
    },
    presets: [preset("tick")],
    engine: fakeEngine(2),
    sha256: "demo",
    description: "Synthetic demo entry: a drum engine for kick, snare, perc and sample.",
  },
  {
    manifest: {
      name: "demo_smear",
      kind: "fx",
      summary: "demo · smeared stereo delay, also on tape",
      memoryslot: 84,
      engine_version: 1,
      plug: {
        id: PLUG_IDS.next + 82,
        version: 1,
        name: "smear",
        trackmask: 0x700,
        flags: 1,
        parameter_names: ["time", "smear"],
      },
      presets: "presets.json",
      tape: true,
    },
    presets: [preset("smear")],
    engine: fakeEngine(3),
    sha256: "demo",
    description: "Synthetic demo entry: an effect for fx 1, fx 2 and (experimental) the tape track.",
  },
  {
    manifest: {
      name: "demo_glue",
      kind: "fx",
      summary: "demo · one-knob bus glue for the master track",
      memoryslot: 87,
      engine_version: 1,
      plug: {
        id: PLUG_IDS.next + 83,
        version: 1,
        name: "glue",
        trackmask: 0x800,
        flags: 0,
        parameter_names: ["amount", "drive"],
      },
      presets: "presets.json",
      master: true,
    },
    presets: [preset("glue")],
    engine: fakeEngine(4),
    sha256: "demo",
    description: "Synthetic demo entry: an effect for (experimental) the master track, in place of TE's chorus.",
  },
];
