/**
 * `opz firmware decrypt`: decrypt the user's own copy of TE's update package offline, check it, and write the ZIP,
 * its files and dump.json under dev/firmware-dump/<version>/zfw/. Initial format notes from op-free's
 * `tools/opz_zfw.py`.
 *
 * Checks, stopping at the first failure: package size and SHA-256 (or --allow-unknown); decryption; the ZIP's
 * structure; every entry's CRC-32 (our own); for a known version, the SHA-256 of firmware/blackfin/bin/opz.ldr.
 */

import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import type { FirmwareContext } from "./context.ts";
import { FirmwareError, fsCode } from "./errors.ts";
import { digest, hex, sha256Hex } from "./hash.ts";
import { OS_IMAGE_ENTRY } from "./known.ts";
import { checkOutputDir, display, safeJoin, writeInside } from "./output.ts";
import { decryptPackage, identifyPackage, parseHeader, readKey } from "./package.ts";
import { unpackZip } from "./zip.ts";

export interface DecryptArgs {
  file: string;
  keyFile?: string;
  check: boolean;
  info: boolean;
  allowUnknown: boolean;
  force: boolean;
  out?: string;
}

/** The ZIP's file name: the package's own name with .zip (the name field inside is never used as a path). */
function zipName(file: string): string {
  const base = basename(file, extname(file)).replace(/[^\w.-]/g, "_");
  return `${base === "" || /^\.+$/.test(base) ? "package" : base}.zip`;
}

export async function runDecrypt(a: DecryptArgs, ctx: FirmwareContext): Promise<number> {
  const { out, err } = ctx.io;
  const shown = basename(a.file);
  let pkg: Uint8Array;
  try {
    pkg = new Uint8Array(await readFile(a.file));
  } catch (e) {
    throw new FirmwareError(`cannot read the package file (${fsCode(e)})`);
  }
  const sha = sha256Hex(pkg);
  const known = identifyPackage(pkg.length, sha, ctx.knownPackages);
  if (known) {
    out(`${shown}: OP-Z firmware ${known.version} (${pkg.length} bytes, SHA-256 ${sha.slice(0, 12)}…)`);
  } else if (a.info) {
    out(`${shown}: NOT a known package (${pkg.length} bytes, SHA-256 ${sha})`);
  } else if (!a.allowUnknown) {
    throw new FirmwareError(
      `${shown} is not a known package (${pkg.length} bytes, SHA-256 ${sha}). Download it from ` +
        "https://teenage.engineering/downloads/op-z, or pass --allow-unknown for another version",
    );
  } else {
    err(`!!! ${shown} is NOT a known OP-Z firmware package (${pkg.length} bytes, SHA-256 ${sha}).`);
    err("!!! Going on because of --allow-unknown: it may not come from teenage engineering, and its OS image's");
    err("!!! SHA-256 cannot be checked. Every ZIP entry's CRC-32 still is.");
  }

  const header = parseHeader(pkg);
  if (a.info) {
    out(`  IV at 0x70: ${hex(header.iv)}`);
    out(`  ZIP: ${header.zipLength} bytes from 0x400, then ${header.padding} padding byte(s)`);
    return 0;
  }

  const version = known?.version ?? "unknown";
  const dir = a.check ? null : checkOutputDir(a.out ?? join(ctx.dumpRoot, version, "zfw"), ctx);
  if (!a.keyFile) throw new FirmwareError("--key-file is needed to decrypt (zoon ships no key)");

  const key = await readKey(a.keyFile);
  let decrypted: ReturnType<typeof decryptPackage>;
  try {
    decrypted = decryptPackage(pkg, header, key);
  } finally {
    key.fill(0);
  }
  out(`  decrypted: a ZIP of ${decrypted.zip.length} bytes (name field: ${decrypted.nameField || "empty"})`);
  if (!decrypted.paddingOk) {
    if (known) throw new FirmwareError("the padding after the ZIP is not PKCS#7");
    err("!!! the padding after the ZIP is not PKCS#7 (going on: the CRC-32 checks follow)");
  }

  const { files, directories } = unpackZip(decrypted.zip);
  const total = files.reduce((n, f) => n + f.data.length, 0);
  out(`  ${files.length} files, ${total} bytes unpacked: every CRC-32 matches`);
  if (known) {
    const os = files.find((f) => f.name === OS_IMAGE_ENTRY);
    if (!os) throw new FirmwareError(`${OS_IMAGE_ENTRY} is missing from the ZIP`);
    const osSha = sha256Hex(os.data);
    if (osSha !== known.osSha256) {
      throw new FirmwareError(
        `${OS_IMAGE_ENTRY} has SHA-256 ${osSha}, ${known.version}'s is ${known.osSha256}: not writing anything`,
      );
    }
    out(`  ${OS_IMAGE_ENTRY}: ${os.data.length} bytes, SHA-256 matches ${known.version}`);
  } else {
    out("  unknown package: the OS image's SHA-256 is not checked");
  }

  if (!dir) {
    out("check only: nothing written");
    return 0;
  }

  const zipFile = zipName(a.file);
  const zipPath = join(dir, zipFile);
  const dumpPath = join(dir, "dump.json");
  const filesDir = join(dir, "files");
  const targets = files.map((f) => ({ file: f, path: safeJoin(filesDir, f.name) }));
  if (!a.force) {
    const existing = [zipPath, dumpPath, ...targets.map((t) => t.path)].find((p) => existsSync(p));
    if (existing) throw new FirmwareError(`${display(existing, ctx.repoRoot)} exists; pass --force to overwrite`);
  }

  await mkdir(dir, { recursive: true });
  await writeInside(dir, zipPath, decrypted.zip, a.force);
  for (const d of directories) await mkdir(safeJoin(filesDir, d), { recursive: true });
  for (const t of targets) await writeInside(dir, t.path, t.file.data, a.force);
  const dump = {
    tool: "opz firmware decrypt",
    createdAt: ctx.now().toISOString(),
    source: { name: shown, size: pkg.length, sha256: sha },
    version,
    known: known !== null,
    zip: { ...digest(zipFile, decrypted.zip), nameField: decrypted.nameField },
    files: targets.map((t) => digest(`files/${t.file.name}`, t.file.data)),
  };
  await writeInside(dir, dumpPath, `${JSON.stringify(dump, null, 2)}\n`, a.force);
  out(`wrote ${display(dir, ctx.repoRoot)}: ${zipFile}, files/ (${files.length} files), dump.json`);
  out("keep it on this computer: it is teenage engineering's firmware; never commit or share it");
  return 0;
}
