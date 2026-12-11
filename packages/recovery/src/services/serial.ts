/**
 * The update-mode console over Web Serial: the OP-Z's port picked in the browser's chooser (teenage engineering's
 * USB vendor id, the OP-Z's product id), 115200 8N1. Implements core's SerialLink, so every byte still goes through
 * ConsoleDevice's whitelist.
 */

import type { SerialLink } from "@zoon/core/firmware/device.ts";
import { FirmwareError } from "@zoon/core/firmware/errors.ts";

/** teenage engineering's USB vendor id and the OP-Z's product id, the same in update mode and while its OS runs. */
export const OPZ_USB = Object.freeze({ usbVendorId: 0x2367, usbProductId: 0x000c });

/**
 * Chrome's read buffer for the port (its default is 255 bytes). The bootloader streams a file at full USB speed and
 * Chrome stops draining the port while its buffer is full, so a small buffer and a busy page lose bytes in the OS's
 * serial queue (os.ldr came 538 bytes short every time). 16 MiB is the most Chrome allows.
 */
export const READ_BUFFER = 16 * 1024 * 1024;

function concat(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** A SerialLink over an opened port's streams: a pump keeps reading into a queue that read() hands out. */
export function streamLink(port: Pick<SerialPort, "readable" | "writable" | "close">): SerialLink {
  if (!port.readable || !port.writable) throw new FirmwareError("the port is not open");
  const reader = port.readable.getReader();
  const writer = port.writable.getWriter();
  const chunks: Uint8Array[] = [];
  let wake = null as (() => void) | null;
  let failure = null as Error | null;
  let closed = false;

  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value?.length) chunks.push(value);
        wake?.();
      }
    } catch (e) {
      if (!closed) failure = e instanceof Error ? e : new Error(String(e));
    }
    wake?.();
  })();

  const check = () => {
    if (failure) throw new FirmwareError(`the serial port stopped: ${failure.message}`);
  };

  return {
    async write(data) {
      check();
      await writer.write(Uint8Array.from(data));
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
      return concat(chunks.splice(0));
    },
    async discardInput() {
      chunks.length = 0;
    },
    async close() {
      if (closed) return;
      closed = true;
      await reader.cancel().catch(() => {});
      reader.releaseLock();
      await writer.close().catch(() => {});
      writer.releaseLock();
      await port.close().catch(() => {});
    },
  };
}

/** Asks for the OP-Z's port (the browser's chooser, filtered to it); null when the chooser was closed. */
export async function requestOpzPort(): Promise<SerialPort | null> {
  if (!navigator.serial) throw new FirmwareError("this browser has no Web Serial");
  try {
    return await navigator.serial.requestPort({ filters: [OPZ_USB] });
  } catch (e) {
    if (e instanceof DOMException && e.name === "NotFoundError") return null;
    throw e;
  }
}

/** Opens `port` as the console's link. */
export async function openLink(port: SerialPort): Promise<SerialLink> {
  try {
    await port.open({
      baudRate: 115200,
      dataBits: 8,
      stopBits: 1,
      parity: "none",
      flowControl: "none",
      bufferSize: READ_BUFFER,
    });
  } catch (e) {
    // Chrome says NetworkError ("Failed to open serial port") when another program holds it
    if (!(e instanceof DOMException) || e.name !== "NetworkError") throw e;
    throw new FirmwareError("The port is busy: close the OP-Z app and any other serial tool, then try again.");
  }
  return streamLink(port);
}
