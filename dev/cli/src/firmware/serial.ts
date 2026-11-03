/**
 * The real serial link (the `serialport` package, loaded only when a port is opened) and OP-Z port discovery.
 * Settings as op-free's opz_os_read.py: 115200 baud, 8N1, no flow control.
 */

import { existsSync } from "node:fs";
import type { SerialLink } from "./device.ts";
import { FirmwareError } from "./errors.ts";

/**
 * teenage engineering's USB vendor id (OP-1 is 2367:0002, OP-Z 2367:000c), from the USB ID Repository
 * (http://www.linux-usb.org/usb.ids). The product id in update mode ("OP-Z Boot") is not documented, so only the
 * vendor id is matched; with no match or more than one, --port is required.
 */
export const TE_USB_VENDOR_ID = 0x2367;
export const BAUD_RATE = 115200;

export interface PortInfo {
  path: string;
  vendorId?: string;
  productId?: string;
  manufacturer?: string;
}

async function listPorts(): Promise<PortInfo[]> {
  const { SerialPort } = await import("serialport");
  return SerialPort.list();
}

/** On macOS, the callout device (/dev/cu.*) rather than the dial-in one (/dev/tty.*), as op-free uses. */
function calloutPath(path: string): string {
  if (process.platform !== "darwin" || !path.startsWith("/dev/tty.")) return path;
  const cu = `/dev/cu.${path.slice("/dev/tty.".length)}`;
  return existsSync(cu) ? cu : path;
}

/** The one serial port with teenage engineering's USB vendor id; otherwise an error asking for --port. */
export async function findOpzPort(list: () => Promise<PortInfo[]> = listPorts): Promise<string> {
  const ports = await list();
  const te = ports.filter((p) => p.vendorId !== undefined && Number.parseInt(p.vendorId, 16) === TE_USB_VENDOR_ID);
  if (te.length === 1) return calloutPath(te[0].path);
  if (te.length === 0) {
    throw new FirmwareError(
      "no serial port with teenage engineering's USB vendor id (2367): switch the OP-Z on while holding SCREEN " +
        "(update mode), or pass --port",
    );
  }
  throw new FirmwareError(
    `${te.length} serial ports with teenage engineering's USB vendor id (${te.map((p) => p.path).join(", ")}): ` +
      "pass --port",
  );
}

/** The settings every port is opened with. */
export interface PortSettings {
  path: string;
  baudRate: number;
  dataBits: 8;
  stopBits: 1;
  parity: "none";
  rtscts: false;
  xon: false;
  xoff: false;
  autoOpen: false;
}

/** What openSerialLink uses of a `serialport` SerialPort (its SerialPortMock in tests). */
export interface PortLike {
  readonly isOpen: boolean;
  open(callback: (e: Error | null) => void): void;
  write(data: Buffer, callback: (e: Error | null | undefined) => void): boolean;
  drain(callback: (e: Error | null) => void): void;
  flush(callback: (e: Error | null) => void): void;
  close(callback: (e: Error | null) => void): void;
  on(event: "data", listener: (data: Buffer) => void): unknown;
  on(event: "error", listener: (e: Error) => void): unknown;
}

export type PortFactory = (settings: PortSettings) => PortLike | Promise<PortLike>;

async function serialPort(settings: PortSettings): Promise<PortLike> {
  const { SerialPort } = await import("serialport");
  return new SerialPort(settings);
}

export async function openSerialLink(path: string, makePort: PortFactory = serialPort): Promise<SerialLink> {
  const port = await makePort({
    path,
    baudRate: BAUD_RATE,
    dataBits: 8,
    stopBits: 1,
    parity: "none",
    rtscts: false,
    xon: false,
    xoff: false,
    autoOpen: false,
  });
  await new Promise<void>((done, fail) => port.open((e) => (e ? fail(e) : done())));

  const chunks: Buffer[] = [];
  let wake: (() => void) | null = null;
  let failure: Error | null = null;
  port.on("data", (data: Buffer) => {
    chunks.push(data);
    wake?.();
  });
  port.on("error", (e: Error) => {
    failure = e;
    wake?.();
  });
  const check = () => {
    if (failure) throw new FirmwareError(`serial port: ${failure.message}`);
  };

  return {
    async write(data) {
      check();
      await new Promise<void>((done, fail) => port.write(Buffer.from(data), (e) => (e ? fail(e) : done())));
      await new Promise<void>((done, fail) => port.drain((e) => (e ? fail(e) : done())));
    },
    async read(maxWaitMs) {
      check();
      if (chunks.length === 0) {
        await new Promise<void>((done) => {
          const timer = setTimeout(() => {
            wake = null;
            done();
          }, maxWaitMs);
          wake = () => {
            clearTimeout(timer);
            wake = null;
            done();
          };
        });
      }
      check();
      const out = Buffer.concat(chunks.splice(0));
      return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
    },
    async discardInput() {
      await new Promise<void>((done, fail) => port.flush((e) => (e ? fail(e) : done())));
      chunks.length = 0;
    },
    async close() {
      if (port.isOpen) await new Promise<void>((done) => port.close(() => done()));
    },
  };
}
