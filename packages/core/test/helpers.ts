import { Opz } from "../src/device.ts";
import {
  type EngineBundle,
  type EngineManifest,
  GENOME_FORMAT,
  GENOME_MARKER,
  packBlocks,
} from "../src/engine/index.ts";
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

/** A small zoon engine bundle (synth by default). */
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

/** Registers a foreign engine (plug 61000, memory slot 30) on the fake, as another tool would have. */
export function addForeignEngine(r: Rig): void {
  const plugs = r.fake.plugs();
  plugs.engines.push({ path: "engines/dub.engine", memoryslot: 30, version: 1 });
  plugs.plugs.push({ id: 61000, engine: "engines/dub.engine", samples: "", flags: 1, version: 1 });
  r.fake.writeSettings(plugs, r.fake.slotMap());
}

/** A genome engine's bundle: its `.engine` holds a genome block (opz_genome.h's layout) with `genome` in it. */
export function genomeBundle(name: string, genome: Uint8Array): EngineBundle {
  const b = bundle(name, { genome: true });
  const block = Uint8Array.from([...GENOME_MARKER, GENOME_FORMAT, 0, 0, 0, ...genome]);
  b.engine = packBlocks([
    { kind: "data", target: 0x81b64000 + 0x2800 * 49, payload: new Uint8Array(64).fill(0x10) },
    { kind: "data", target: 0x81b64000 + 0x2800 * 49 + 0x100, payload: block },
  ]);
  return b;
}
