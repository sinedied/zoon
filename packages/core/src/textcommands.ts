/**
 * The OP-Z's hidden text commands: `F0 00 20 76 01 62 <check> <ascii> F7` (Midi.cpp; initial notes in op-free
 * `research/architecture/04-hidden-and-unreleased.md`). The check byte counts everything after `62`: itself, the
 * text and `F7`, so it is `~(text length + 2) & 0x7F` [code 0x800409ec: n = message length − 6, check `~n & 0x7F`,
 * n − 1 bytes copied from the text, NUL at n − 2; proven 2026-11-29]. The notes' `~len` (the text alone) made the
 * OS drop every command, with a "NOPE!" in its verbose log only. Texts over 30 bytes are cut.
 *
 * Only a whitelist may be built: `debug-crash`, `debug-save`, `restart-into-bootloader`, `enable-uart-log` (moves the
 * OS's log off USB) and anything else are refused. `enable-debug` sets the OS's debug flag (RAM only, cleared at a
 * restart): its USB device then comes back with a serial port carrying the live log (`opz log`), and a hidden debug
 * screen becomes reachable through specific keys (dev/docs/device.md).
 */

import { OpzRefusedError } from "./errors.ts";
import { TE_HEADER } from "./sysex.ts";

export const TEXT_COMMANDS = [
  "restart-into-content",
  "restart-into-synth",
  "enable-verbose-log",
  "disable-verbose-log",
  "enable-debug",
  "disable-debug",
] as const;

export type TextCommand = (typeof TEXT_COMMANDS)[number];

export function isTextCommand(value: string): value is TextCommand {
  return (TEXT_COMMANDS as readonly string[]).includes(value);
}

/** The check byte for a text of `length` ASCII bytes: the complement of the bytes after `62` (check, text, F7). */
export function checkByte(length: number): number {
  return ~(length + 2) & 0x7f;
}

/** The SysEx message for a whitelisted text command. Throws OpzRefusedError for anything else. */
export function textCommandFrame(command: string): Uint8Array {
  if (!isTextCommand(command)) {
    throw new OpzRefusedError(`"${command}" is not a command this app sends to an OP-Z. Nothing was sent.`);
  }
  const ascii = Array.from(command, (c) => c.charCodeAt(0));
  return Uint8Array.of(...TE_HEADER, 0x62, checkByte(ascii.length), ...ascii, 0xf7);
}

/** The command a text-command frame carries, or null (wrong header, length check or non-ASCII). */
export function decodeTextCommand(data: Uint8Array): string | null {
  if (data.length < 8 || data[data.length - 1] !== 0xf7 || data[5] !== 0x62) return null;
  for (let i = 0; i < TE_HEADER.length; i++) if (data[i] !== TE_HEADER[i]) return null;
  const text = data.subarray(7, data.length - 1);
  if (checkByte(text.length) !== data[6] || text.some((b) => b > 0x7f)) return null;
  return String.fromCharCode(...text);
}
