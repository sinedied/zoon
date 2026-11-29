/**
 * The real serial link (the `serialport` package, loaded only when a port is opened) and OP-Z port discovery.
 * Update-console serial settings: 115200 baud, 8N1, no flow control.
 */

import { existsSync } from "node:fs";
import { midiModule } from "../ab/devices.ts";
import type { SerialLink } from "./device.ts";
import { FirmwareError } from "./errors.ts";

/**
 * teenage engineering's USB vendor id (OP-1 is 2367:0002, OP-Z 2367:000c), from the USB ID Repository
 * (http://www.linux-usb.org/usb.ids). The product id in update mode ("OP-Z Boot") is not documented, so only the
 * vendor id is matched; with no match or more than one, --port is required.
 */
export const TE_USB_VENDOR_ID = 0x2367;
/**
 * The OP-Z's product id while its OS runs (normal mode): one composite device with USB audio, USB-MIDI and a serial
 * port the OS streams its log to (`opz log`) [code: the OS's device record at 0x11904e0c]. The update mode's id is not
 * known, so it may be the same: the update console is recognised by the absence of the OS's MIDI ports instead.
 */
export const OPZ_NORMAL_PRODUCT_ID = 0x000c;
export const BAUD_RATE = 115200;

export interface PortInfo {
  path: string;
  vendorId?: string;
  productId?: string;
  manufacturer?: string;
}

export async function listPorts(): Promise<PortInfo[]> {
  const { SerialPort } = await import("serialport");
  return SerialPort.list();
}

/** The names of the MIDI inputs and outputs; empty when MIDI is unavailable. Opens no port. */
export async function midiPortNames(): Promise<string[]> {
  try {
    const { Input, Output } = await midiModule();
    const names: string[] = [];
    for (const port of [new Input(), new Output()]) {
      for (let i = 0; i < port.getPortCount(); i++) names.push(port.getPortName(i));
      port.closePort();
    }
    return names;
  } catch {
    return [];
  }
}

export function isTePort(p: PortInfo): boolean {
  return p.vendorId !== undefined && Number.parseInt(p.vendorId, 16) === TE_USB_VENDOR_ID;
}

export function hasProductId(p: PortInfo, id: number): boolean {
  return p.productId !== undefined && Number.parseInt(p.productId, 16) === id;
}

/** On macOS, the callout device (/dev/cu.*) rather than the dial-in one (/dev/tty.*). */
export function calloutPath(path: string): string {
  if (process.platform !== "darwin" || !path.startsWith("/dev/tty.")) return path;
  const cu = `/dev/cu.${path.slice("/dev/tty.".length)}`;
  return existsSync(cu) ? cu : path;
}

/** A port's name without the macOS /dev/cu. or /dev/tty. prefix, so both spellings match. */
function portKey(path: string): string {
  return path.replace(/^\/dev\/(?:cu|tty)\./, "");
}

/**
 * Why the update-console frames must not go to `path`, or null. A teenage engineering port with the normal-mode
 * product id while an OP-Z MIDI port is present is the OS's log port: the OS runs USB-MIDI, the bootloader doesn't.
 */
export function normalModeProblem(
  path: string,
  ports: readonly PortInfo[],
  midiNames: readonly string[],
): string | null {
  const port = ports.find((p) => portKey(p.path) === portKey(path));
  if (!port || !isTePort(port) || !hasProductId(port, OPZ_NORMAL_PRODUCT_ID)) return null;
  if (!midiNames.some((n) => n.toLowerCase().includes("op-z"))) return null;
  return (
    `${path} is the OP-Z in normal mode (USB 2367:000c with its MIDI ports): its OS streams its log there ` +
    "(opz log reads it). opz firmware talks only to the update-mode console: switch the OP-Z off, then on while " +
    "holding SCREEN"
  );
}

/** Refuses a port that normalModeProblem() recognises as the OS's (normal mode). */
export async function checkConsolePort(
  path: string,
  list: () => Promise<PortInfo[]> = listPorts,
  midi: () => Promise<string[]> = midiPortNames,
): Promise<void> {
  const problem = normalModeProblem(path, await list(), await midi());
  if (problem) throw new FirmwareError(problem);
}

/** The one serial port with teenage engineering's USB vendor id; otherwise an error asking for --port. */
export async function findOpzPort(list: () => Promise<PortInfo[]> = listPorts): Promise<string> {
  const ports = await list();
  const te = ports.filter(isTePort);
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
