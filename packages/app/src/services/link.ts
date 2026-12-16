/** An open connection to an OP-Z, whatever carries it (USB MIDI, Bluetooth MIDI). */

import type { Transport } from "@zoon/core";

export interface DeviceLink {
  transport: Transport;
  name: string;
  close(): void;
  /** Called once when the link goes away (cable pulled, out of range, device switched off). */
  onLost(listener: () => void): void;
  /** Channel messages (notes, CCs) as they come, each with its status byte: what the transport, SysEx only, drops. */
  onMidi?(listener: (message: Uint8Array) => void): void;
}
