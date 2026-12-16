/**
 * MIDI over Bluetooth LE (the BLE-MIDI GATT service): packet encoding and decoding, and a Transport over one
 * characteristic. No Bluetooth API here: the caller writes packets and feeds the notifications (Web Bluetooth in the
 * app).
 *
 * What the OP-Z expects (firmware 1.2.45, `command_handler_ble.cpp`): the radio hands SysEx to the OS in chunks; the OS
 * appends them and, when a chunk ends with `F7`, drops the byte before it (the timestamp) [code `0x801308d4`]. So every
 * SysEx starts its own packet, `timestamp F7` stay together and nothing follows them in that packet. The OP-Z sends each
 * message as `header timestamp message` with no timestamp before its `F7` [code `0x801300bc`].
 */

import { EMPTY } from "./bytes.ts";
import { MessageQueue, type Transport } from "./transport.ts";

export const BLE_MIDI_SERVICE = "03b80e5a-ede8-4b33-a751-6ce34ec4c700";
export const BLE_MIDI_CHARACTERISTIC = "7772e5db-3868-4112-a1a9-f2669d106bf3";
/** A write every central and peripheral takes: the default ATT MTU (23) less the 3-byte ATT header. */
export const BLE_MIDI_DEFAULT_PACKET = 20;
/** The largest write: TE's own app writes the OP-Z packets of up to 240 bytes (Android app 1.3.3). */
export const BLE_MIDI_MAX_PACKET = 240;

/** One SysEx message (`F0 … F7`) as BLE-MIDI packets of at most `maxPacket` bytes. `timeMs` sets the timestamps. */
export function encodeBleMidiSysex(message: Uint8Array, maxPacket = BLE_MIDI_DEFAULT_PACKET, timeMs = 0): Uint8Array[] {
  const last = message.length - 1;
  if (message.length < 2 || message[0] !== 0xf0 || message[last] !== 0xf7) {
    throw new RangeError("only SysEx messages (F0 … F7) go over this link");
  }
  if (!Number.isInteger(maxPacket) || maxPacket < 5) throw new RangeError("a BLE-MIDI packet holds at least 5 bytes");
  const time = Math.floor(timeMs) & 0x1fff;
  const header = 0x80 | (time >> 7);
  const stamp = 0x80 | (time & 0x7f);
  const packets: Uint8Array[] = [];
  let packet = new Uint8Array(maxPacket);
  packet.set([header, stamp, 0xf0]);
  let n = 3;
  for (let i = 1; i < last; i++) {
    const b = message[i];
    if (b > 0x7f) throw new RangeError("SysEx data bytes are 7-bit");
    if (n === maxPacket) {
      packets.push(packet);
      packet = new Uint8Array(maxPacket);
      packet[0] = header;
      n = 1;
    }
    packet[n++] = b;
  }
  if (n + 2 > maxPacket) {
    packets.push(packet.subarray(0, n));
    packet = new Uint8Array(3);
    packet[0] = header;
    n = 1;
  }
  packet[n++] = stamp;
  packet[n++] = 0xf7;
  packets.push(packet.subarray(0, n));
  return packets;
}

/**
 * BLE-MIDI packets back to a raw MIDI byte stream for `SysexStreamParser`: headers and timestamps removed.
 *
 * Every status byte should follow a timestamp, so the bytes ≥ 0x80 between data bytes pair up as (timestamp, status).
 * An odd run starts with a bare status: the `F7` the OP-Z sends without a timestamp. Timestamps before running-status
 * data come out as stray status bytes outside SysEx, which the SysEx parser ignores.
 */
export class BleMidiDecoder {
  feed(packet: Uint8Array): Uint8Array {
    if (packet.length < 2 || (packet[0] & 0xc0) !== 0x80) return EMPTY;
    const out = new Uint8Array(packet.length);
    let n = 0;
    let i = 1;
    while (i < packet.length) {
      if (packet[i] < 0x80) {
        out[n++] = packet[i++];
        continue;
      }
      let end = i;
      while (end < packet.length && packet[end] >= 0x80) end++;
      if ((end - i) % 2 === 1) out[n++] = packet[i++];
      for (; i < end; i += 2) out[n++] = packet[i + 1];
    }
    return out.subarray(0, n);
  }
}

/**
 * The channel messages in BLE-MIDI packets (notes, CCs: what isn't SysEx), each with its status byte, for listeners
 * the SysEx transport ignores. Timestamp-aware: a byte ≥ 0x80 before another is a timestamp then a status, one before
 * a data byte a timestamp before running-status data. Real-time and system bytes, and SysEx, are skipped.
 */
export class BleMidiChannelParser {
  private status = 0;
  private data: number[] = [];
  private sysex = false;

  feed(packet: Uint8Array): Uint8Array[] {
    const out: Uint8Array[] = [];
    if (packet.length < 2 || (packet[0]! & 0xc0) !== 0x80) return out;
    for (let i = 1; i < packet.length; i++) {
      const b = packet[i]!;
      if (b >= 0x80) {
        const next = packet[i + 1];
        // a timestamp: the status follows it, or running-status data does
        if (next === undefined || next < 0x80) continue;
        i += 1;
        this.onStatus(next);
        continue;
      }
      if (this.sysex || this.status === 0) continue;
      this.data.push(b);
      if (this.data.length === dataLength(this.status)) {
        out.push(Uint8Array.of(this.status, ...this.data));
        this.data = [];
      }
    }
    return out;
  }

