/**
 * The demo OP-Z: an in-memory device from `@op-zoo/core` (FakeOpz + its content-mode disk) so the whole app can be
 * tried without hardware. Its catalog entries are synthetic and can only ever be installed on the demo device.
 */

import { type CatalogEntry, demoState, FakeDisk, FakeOpz, PLUG_IDS, type Transport } from "@op-zoo/core";

/** The demo OP-Z. Like the real one, it answers MIDI in normal mode and shows its disk only in content mode. */
export class DemoDevice {
  readonly fake = new FakeOpz(demoState(), { latencyMs: 0 });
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
        id: PLUG_IDS.test.first + 80,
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
      engine_version: 1,
      plug: {
        id: PLUG_IDS.test.first + 81,
        version: 1,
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
        id: PLUG_IDS.test.first + 82,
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
];
