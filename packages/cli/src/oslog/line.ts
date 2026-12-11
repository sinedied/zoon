/**
 * The OP-Z OS's live log. In debug mode (the hidden text command `enable-debug`) the OS's USB device gets a serial
 * port, and the OS sends every line it logs (system.log's lines) to it as a frame [code: logger 0x8012ef80, sink
 * [0x81003e7c] = the USB serial handler, send 0x11a01d24, USB device type 2 at 0x8002771c; proven 2026-11-29]:
 *
 *   C0, then escaped: 1E <type> <u32 BE length> <payload>       (C0 and 7D become 7D, byte ^ 0x20)
 *   type 0x04 = a line, 0x0D = an error line
 *   payload = u32 LE microseconds since boot (wraps after 71.6 minutes), then "[yy-mm-dd hh:mm:ss] module: text\0"
 *
 * Lines are cut to 128 payload bytes (ending ".."); the module is the logging source file's name in lower case,
 * at most 15 characters. When the port is first opened, the lines logged since boot come first. The framing is the
 * update console's (firmware/protocol.ts's FrameReader decodes both).
 */

import type { Frame } from "@zoon/core/firmware/protocol.ts";

export const TYPE_LINE = 0x04;
export const TYPE_ERROR = 0x0d;

export interface OsLogLine {
  /** The frame type: 0x04 a line, 0x0D an error line (anything else is shown as it came). */
  type: number;
  /** Microseconds since boot (u32, wraps), or null when the payload carries none. */
  uptimeUs: number | null;
  /** The OP-Z's clock as it prints it ("yy-mm-dd hh:mm:ss"; often wrong: the RTC is rarely set), or null. */
  clock: string | null;
  /** The logging module ("main", "dlm", "callstack", …), or null. */
  module: string | null;
  /** The message, without clock and module. */
  text: string;
  /** The line as system.log stores it. */
  line: string;
}

const LINE_RE = /^\[(\d\d-\d\d-\d\d \d\d:\d\d:\d\d)\] (?:([^\s:]{1,15}): )?(.*)$/s;

/** Splits a system.log-style line into clock, module and text. */
export function parseLine(line: string): Pick<OsLogLine, "clock" | "module" | "text"> {
  const m = LINE_RE.exec(line);
  if (!m) return { clock: null, module: null, text: line };
  return { clock: m[1]!, module: m[2] ?? null, text: m[3]! };
}

function printable(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) {
    s += b === 0x09 || (b >= 0x20 && b < 0x7f) ? String.fromCharCode(b) : `\\x${b.toString(16).padStart(2, "0")}`;
  }
  return s;
}

/** Whether `p` holds "[dd-" (the clock's start) at `at`. */
function clockAt(p: Uint8Array, at: number): boolean {
  const digit = (b: number | undefined) => b !== undefined && b >= 0x30 && b <= 0x39;
  return p[at] === 0x5b && digit(p[at + 1]) && digit(p[at + 2]) && p[at + 3] === 0x2d;
}

/**
 * Whether the payload starts with the 4-byte uptime: when the clock follows it, else unless the payload itself starts
 * with the clock or with printable text (any uptime byte may be '[' or 0; seen on a unit: 0x0030475B).
 */
function hasUptime(p: Uint8Array): boolean {
  if (p.length < 5) return false;
  if (clockAt(p, 4)) return true;
  if (clockAt(p, 0)) return false;
  return !p.subarray(0, 4).every((b) => b >= 0x20 && b < 0x7f);
}

/** Decodes one log frame's payload. */
export function decodeLogFrame(frame: Pick<Frame, "type" | "payload">): OsLogLine {
  const p = frame.payload;
  const timed = hasUptime(p);
  const uptimeUs = timed ? new DataView(p.buffer, p.byteOffset, 4).getUint32(0, true) : null;
  let body = p.subarray(timed ? 4 : 0);
  const nul = body.indexOf(0);
  if (nul >= 0) body = body.subarray(0, nul);
  let n = body.length;
  while (n > 0 && (body[n - 1] === 0x0a || body[n - 1] === 0x0d)) n--;
  const line = printable(body.subarray(0, n));
  return { type: frame.type, uptimeUs, ...parseLine(line), line };
}

export function isLogFrame(frame: Pick<Frame, "type">): boolean {
  return frame.type === TYPE_LINE || frame.type === TYPE_ERROR;
}

/** Seconds since boot, right-aligned on 9 characters, or blanks. */
export function formatUptime(us: number | null): string {
  return us === null ? " ".repeat(9) : (us / 1e6).toFixed(3).padStart(9);
}

/** A line for the terminal: uptime, an E for error lines, module and text. */
export function formatLine(l: OsLogLine): string {
  const mark = l.type === TYPE_ERROR ? "E" : l.type === TYPE_LINE ? " " : "?";
  const what = l.module === null ? l.text : `${l.module}: ${l.text}`;
  return `${formatUptime(l.uptimeUs)} ${mark} ${what}`;
}