  private onStatus(b: number): void {
    if (b === 0xf0) {
      this.sysex = true;
      return;
    }
    if (b === 0xf7) {
      this.sysex = false;
      return;
    }
    if (b >= 0xf8) return;
    this.sysex = false;
    this.status = b < 0xf0 ? b : 0;
    this.data = [];
  }
}

/** Data bytes a channel message takes. */
function dataLength(status: number): number {
  const kind = status & 0xf0;
  return kind === 0xc0 || kind === 0xd0 ? 1 : 2;
}

export interface BleMidiTransportOptions {
  /** Write one packet (a GATT write without response); resolves once the stack took it. */
  write(packet: Uint8Array): Promise<void>;
  /** Largest packet the platform says the link takes (default 20); `setMaxPacket()` updates it. */
  maxPacket?: number;
  /** Never write packets larger than this (default 240). */
  packetCap?: number;
  /** Called once when a write fails; the transport is closed by then. */
  onError?(error: unknown): void;
  /** Called when the write size changes (a larger notification came, or the platform said so). */
  onPacketSize?(size: number): void;
  /** Milliseconds for the packet timestamps (default `performance.now()`). */
  now?(): number;
}

/**
 * A Transport over one BLE-MIDI characteristic. `send()` queues the message's packets and writes them one at a time;
 * `pendingBytes` tells the file service how far the link is behind. Feed every notification to `feed()`.
 *
 * Packet size: the ATT MTU is one value for both directions, so a notification of n bytes proves writes of n bytes
 * fit. Browsers did not say the MTU before `BluetoothRemoteGATTServer.maxWriteWithoutResponseSize` (Chrome 160): the
 * writes start at 20 bytes and grow to the largest notification seen (the OP-Z's first file part), at most 240.
 */
export class BleMidiTransport implements Transport {
  private readonly queue: MessageQueue;
  private readonly decoder = new BleMidiDecoder();
  private readonly write: (packet: Uint8Array) => Promise<void>;
  private readonly onError?: (error: unknown) => void;
  private readonly onPacketSize?: (size: number) => void;
  private readonly now: () => number;
  private readonly cap: number;
  private platformPacket: number;
  private largestNotification = 0;
  private readonly packets: Uint8Array[] = [];
  private queuedBytes = 0;
  private writing = false;

  constructor(options: BleMidiTransportOptions) {
    this.write = options.write;
    this.platformPacket = options.maxPacket ?? BLE_MIDI_DEFAULT_PACKET;
    this.cap = options.packetCap ?? BLE_MIDI_MAX_PACKET;
    this.onError = options.onError;
    this.onPacketSize = options.onPacketSize;
    this.now = options.now ?? (() => performance.now());
    for (const n of [this.platformPacket, this.cap]) {
      if (!Number.isInteger(n) || n < 5) throw new RangeError("a BLE-MIDI packet holds at least 5 bytes");
    }
    this.queue = new MessageQueue((message) => this.enqueue(message));
  }

  get isClosed(): boolean {
    return this.queue.isClosed;
  }

  /** The size of the packets written now. */
  get maxPacket(): number {
    return Math.max(5, Math.min(this.cap, Math.max(this.platformPacket, this.largestNotification)));
  }

  /** The largest write the platform reports for this connection (Web Bluetooth's `maxWriteWithoutResponseSize`). */
  setMaxPacket(size: number): void {
    if (!Number.isFinite(size) || size < 5) return;
    this.resize(() => {
      this.platformPacket = Math.floor(size);
    });
  }

  private resize(change: () => void): void {
    const before = this.maxPacket;
    change();
    if (this.maxPacket !== before) this.onPacketSize?.(this.maxPacket);
  }

  /** Packet bytes queued and not yet written. */
  get pendingBytes(): number {
    return this.queuedBytes;
  }

  send(message: Uint8Array): void {
    this.queue.send(message);
  }

  /** One notification from the characteristic (not a read: a long read can exceed the MTU). */
  feed(packet: Uint8Array): void {
    if (packet.length > this.largestNotification) {
      this.resize(() => {
        this.largestNotification = packet.length;
      });
    }
    this.queue.feed(this.decoder.feed(packet));
  }

  receive(timeoutMs: number): Promise<Uint8Array | null> {
    return this.queue.receive(timeoutMs);
  }

  close(): void {
    this.queue.close();
    this.packets.length = 0;
    this.queuedBytes = 0;
  }

  private enqueue(message: Uint8Array): void {
    for (const packet of encodeBleMidiSysex(message, this.maxPacket, this.now())) {
      this.packets.push(packet);
      this.queuedBytes += packet.length;
    }
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.writing) return;
    this.writing = true;
    try {
      while (this.packets.length > 0) {
        const packet = this.packets[0];
        await this.write(packet);
        if (this.isClosed) return;
        this.packets.shift();
        this.queuedBytes -= packet.length;
      }
    } catch (e) {
      if (this.isClosed) return;
      this.close();
      this.onError?.(e);
    } finally {
      this.writing = false;
    }
  }
}
