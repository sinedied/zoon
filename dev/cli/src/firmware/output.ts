/**
 * Where firmware may be written: never anywhere git would track. A folder is accepted when it is inside the repo's
 * dev/firmware-dump/ (and git agrees it is ignored), outside every git checkout, or git-ignored per
 * `git check-ignore` with no tracked file under it.
 */

import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { FirmwareError } from "./errors.ts";

export interface OutputRoots {
  repoRoot: string;
  dumpRoot: string;
}

/** `path` with symbolic links resolved as far as it exists (the rest is appended as is). */
export function resolveReal(path: string): string {
  let current = resolve(path);
  const rest: string[] = [];
  for (;;) {
    try {
      return join(realpathSync.native(current), ...rest);
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(path);
      rest.unshift(basename(current));
      current = parent;
    }
  }
}

/** True when `path` is `root` or below it (`strict`: below only). */
export function isInside(path: string, root: string, strict = false): boolean {
  if (path === root) return !strict;
  return path.startsWith(root.endsWith(sep) ? root : root + sep);
}

/** The innermost folder holding a `.git` (folder or file) that contains `path`, or null. */
export function findCheckout(path: string): string | null {
  let dir = path;
  for (;;) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** git's answer: true (ignored), false (not ignored, or tracked files below), null (git could not answer). */
export function gitIgnored(root: string, rel: string): boolean | null {
  const path = rel.split(sep).join("/");
  const ignore = spawnSync("git", ["-C", root, "check-ignore", "-q", "--", `${path}/`], { stdio: "ignore" });
  if (ignore.error || (ignore.status !== 0 && ignore.status !== 1)) return null;
  if (ignore.status === 1) return false;
  const tracked = spawnSync("git", ["-C", root, "ls-files", "-z", "--", path], { encoding: "utf8" });
  if (tracked.error || tracked.status !== 0) return null;
  return tracked.stdout.length === 0;
}

/** The real absolute path of `out`, or a FirmwareError saying why firmware may not go there. */
export function checkOutputDir(out: string, roots: OutputRoots): string {
  const real = resolveReal(out);
  const repo = resolveReal(roots.repoRoot);
  const dump = resolveReal(roots.dumpRoot);
  const inDump = isInside(real, dump, true);
  const where = "write inside dev/firmware-dump/, outside any git checkout, or in a git-ignored folder";
  const checkout = findCheckout(real);
  if (checkout === null) {
    if (isInside(real, repo) && !inDump) throw new FirmwareError(`${out} is inside op-zoo: ${where}`);
    return real;
  }
  const rel = relative(checkout, real);
  if (rel === "") throw new FirmwareError(`${out} is the root of the git checkout ${checkout}: ${where}`);
  const ignored = gitIgnored(checkout, rel);
  if (ignored === false) throw new FirmwareError(`${out} would be tracked by git (checkout ${checkout}): ${where}`);
  if (ignored === null && !inDump) {
    throw new FirmwareError(`git cannot tell whether ${out} is ignored (checkout ${checkout}): ${where}`);
  }
  return real;
}

/** `name`'s segments joined under `base`; refuses anything that would land outside it. */
export function safeJoin(base: string, name: string): string {
  const segments = name.split("/");
  if (name.includes("\\") || segments.some((s) => s === "" || s === "." || s === "..")) {
    throw new FirmwareError(`${JSON.stringify(name)} is not a plain relative path`);
  }
  const path = resolve(base, ...segments);
  if (!isInside(path, resolve(base), true))
    throw new FirmwareError(`${JSON.stringify(name)} would land outside ${base}`);
  return path;
}

/** Writes `data` to `path` below `dir` (created as needed); never follows a link out of `dir`. */
export async function writeInside(dir: string, path: string, data: Uint8Array | string, force: boolean): Promise<void> {
  const parent = dirname(path);
  await mkdir(parent, { recursive: true });
  if (!isInside(realpathSync.native(parent), realpathSync.native(dir))) {
    throw new FirmwareError(`${path} resolves outside ${dir}; not written`);
  }
  try {
    await writeFile(path, data, { flag: force ? "w" : "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new FirmwareError(`${path} exists; not overwritten`);
    throw e;
  }
}

/** UTC time for folder names: 20261102T143000Z. */
export function utcStamp(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
}

/** A path for messages: relative to the repo when inside it. */
export function display(path: string, repoRoot: string): string {
  const repo = resolveReal(repoRoot);
  return isInside(path, repo, true) ? relative(repo, path) : path;
}
