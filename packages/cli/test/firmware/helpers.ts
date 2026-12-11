/** Shared test helpers: scratch folders (git-ignored, inside this folder), captured output, synthetic packages. */

import { createCipheriv, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Opz } from "@zoon/core";
import type { SerialLink } from "@zoon/core/firmware/device.ts";
import { KNOWN_OS, KNOWN_PACKAGES, type KnownOs, type KnownPackage } from "@zoon/core/firmware/known.ts";
import { zipSync } from "fflate";
import { type FirmwareContext, type Io, REPO_ROOT } from "../../src/firmware/context.ts";

/** Ignored by git through ./.gitignore, so the output guard accepts it like dev/dump/. */
export const SCRATCH_ROOT = join(import.meta.dirname, ".scratch");

export function scratchDir(prefix: string): string {
  mkdirSync(SCRATCH_ROOT, { recursive: true });
  return mkdtempSync(join(SCRATCH_ROOT, `${prefix}-`));
}

export function removeScratch(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

/** Every file below `dir`, relative paths with '/'. */
export function listFiles(dir: string, prefix = ""): string[] {
  let out: string[] = [];
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
    return [];
  }
  for (const name of names) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out = out.concat(listFiles(path, `${prefix}${name}/`));
    else out.push(`${prefix}${name}`);
  }
  return out;
}

export function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

export interface CapturedIo extends Io {
  lines: string[];
  errors: string[];
  progressLines: string[];
  text(): string;
}

export function captureIo(): CapturedIo {
  const io: CapturedIo = {
    lines: [],
    errors: [],
    progressLines: [],
    out: (line) => {
      io.lines.push(line);
    },
    err: (line) => {
      io.errors.push(line);
    },
    progress: (text) => {
      io.progressLines.push(text);
    },
    endProgress: () => {},
    text: () => [...io.lines, ...io.errors].join("\n"),
  };
  return io;
}

export const FIXED_NOW = new Date("2026-11-03T14:00:00.000Z");
export const FIXED_STAMP = "20261103T140000Z";

export interface TestContextOptions {
  dumpRoot: string;
  link?: SerialLink & { clock?: { now(): number } };
  knownPackages?: readonly KnownPackage[];
  knownOs?: readonly KnownOs[];
  /** The OP-Z in normal mode (MIDI), for stage. */
  opz?: Opz;
  zoonEngines?: readonly string[];
}

export function testContext(o: TestContextOptions): FirmwareContext & { io: CapturedIo; portOpened: () => boolean } {
  let opened = false;
  const link = o.link;
  return {
    repoRoot: REPO_ROOT,
    dumpRoot: o.dumpRoot,
    io: captureIo(),
    now: () => FIXED_NOW,
    clock: link?.clock ?? { now: () => 0 },
    knownPackages: o.knownPackages ?? KNOWN_PACKAGES,
    knownOs: o.knownOs ?? KNOWN_OS,
    findPort: async () => {
      if (!link) throw new Error("test: port discovery must not run");
      return "/dev/fake-opz";
    },
    checkPort: async () => {},
    openLink: async () => {
      if (!link) throw new Error("test: no port may be opened");
      opened = true;
      return link;
    },
    zoonEngines: () => new Set(o.zoonEngines ?? []),
    openOpz: async () => {
      if (!o.opz) throw new Error("test: no MIDI port may be opened");
      return { opz: o.opz, name: "OP-Z (fake)", close: async () => {} };
    },
    portOpened: () => opened,
  };
}

/** AES-256-CBC encryption of whole blocks (node:crypto, no padding added): builds synthetic packages. */
export function cbcEncrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
  const cipher = createCipheriv("aes-256-cbc", key, iv);
  cipher.setAutoPadding(false);
  return new Uint8Array(Buffer.concat([cipher.update(data), cipher.final()]));
}

export function buildZip(files: Record<string, Uint8Array | string>, level: 0 | 6 = 6): Uint8Array {
  const input: Record<string, Uint8Array> = {};
  for (const [name, data] of Object.entries(files)) {
    input[name] = typeof data === "string" ? new TextEncoder().encode(data) : data;
  }
  return zipSync(input, { level, mtime: new Date("2026-01-01T00:00:00Z") });
}

/** A package laid out like TE's: IV at 0x70, ZIP length at 0x80, one CBC stream from 0x300 (name, then ZIP). */
export function makePackage(zip: Uint8Array, key: Uint8Array, name = "firmware_test.zip"): Uint8Array {
  const iv = randomBytes(16);
  const head = new Uint8Array(0x300);
  head.set(iv, 0x70);
  new DataView(head.buffer).setUint32(0x80, zip.length, true);
  const nameField = new Uint8Array(256);
  nameField.set(Buffer.from(name, "latin1").subarray(0, 256));
  const pad = 16 - (zip.length % 16);
  const stream = Buffer.concat([nameField, zip, new Uint8Array(pad).fill(pad)]);
  return new Uint8Array(Buffer.concat([head, cbcEncrypt(key, iv, stream)]));
}

export function bytes(hexText: string): Uint8Array {
  return new Uint8Array(Buffer.from(hexText.replace(/\s+/g, ""), "hex"));
}
