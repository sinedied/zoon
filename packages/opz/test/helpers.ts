import { Opz } from "../src/device.ts";
import type { EngineBundle, EngineManifest } from "../src/engine/index.ts";
import { demoState } from "../src/fake/demo.ts";
import { FakeOpz, type FakeOpzOptions, type FakeState } from "../src/fake/opz.ts";
import { VirtualClock } from "../src/transport.ts";

export interface Rig {
  clock: VirtualClock;
  fake: FakeOpz;
  opz: Opz;
  logs: string[];
}

/** A fake OP-Z on a virtual clock (default: the demo state) and an Opz talking to it. */
export function rig(state: FakeState = demoState(), options: FakeOpzOptions = {}): Rig {
  const clock = new VirtualClock();
  const fake = new FakeOpz(state, { clock, ...options });
  const logs: string[] = [];
  const opz = new Opz(fake.transport(), { log: (line) => logs.push(line) });
  return { clock, fake, opz, logs };
}

export async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (e) {
    return e as Error;
  }
  throw new Error("expected a rejection");
}

/** A small op-zoo engine bundle (synth by default). */
export function bundle(
  name: string,
  over: Partial<EngineManifest> = {},
  plug: Partial<EngineManifest["plug"]> = {},
): EngineBundle {
  const manifest: EngineManifest = {
    name,
    kind: "synth",
    summary: `${name} test engine`,
    memoryslot: 57,
    engine_version: 1,
    presets: "presets.json",
    ...over,
    plug: {
      id: 62001,
      version: 1,
      name: `${name} plug`,
      trackmask: 0xf0,
      flags: 0,
      parameter_names: ["tone", "drive"],
      ...plug,
    },
  };
  return {
    manifest,
    presets: [{ slot: 0, index: 0, name: "init", values: Array.from({ length: 18 }, (_, i) => i * 10) }],
    engine: Uint8Array.from({ length: 900 }, (_, i) => (i * 13 + name.length) & 0xff),
  };
}
