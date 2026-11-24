/**
 * The OP-Z's hidden text commands: `F0 00 20 76 01 62 <~len & 0x7F> <ascii> F7` (Midi.cpp; initial notes in op-free
 * `research/architecture/04-hidden-and-unreleased.md` and the notes' FUN_80040922). Only a whitelist may be built:
 * `debug-crash`, `debug-save`, `restart-into-bootloader` and anything else are refused.
 */

import { OpzRefusedError } from "./errors.ts";
import { TE_HEADER } from "./sysex.ts";

export const TEXT_COMMANDS = [
  "restart-into-content",
  "restart-into-synth",
  "enable-verbose-log",
  "disable-verbose-log",
] as const;

export type TextCommand = (typeof TEXT_COMMANDS)[number];

export function isTextCommand(value: string): value is TextCommand {
  return (TEXT_COMMANDS as readonly string[]).includes(value);
}

/** The SysEx message for a whitelisted text command. Throws OpzRefusedError for anything else. */
export function textCommandFrame(command: string): Uint8Array {
  if (!isTextCommand(command)) {
    throw new OpzRefusedError(`"${command}" is not a command this app sends to an OP-Z. Nothing was sent.`);
  }
  const ascii = Array.from(command, (c) => c.charCodeAt(0));
  return Uint8Array.of(...TE_HEADER, 0x62, ~ascii.length & 0x7f, ...ascii, 0xf7);
}

/** The command a text-command frame carries, or null (wrong header, length check or non-ASCII). */
export function decodeTextCommand(data: Uint8Array): string | null {
  if (data.length < 8 || data[data.length - 1] !== 0xf7 || data[5] !== 0x62) return null;
  for (let i = 0; i < TE_HEADER.length; i++) if (data[i] !== TE_HEADER[i]) return null;
  const text = data.subarray(7, data.length - 1);
  if ((~text.length & 0x7f) !== data[6] || text.some((b) => b > 0x7f)) return null;
  return String.fromCharCode(...text);
}
