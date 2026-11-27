/**
 * The demo OP-Z: an in-memory device from `@zoon/core` (FakeOpz) with a factory-like setup, so the whole app can be
 * tried without hardware. It offers the same catalog as a real OP-Z.
 */

import { demoState, FakeOpz, type Transport } from "@zoon/core";

/** The demo OP-Z: answers MIDI like the real one. */
export class DemoDevice {
  readonly fake = new FakeOpz(demoState(), { latencyMs: 0 });
  readonly transport: Transport = this.fake.transport();
}

export function createDemoDevice(): DemoDevice {
  return new DemoDevice();
}
