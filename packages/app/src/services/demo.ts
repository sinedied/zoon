/**
 * The demo OP-Z: an in-memory device from `@zoon/core` (FakeOpz + its content-mode disk) so the whole app can be
 * tried without hardware. Its catalog entries are synthetic and can only ever be installed on the demo device.
 */

import {
  type CatalogEntry,
  demoState,
  FakeDisk,
  FakeOpz,
  type FakeState,
  PLUG_IDS,
  PLUGS,
  parsePlugs,
  parseSlotMap,
  SLOT_CONFIGURATION,
  serializePlugs,
  serializeSlotMap,
  setCell,
  type Transport,
} from "@zoon/core";

/** The demo OP-Z. Like the real one, it answers MIDI in normal mode and shows its disk only in content mode. */
export class DemoDevice {
  readonly fake = new FakeOpz(withOlderTick(demoState()), { latencyMs: 0 });
  readonly transport: Transport = this.fake.transport();
  #disk: FakeDisk | null = null;

  /** The content-mode disk: opening it puts the demo OP-Z in content mode (MIDI goes quiet). */
  get disk(): FakeDisk {
    this.#disk ??= new FakeDisk(this.fake);
    return this.#disk;
  }

  get inContentMode(): boolean {
    return this.#disk !== null;
  }

  /** Eject: the demo OP-Z imports the disk and restarts in normal mode. */
  eject(): void {
    this.#disk?.eject();
    this.#disk = null;
  }
}

export function createDemoDevice(): DemoDevice {
  return new DemoDevice();
}

/** The demo OP-Z holds version 1 of demo_tick on kick slot 10 (the catalog has 2), so updating can be tried. */
function withOlderTick(state: FakeState): FakeState {
  const files = new Map(state.files instanceof Map ? state.files : Object.entries(state.files));
  const tick = DEMO_CATALOG[1].manifest;
  const path = `engines/${tick.name}.engine`;
  const plugs = parsePlugs(files.get(PLUGS) ?? "");
  plugs.engines.push({ path, memoryslot: tick.memoryslot, version: 1 });
  plugs.engines.sort((a, b) => (a.path < b.path ? -1 : 1));
  plugs.plugs.push({ id: tick.plug.id, engine: path, samples: "", flags: tick.plug.flags, version: 1 });
  plugs.plugs.sort((a, b) => a.id - b.id);
  files.set(PLUGS, serializePlugs(plugs));
  const slots = parseSlotMap(files.get(SLOT_CONFIGURATION) ?? "");
  files.set(SLOT_CONFIGURATION, serializeSlotMap(setCell(slots, 0, 10, tick.plug.id)));
  return { ...state, files };
}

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

/** Synthetic engines for trying the Sounds view on the demo OP-Z. Not real DSP; never offered for a real unit. */
export const DEMO_CATALOG: CatalogEntry[] = [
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
    description: "Synthetic demo entry: shows how a curated synth appears. Only installs on the demo OP-Z.",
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
