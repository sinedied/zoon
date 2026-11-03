/**
 * teenage engineering SysEx framing: `F0 00 20 76 01 <id> <payload packed 7-bit> F7`, and a parser that reassembles
 * SysEx messages from a raw MIDI byte stream (BLE MIDI and byte bridges split them).
 */

import { concat, EMPTY, u16be } from "./bytes.ts";
import { OpzProtocolError } from "./errors.ts";

export const TE_HEADER: Uint8Array = Uint8Array.of(0xf0, 0x00, 0x20, 0x76, 0x01);

export interface Frame {
  id: number;
  payload: Uint8Array;
}

/** Pack 8-bit bytes into TE's 7-bit form: per 7 bytes, one byte of high bits (bit n = byte n) then the low 7 bits. */
export function pack7(source: Uint8Array): Uint8Array {
  const groups = Math.ceil(source.length / 7);
  const out = new Uint8Array(source.length + groups);
  let o = 0;
  for (let start = 0; start < source.length; start += 7) {
    const end = Math.min(start + 7, source.length);
    let mask = 0;
    for (let i = start; i < end; i++) mask |= ((source[i] >> 7) & 1) << (i - start);
    out[o++] = mask;
    for (let i = start; i < end; i++) out[o++] = source[i] & 0x7f;
  }
  return out;
}

/** Undo pack7. Throws on an 8-bit byte. */
export function unpack7(source: Uint8Array): Uint8Array {
  const groups = Math.ceil(source.length / 8);
  const out = new Uint8Array(Math.max(0, source.length - groups));
  let o = 0;
  for (let start = 0; start < source.length; start += 8) {
    const mask = source[start];
    if (mask > 0x7f) throw new OpzProtocolError("The OP-Z sent a damaged message (8-bit byte in SysEx data).");
    const end = Math.min(start + 8, source.length);
    for (let i = start + 1; i < end; i++) {
      const b = source[i];
      if (b > 0x7f) throw new OpzProtocolError("The OP-Z sent a damaged message (8-bit byte in SysEx data).");
      out[o++] = b | (((mask >> (i - start - 1)) & 1) << 7);
    }
  }
  return out;
}

/** One TE SysEx message with a packed payload. */
export function frame(id: number, payload: Uint8Array = EMPTY): Uint8Array {
  if (!Number.isInteger(id) || id < 0 || id > 0x7f) throw new RangeError("message id must be 0..127");
  return concat(TE_HEADER, Uint8Array.of(id), pack7(payload), Uint8Array.of(0xf7));
}

export function isTeFrame(data: Uint8Array): boolean {
  if (data.length < 7 || data[data.length - 1] !== 0xf7) return false;
  for (let i = 0; i < TE_HEADER.length; i++) if (data[i] !== TE_HEADER[i]) return false;
  return true;
}

/** Message id and unpacked payload. Throws OpzProtocolError if it is not a TE frame. */
export function decodeFrame(data: Uint8Array): Frame {
  if (!isTeFrame(data)) throw new OpzProtocolError("The OP-Z sent a message this app does not understand.");
  return { id: data[5], payload: unpack7(data.subarray(6, data.length - 1)) };
}

/** StateSync client hello (`$00`): client id (big-endian) and protocol version 6. Also the file service keep-alive. */
export function helloFrame(clientId: number, protocolVersion = 6): Uint8Array {
  return frame(0x00, concat(u16be(clientId), Uint8Array.of(protocolVersion)));
}

/**
 * Reassembles complete `F0 … F7` messages from raw MIDI bytes. Realtime bytes (F8–FF) inside a message are skipped,
 * a new F0 restarts the message, other bytes outside a message are ignored.
 */
export class SysexStreamParser {
  private buffer: number[] | null = null;
  private readonly maxLength: number;

  constructor(maxLength = 65536) {
    this.maxLength = maxLength;
  }

  feed(data: Uint8Array): Uint8Array[] {
    const out: Uint8Array[] = [];
    for (const byte of data) {
      if (byte >= 0xf8) continue;
      if (byte === 0xf0) {
        this.buffer = [byte];
        continue;
      }
      if (this.buffer === null) continue;
      if (byte >= 0x80 && byte !== 0xf7) {
        this.buffer = null; // a status byte ends an unterminated SysEx
        continue;
      }
      this.buffer.push(byte);
      if (byte === 0xf7) {
        out.push(Uint8Array.from(this.buffer));
        this.buffer = null;
      } else if (this.buffer.length > this.maxLength) {
        this.buffer = null;
      }
    }
    return out;
  }

  reset(): void {
    this.buffer = null;
  }
}
