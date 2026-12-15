/**
 * The OP-Z from the dev CLI: its USB-MIDI ports (`@julusian/midi`) as a raw transport (opz live splits it between
 * StateSync and the file service) or wrapped as an `Opz` from `@zoon/core`, which only sends the whitelisted SysEx
 * and text commands.
 */

import { MessageQueue, Opz } from "@zoon/core";
import { midiModule, pickPort } from "../ab/devices.ts";

export interface RawLink {
  /** The OP-Z's ports as one transport (incoming SysEx queued). */
  transport: MessageQueue;
  inPort: string;
  outPort: string;
  /** Closes both ports. */
  close(): void;
}

/** Opens the MIDI ports whose names contain `match` (default "OP-Z") as a raw transport. */
export async function openMidiLink(match: string | undefined): Promise<RawLink> {
  const { Input, Output } = await midiModule();
  const out = new Output();
  const inp = new Input();
  const outNames = Array.from({ length: out.getPortCount() }, (_, i) => out.getPortName(i));
  const inNames = Array.from({ length: inp.getPortCount() }, (_, i) => inp.getPortName(i));
  const o = pickPort(outNames, match);
  const i = pickPort(inNames, match);
  const transport = new MessageQueue((m) => out.sendMessage(Array.from(m)));
  inp.ignoreTypes(false, true, true);
  inp.on("message", (_dt, bytes) => transport.feed(Uint8Array.from(bytes)));
  inp.openPort(i);
  out.openPort(o);
  return {
    transport,
    inPort: inNames[i]!,
    outPort: outNames[o]!,
    close() {
      transport.close();
      inp.closePort();
      out.closePort();
    },
  };
}

export interface OpzLink {
  opz: Opz;
  inPort: string;
  outPort: string;
  /** Ends the session and closes both ports. */
  close(): Promise<void>;
}

/** Opens the MIDI ports whose names contain `match` (default "OP-Z") as an `Opz`. */
export async function openOpz(match: string | undefined, log: (line: string) => void): Promise<OpzLink> {
  const link = await openMidiLink(match);
  const opz = new Opz(link.transport, { log });
  return {
    opz,
    inPort: link.inPort,
    outPort: link.outPort,
    async close() {
      await opz.close().catch(() => {});
      link.close();
    },
  };
}
