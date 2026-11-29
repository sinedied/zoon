/**
 * The OP-Z's log port (debug mode): found by its USB id, opened for reading only. A LogSource has no way to write: the
 * serialport object stays inside openLogSource and is never written to.
 */

import { FirmwareError } from "../firmware/errors.ts";
import {
  BAUD_RATE,
  calloutPath,
  hasProductId,
  isTePort,
  listPorts,
  OPZ_PRODUCT_ID,
  type PortInfo,
} from "../firmware/serial.ts";

export interface LogSource {
  /** The bytes received so far, waiting up to `maxWaitMs` for some; null once the port is gone. */
  read(maxWaitMs: number): Promise<Uint8Array | null>;
  close(): Promise<void>;
}

/** What openLogSource uses of a `serialport` SerialPort (its SerialPortMock in tests): no write. */
export interface ReadOnlyPort {
  readonly isOpen: boolean;
  open(callback: (e: Error | null) => void): void;
  close(callback: (e: Error | null) => void): void;
  on(event: "data", listener: (data: Buffer) => void): unknown;
  on(event: "error", listener: (e: Error) => void): unknown;
  on(event: "close", listener: () => void): unknown;
}

export interface ReadPortSettings {
  path: string;
  baudRate: number;
  autoOpen: false;
}

export type ReadPortFactory = (settings: ReadPortSettings) => ReadOnlyPort | Promise<ReadOnlyPort>;

async function serialPort(settings: ReadPortSettings): Promise<ReadOnlyPort> {
  const { SerialPort } = await import("serialport");
  return new SerialPort(settings);
}

/** The OP-Z serial ports (USB 2367:000c): its log port in debug mode, its update console in update mode. */
export function logPorts(ports: readonly PortInfo[]): PortInfo[] {
  return ports.filter((p) => isTePort(p) && hasProductId(p, OPZ_PRODUCT_ID));
}

/** The one OP-Z log port; null when there is none (yet); an error when there are several. */
export async function findLogPort(list: () => Promise<PortInfo[]> = listPorts): Promise<string | null> {
  const found = logPorts(await list());
  if (found.length === 1) return calloutPath(found[0]!.path);
  if (found.length === 0) return null;
  throw new FirmwareError(
    `${found.length} OP-Z serial ports (${found.map((p) => p.path).join(", ")}): pass --port to pick one`,
  );
}

/** Whether `path` is still listed (a port comes back under the same name after the OP-Z restarts). */
export async function portListed(path: string, list: () => Promise<PortInfo[]> = listPorts): Promise<boolean> {
  const key = (p: string) => p.replace(/^\/dev\/(?:cu|tty)\./, "");
  return (await list()).some((p) => key(p.path) === key(path));
}

export async function openLogSource(path: string, makePort: ReadPortFactory = serialPort): Promise<LogSource> {
  const port = await makePort({ path, baudRate: BAUD_RATE, autoOpen: false });
  await new Promise<void>((done, fail) => port.open((e) => (e ? fail(e) : done())));
  const chunks: Buffer[] = [];
  let gone = false;
  let wake: (() => void) | null = null;
  port.on("data", (data: Buffer) => {
    chunks.push(data);
    wake?.();
  });
  const end = () => {
    gone = true;
    wake?.();
  };
  port.on("error", end);
  port.on("close", end);
  return {
    async read(maxWaitMs) {
      if (chunks.length === 0 && !gone) {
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
      if (chunks.length > 0) {
        const out = Buffer.concat(chunks.splice(0));
        return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
      }
      return gone ? null : new Uint8Array(0);
    },
    async close() {
      if (port.isOpen) await new Promise<void>((done) => port.close(() => done()));
    },
  };
}
