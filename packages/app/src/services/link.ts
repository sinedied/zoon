/** An open connection to an OP-Z, whatever carries it (USB MIDI, Bluetooth MIDI). */

import type { Transport } from "@zoon/core";

export interface DeviceLink {
  transport: Transport;
  name: string;
  close(): void;
  /** Called once when the link goes away (cable pulled, out of range, device switched off). */
  onLost(listener: () => void): void;
}
