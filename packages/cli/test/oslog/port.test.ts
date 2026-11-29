import { afterAll, describe, expect, it } from "vitest";
import { findLogPort, openLogSource, type ReadOnlyPort } from "../../src/oslog/port.ts";

const { SerialPortMock } = await import("serialport");
afterAll(() => SerialPortMock.binding.reset());

describe("the log port", () => {
  it("is the one 2367:000c port", async () => {
    const opz = { path: "/dev/tty.usbmodem1101", vendorId: "2367", productId: "000c" };
    const other = { path: "/dev/cu.usbserial-1", vendorId: "0403", productId: "6001" };
    const te = { path: "/dev/cu.usbmodem9", vendorId: "2367", productId: "0002" };
    expect(await findLogPort(async () => [other, te, opz])).toMatch(/usbmodem1101$/);
    expect(await findLogPort(async () => [other, te])).toBeNull();
    await expect(findLogPort(async () => [opz, { ...opz, path: "/dev/cu.usbmodem2201" }])).rejects.toThrow(/--port/);
  });

  it("is only read: nothing is written, and a closed port reads as gone", async () => {
    SerialPortMock.binding.createPort("/dev/opz-log-mock", { record: true, echo: false });
    let created: InstanceType<typeof SerialPortMock> | null = null;
    const source = await openLogSource("/dev/opz-log-mock", (s) => {
      created = new SerialPortMock(s);
      return created as unknown as ReadOnlyPort;
    });
    const port = (created as unknown as { port: { recording: Buffer; emitData(d: Buffer): void } }).port;
    expect(await source.read(10)).toEqual(new Uint8Array(0));
    setTimeout(() => port.emitData(Buffer.from([0xc0, 0x1e, 0x04])), 5);
    expect(await source.read(500)).toEqual(Uint8Array.of(0xc0, 0x1e, 0x04));
    await new Promise<void>((done) => (created as unknown as ReadOnlyPort).close(() => done()));
    expect(await source.read(500)).toBeNull();
    expect(port.recording.length).toBe(0);
    expect("write" in source).toBe(false);
    await source.close();
  });
});
