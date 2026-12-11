/** What the firmware subcommands need from the outside world; tests swap in a fake console and folders. */

import { join, resolve } from "node:path";
import { type Clock, type SerialLink, systemClock } from "@zoon/core/firmware/device.ts";
import { KNOWN_OS, KNOWN_PACKAGES, type KnownOs, type KnownPackage } from "@zoon/core/firmware/known.ts";
import { checkConsolePort, findOpzPort, openSerialLink } from "./serial.ts";

export interface Io {
  out(line: string): void;
  err(line: string): void;
  /** A progress line that the next one replaces (shown on a terminal only). */
  progress(text: string): void;
  /** Ends a progress line. */
  endProgress(): void;
}

export interface FirmwareContext {
  repoRoot: string;
  /** dev/dump/ in the repo: the default home of every dump. */
  dumpRoot: string;
  io: Io;
  now(): Date;
  clock: Clock;
  knownPackages: readonly KnownPackage[];
  knownOs: readonly KnownOs[];
  findPort(): Promise<string>;
  /** Throws when `port` is not the update console (the OP-Z in normal mode). */
  checkPort(port: string): Promise<void>;
  openLink(port: string): Promise<SerialLink>;
}

export const REPO_ROOT = resolve(import.meta.dirname, "../../../..");

export function consoleIo(): Io {
  let progressShown = false;
  return {
    out: (line) => {
      process.stdout.write(`${line}\n`);
    },
    err: (line) => {
      process.stderr.write(`${line}\n`);
    },
    progress: (text) => {
      if (!process.stdout.isTTY) return;
      process.stdout.write(`\r${text}`);
      progressShown = true;
    },
    endProgress: () => {
      if (progressShown) process.stdout.write("\n");
      progressShown = false;
    },
  };
}

export function defaultContext(): FirmwareContext {
  return {
    repoRoot: REPO_ROOT,
    dumpRoot: join(REPO_ROOT, "dev", "dump"),
    io: consoleIo(),
    now: () => new Date(),
    clock: systemClock,
    knownPackages: KNOWN_PACKAGES,
    knownOs: KNOWN_OS,
    findPort: () => findOpzPort(),
    checkPort: (port) => checkConsolePort(port),
    openLink: (port) => openSerialLink(port),
  };
}
