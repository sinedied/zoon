import { ConsoleDevice } from "@zoon/core/firmware/device.ts";
import { deviceFrame } from "@zoon/core/firmware/fake-console.ts";
import { PING, READ } from "@zoon/core/firmware/protocol.ts";
import { afterAll, describe, expect, it } from "vitest";
import { openSerialLink, type PortLike } from "../../src/firmware/serial.ts";

/** serialport's own mock binding: the real link code over a pretend port (no hardware is touched). */
const { SerialPortMock } = await import("serialport");
afterAll(() => SerialPortMock.binding.reset());

interface MockBindingPort {
  recording: Buffer;
  emitData(data: Buffer): void;
}

async function mockLink(path: string) {
  SerialPortMock.binding.createPort(path, { record: true, echo: false });
  let created: InstanceType<typeof SerialPortMock> | null = null;
  let settings: unknown = null;
  const link = await openSerialLink(path, (s) => {
    settings = s;
    created = new SerialPortMock(s);
    return created as PortLike;
  });
  const port = () => (created as unknown as { port: MockBindingPort }).port;
  return { link, port, settings, isOpen: () => (created as unknown as PortLike).isOpen };
}

describe("openSerialLink (serialport mock binding)", () => {
  it("opens at 115200 8N1 without flow control, writes, reads, discards and closes", async () => {
    const { link, port, settings, isOpen } = await mockLink("/dev/opz-mock-1");
    expect(settings).toMatchObject({ baudRate: 115200, dataBits: 8, stopBits: 1, parity: "none", rtscts: false });
    expect(isOpen()).toBe(true);

    await link.write(PING);
    expect(new Uint8Array(port().recording)).toEqual(PING);

    expect(await link.read(20)).toEqual(new Uint8Array(0));
    const pong = deviceFrame(0x01, new Uint8Array(0));
    setTimeout(() => port().emitData(Buffer.from(pong)), 5);
    let got = await link.read(500);
    while (got.length < pong.length) got = Uint8Array.from([...got, ...(await link.read(50))]);
    expect(got).toEqual(pong);

    port().emitData(Buffer.from("stale"));
    await new Promise((r) => setTimeout(r, 10));
    await link.discardInput();
    expect(await link.read(20)).toEqual(new Uint8Array(0));

    await link.close();
    expect(isOpen()).toBe(false);
  });

  it("carries a whole read through ConsoleDevice", async () => {
    const { link, port } = await mockLink("/dev/opz-mock-2");
    const dev = new ConsoleDevice({ link, clock: { now: () => performance.now() }, log: () => {} });
    const file = new Uint8Array(3000).map((_, i) => (i * 7) & 0xff);
    setTimeout(() => port().emitData(Buffer.from(deviceFrame(0x20, file))), 5);
    const reply = await dev.request(READ["os.ldr"], 0x19, { firstMs: 1000, idleMs: 500 });
    expect(reply?.payload).toEqual(file);
    expect(new Uint8Array(port().recording)).toEqual(READ["os.ldr"]);
    await dev.close();
  });
});
