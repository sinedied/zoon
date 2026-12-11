/**
 * The OP-Z bootloader's update-mode serial console (hold SCREEN at power-on).
 *
 * SAFETY: the console is a root shell. Type 0x15 formats the NAND on its header alone; 0x11, 0x29 and 0x37 write,
 * delete or rename files; 0x10 and 0x14 write SPI flash; 0x23 installs firmware; 0x31 runs code. This module can
 * only encode the seven read-only types below, with fixed payloads:
 *
 *   C0 01 00 00000000              ping                    → reply 0x01
 *   C0 01 02 00000000              version text            → reply 0x03
 *   C0 01 35 00000000              version text            → reply 0x36
 *   C0 01 07 00000000              serial number, hw rev.  → reply 0x08
 *   C0 01 27 00000000              yaffs2 statistics       → reply 0x28 (text)
 *   C0 01 21 00000001 02           file listing, sizes     → reply 0x22 (text); bit 0 (CRC every file) never set
 *   C0 01 19 <len> <name> 00       read /yaffs2/<name>     → reply 0x20 (the file); no reply if it is missing
 *
 * Everything after C0 is escaped (C0 and 7D become 7D, byte ^ 0x20). ConsoleDevice.send() refuses any byte string
 * that is not one of the frames precomputed here (plus, for one run over the device's own listing, as
 * `opz firmware read --experimental-all` and the recovery page's full dump make, the read frames of the names in it).
 * Replies are C0 1E <type + 1> <u32 BE length> <payload>, header and payload escaped; log lines arrive in between as
 * type 0x04 frames. Shared by the dev CLI (`opz firmware`) and the app's recovery page: one whitelist for both.
 */

import { RefusedError } from "./errors.ts";

export const START = 0xc0;
export const ESCAPE = 0x7d;
export const ESCAPE_XOR = 0x20;
/** Routing to the OP-Z: low nibble 1 = the Blackfin console. */
export const ROUTING_HOST = 0x01;
/** Routing of the OP-Z's replies. */
export const ROUTING_DEVICE = 0x1e;

export const TYPE_PING = 0x00;
export const TYPE_LOG = 0x04;
export const TYPE_READ_FILE = 0x19;
export const TYPE_LIST = 0x21;
export const TYPE_STATS = 0x27;
/** The bootloader's identity, read-only [code]: two version texts, the serial number and hardware revision. */
export const TYPE_VERSION = 0x02;
export const TYPE_VERSION_2 = 0x35;
export const TYPE_SERIAL = 0x07;
export const ALLOWED_TYPES: readonly number[] = Object.freeze([
  TYPE_PING,
  TYPE_VERSION,
  TYPE_SERIAL,
  TYPE_READ_FILE,
  TYPE_LIST,
  TYPE_STATS,
  TYPE_VERSION_2,
]);
export const REPLY_TYPE: Readonly<Record<number, number>> = Object.freeze({
  [TYPE_PING]: 0x01,
  [TYPE_VERSION]: 0x03,
  [TYPE_SERIAL]: 0x08,
  [TYPE_READ_FILE]: 0x20,
  [TYPE_LIST]: 0x22,
  [TYPE_STATS]: 0x28,
  [TYPE_VERSION_2]: 0x36,
});
/** 0x21's argument: bit 1 = sizes. Bit 0 (CRC of every file, which reads the whole NAND) is never sent. */
export const LIST_ARG_SIZES = 0x02;
/** The files `opz firmware read` can name. */
export const READ_NAMES = Object.freeze(["os.crc32", "os.ldr"] as const);
export type ReadName = (typeof READ_NAMES)[number];

/**
 * The longest name a 0x19 frame may carry. The bootloader copies the name byte by byte, with no length check, into
 * a 64-byte field (0x82852e74; the next name field starts at 0x82852eb4), so a name over 63 bytes overruns the
 * fields after it (SPI offset and length, the argument byte, the upload counter) [update-console.md §2]; the path it
 * then builds ("/yaffs2/" + name) has 256 bytes. `MAX_NAME` keeps names to 48 bytes, 15 under the overrun, as a
 * margin on a boundary read from disassembly rather than tested. 48 covers every name of the researched unit's 1.2.45
 * listing (up to 46 bytes, in system/content/) but the keyboard firmware under last_upgrade/ (70 bytes, also in the
 * update package).
 */
