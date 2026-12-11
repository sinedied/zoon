import { ConsoleDevice } from "@zoon/core/firmware/device.ts";
import { deviceFrame } from "@zoon/core/firmware/fake-console.ts";
import { PING } from "@zoon/core/firmware/protocol.ts";
import { describe, expect, it } from "vitest";
import { streamLink } from "../src/services/serial.ts";

/** A port whose device side the test drives: what the page writes, and what the OP-Z sends. */
function fakePort() {
  let push!: (chunk: Uint8Array) => void;
  const written: Uint8Array[] = [];
  let closed = false;
  const readable = new ReadableStream<Uint8Array>({
    start(controller) {
      push = (chunk) => controller.enqueue(chunk);
    },
  });
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      written.push(chunk);
    },
  });
  return {
    port: {
      readable,
      writable,
      close: async () => {
        closed = true;
      },
    },
    push,
    written,
    closed: () => closed,
  };
}

describe("streamLink", () => {
  it("writes frames, hands out what arrived, and waits no longer than asked", async () => {
    const f = fakePort();
    const link = streamLink(f.port);
    await link.write(Uint8Array.of(1, 2));
    expect(f.written).toEqual([Uint8Array.of(1, 2)]);
    const t0 = performance.now();
    expect(await link.read(50)).toEqual(new Uint8Array(0));
    expect(performance.now() - t0).toBeGreaterThanOrEqual(40);
    f.push(Uint8Array.of(3));
    f.push(Uint8Array.of(4, 5));
    await new Promise((r) => setTimeout(r, 5));
    expect(await link.read(1000)).toEqual(Uint8Array.of(3, 4, 5));
    f.push(Uint8Array.of(6));
    await new Promise((r) => setTimeout(r, 5));
    await link.discardInput();
    expect(await link.read(10)).toEqual(new Uint8Array(0));
    await link.close();
    expect(f.closed()).toBe(true);
  });

  it("carries a console session: a ping and its pong", async () => {
    const f = fakePort();
    const dev = new ConsoleDevice({ link: streamLink(f.port), clock: { now: () => performance.now() }, log: () => {} });
    setTimeout(() => f.push(deviceFrame(0x01, new Uint8Array(0))), 20);
    expect(await dev.ping(2000)).toBe(true);
    expect(f.written).toEqual([PING]);
    await dev.close();
  });
});
