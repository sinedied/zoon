/**
 * The OP-Z's file service from the dev CLI: its USB-MIDI ports (`@julusian/midi`) wrapped as an `Opz` from
 * `@zoon/core`, which only sends the whitelisted SysEx and text commands.
 */

import { MessageQueue, Opz } from "@zoon/core";
import { midiModule, pickPort } from "../ab/devices.ts";

export interface OpzLink {
  opz: Opz;
  inPort: string;
  outPort: string;
  /** Ends the session and closes both ports. */
  close(): Promise<void>;
}

/** Opens the MIDI ports whose names contain `match` (default "OP-Z") as an `Opz`. */
export async function openOpz(match: string | undefined, log: (line: string) => void): Promise<OpzLink> {
  const { Input, Output } = await midiModule();
  const out = new Output();
  const inp = new Input();
  const outNames = Array.from({ length: out.getPortCount() }, (_, i) => out.getPortName(i));
  const inNames = Array.from({ length: inp.getPortCount() }, (_, i) => inp.getPortName(i));
  const o = pickPort(outNames, match);
  const i = pickPort(inNames, match);
  const queue = new MessageQueue((m) => out.sendMessage(Array.from(m)));
  inp.ignoreTypes(false, true, true);
  inp.on("message", (_dt, bytes) => queue.feed(Uint8Array.from(bytes)));
  inp.openPort(i);
  out.openPort(o);
  const opz = new Opz(queue, { log });
  return {
    opz,
    inPort: inNames[i]!,
    outPort: outNames[o]!,
    async close() {
      await opz.close().catch(() => {});
      inp.closePort();
      out.closePort();
    },
  };
}