export const MAX_NAME = 48;

/** Characters a 0x19 name may use: printable ASCII without 0x7D (the escape byte), ':', '\\', '%', '*', '?', … */
const NAME_CHARS = /^[A-Za-z0-9 ._+,#()&'=@!~[\]/-]+$/;

/** Why `name` may not be read with 0x19, or null when it may. */
export function checkReadName(name: string): string | null {
  if (name.length === 0) return "empty name";
  if (!/^[ -~]+$/.test(name)) return "not printable ASCII";
  if (name.length > MAX_NAME) return `longer than ${MAX_NAME} bytes`;
  if (!NAME_CHARS.test(name)) return "a character outside A-Z a-z 0-9 space . _ + , # ( ) & ' = @ ! ~ [ ] / -";
  if (name.startsWith("/")) return "starts with /";
  if (name.includes("..")) return "contains ..";
  for (const segment of name.split("/")) {
    if (segment === "") return "an empty path segment";
    if (segment === ".") return "a '.' path segment";
    if (segment.startsWith(" ") || segment.endsWith(" ") || segment.endsWith(".")) {
      return "a path segment starts or ends with a space, or ends with a dot";
    }
  }
  return null;
}

function isAllowedType(type: number): boolean {
  return ALLOWED_TYPES.includes(type);
}

function typeHex(type: number): string {
  return `0x${(type & 0xff).toString(16).padStart(2, "0")}`;
}

export function escapeBytes(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (const b of data) {
    if (b === START || b === ESCAPE) out.push(ESCAPE, b ^ ESCAPE_XOR);
    else out.push(b);
  }
  return Uint8Array.from(out);
}

/** C0, then routing 01, type, u32 BE length and payload, all escaped. Refuses every type and payload but ours. */
export function encode(type: number, payload: Uint8Array = new Uint8Array(0)): Uint8Array {
  if (!Number.isInteger(type) || !isAllowedType(type)) {
    throw new RefusedError(`type ${typeHex(type)} is not one of ${ALLOWED_TYPES.map(typeHex).join(" ")}`);
  }
  if (type === TYPE_READ_FILE) {
    if (payload.length < 2 || payload.length > MAX_NAME + 1 || payload[payload.length - 1] !== 0) {
      throw new RefusedError(`0x19 takes a name of 1 to ${MAX_NAME} bytes ending in a zero byte`);
    }
    const name = String.fromCharCode(...payload.subarray(0, -1));
    const why = checkReadName(name);
    if (why) throw new RefusedError(`0x19 name refused: ${why}`);
  } else if (type === TYPE_LIST) {
    if (payload.length !== 1 || payload[0] !== LIST_ARG_SIZES) {
      throw new RefusedError(`0x21 takes the one argument byte 0x02`);
    }
  } else if (payload.length !== 0) {
    throw new RefusedError(`type ${typeHex(type)} takes no payload`);
  }
  const body = new Uint8Array(6 + payload.length);
  body[0] = ROUTING_HOST;
  body[1] = type;
  new DataView(body.buffer).setUint32(2, payload.length, false);
  body.set(payload, 6);
  const escaped = escapeBytes(body);
  const frame = new Uint8Array(1 + escaped.length);
  frame[0] = START;
  frame.set(escaped, 1);
  return frame;
}

/** The 0x19 frame reading /yaffs2/<name>; refuses any name checkReadName refuses. */
export function readFrame(name: string): Uint8Array {
  const why = checkReadName(name);
  if (why) throw new RefusedError(`0x19 name refused: ${why}`);
  const payload = new Uint8Array(name.length + 1);
  for (let i = 0; i < name.length; i++) payload[i] = name.charCodeAt(i);
  return encode(TYPE_READ_FILE, payload);
}

/** A frame as the whitelist stores it (strings cannot be changed after the check, unlike a Uint8Array). */
export function frameKey(frame: Uint8Array): string {
  return Array.from(frame, (b) => b.toString(16).padStart(2, "0")).join(" ");
}

export const PING = encode(TYPE_PING);
export const STATS = encode(TYPE_STATS);
export const LIST = encode(TYPE_LIST, Uint8Array.of(LIST_ARG_SIZES));

/** The bootloader's identity, as `opz firmware info` and the full dump read it. */
export const INFO = Object.freeze([
  { name: "version", type: TYPE_VERSION, frame: encode(TYPE_VERSION) },
  { name: "version-2", type: TYPE_VERSION_2, frame: encode(TYPE_VERSION_2) },
  { name: "serial", type: TYPE_SERIAL, frame: encode(TYPE_SERIAL) },
] as const);
export type InfoName = (typeof INFO)[number]["name"];
export const READ: Readonly<Record<ReadName, Uint8Array>> = Object.freeze({
  "os.crc32": readFrame("os.crc32"),
  "os.ldr": readFrame("os.ldr"),
});

/** Every frame the console tools can send outside a listed-files run, with a label. */
export const FRAMES: ReadonlyArray<readonly [string, Uint8Array]> = Object.freeze([
  ["ping", PING],
  ["stats", STATS],
  ["list", LIST],
  ...INFO.map((i) => [i.name, i.frame] as const),
  ["read os.crc32", READ["os.crc32"]],
  ["read os.ldr", READ["os.ldr"]],
] as const);

const BASE_ALLOWED: ReadonlySet<string> = new Set(FRAMES.map(([, frame]) => frameKey(frame)));

/** A fresh copy of the precomputed whitelist (the frames above). */
export function baseAllowedFrames(): Set<string> {
  return new Set(BASE_ALLOWED);
}

export interface Frame {
  routing: number;
  type: number;
  payload: Uint8Array;
}

/** A frame announcing more than this is treated as line noise and dropped (os.ldr is 828,136 bytes). */
export const MAX_REPLY = 64 * 1024 * 1024;

/** Splits the device's byte stream into frames; un-escapes header and payload. A C0 always starts a new frame. */
export class FrameReader {
  #frames: Frame[] = [];
  #inFrame = false;
  #escaped = false;
  #header = new Uint8Array(6);
  #headerLength = 0;
  #payload = new Uint8Array(0);
  #got = 0;

  feed(data: Uint8Array): void {
    for (let b of data) {
      if (b === START) {
        this.#inFrame = true;
        this.#escaped = false;
        this.#headerLength = 0;
        this.#got = 0;
        continue;
      }
      if (!this.#inFrame) continue;
      if (this.#escaped) {
        b ^= ESCAPE_XOR;
        this.#escaped = false;
      } else if (b === ESCAPE) {
        this.#escaped = true;
        continue;
      }
      if (this.#headerLength < 6) {
        this.#header[this.#headerLength++] = b;
        if (this.#headerLength === 6) {
          const length = new DataView(this.#header.buffer).getUint32(2, false);
          if (length > MAX_REPLY) {
            this.#inFrame = false;
            continue;
          }
          this.#payload = new Uint8Array(length);
          if (length === 0) this.#complete();
        }
        continue;
      }
      this.#payload[this.#got++] = b;
      if (this.#got === this.#payload.length) this.#complete();
    }
  }

  #complete(): void {
    this.#frames.push({ routing: this.#header[0], type: this.#header[1], payload: this.#payload });
    this.#inFrame = false;
  }

  /** The frame still arriving: its type, announced length and bytes so far; or null. */
  pending(): { type: number; length: number; got: number } | null {
    if (!this.#inFrame || this.#headerLength < 6) return null;
    return { type: this.#header[1], length: this.#payload.length, got: this.#got };
  }

  take(): Frame[] {
    const frames = this.#frames;
    this.#frames = [];
    return frames;
  }
}
