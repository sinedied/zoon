/** Shared plumbing of the engine commands: repository paths, argument parsing, exit codes, child processes. */

import { type SpawnSyncOptions, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

/** Exit codes of every engine command (documented in their usage). */
export const EXIT = { ok: 0, failed: 1, usage: 2, toolchain: 3 } as const;

/** The repository root (this file is packages/cli/src/engine/util.ts). */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

export function paths(root = ROOT) {
  return {
    root,
    engines: join(root, "engines"),
    testEngines: join(root, "dev/engines/test"),
    inactiveEngines: join(root, "dev/engines/inactive"),
    internal: join(root, "internal"),
    community: join(root, "community"),
    communityEngines: join(root, "community/engines"),
    sdk: join(root, "dev/sdk"),
    include: join(root, "dev/sdk/include"),
    templates: join(root, "dev/sdk/templates"),
    linkerScript: join(root, "dev/sdk/ld/engine.ld.in"),
    slotsTable: join(root, "dev/sdk/memory-slots.md"),
    statusTable: join(root, "engines/README.md"),
    /** The community's tables: the status table in its engines/README.md, the slot allocations at its root. */
    communityStatusTable: join(root, "community/engines/README.md"),
    communitySlotsTable: join(root, "community/memory-slots.md"),
    sim: join(root, "dev/sim"),
    simBuild: join(root, "dev/sim/build"),
    device: join(root, "dev/sim/device"),
    setup: join(root, "dev/toolchain/setup.sh"),
    wasiSdk: join(root, "dev/toolchain/wasi-sdk.sh"),
  };
}

/** A command-line problem: print it with the usage and exit 2. */
export class UsageError extends Error {}

/** A missing Blackfin toolchain: exit 3 with the one-line install hint. */
export class ToolchainMissing extends Error {}

type OptionSpec = NonNullable<Parameters<typeof parseArgs>[0]>["options"];

/** parseArgs in strict mode; unknown options and missing values become UsageErrors. */
export function parse<O extends OptionSpec>(args: string[], options: O, maxPositionals = Number.POSITIVE_INFINITY) {
  let parsed: ReturnType<typeof parseArgs<{ args: string[]; options: O; allowPositionals: true; strict: true }>>;
  try {
    parsed = parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  if (parsed.positionals.length > maxPositionals) {
    throw new UsageError(`unexpected argument '${parsed.positionals[maxPositionals]}'`);
  }
  return parsed;
}

/** Run a command body: map UsageError → 2 (with usage), ToolchainMissing → 3, other errors → 1. */
export async function guard(usage: string, body: () => Promise<number> | number): Promise<number> {
  try {
    return await body();
  } catch (e) {
    if (e instanceof UsageError) {
      console.error(`opz: ${e.message}\n\n${usage}`);
      return EXIT.usage;
    }
    if (e instanceof ToolchainMissing) {
      console.error(`opz: ${e.message}`);
      return EXIT.toolchain;
    }
    console.error(`opz: ${e instanceof Error ? e.message : String(e)}`);
    return EXIT.failed;
  }
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Run a program to completion and capture its output. Never throws for a non-zero exit. */
export function run(cmd: string, args: string[], opts: SpawnSyncOptions = {}): RunResult {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...opts });
  if (r.error && (r.error as NodeJS.ErrnoException).code === "ENOENT") {
    return { code: 127, stdout: "", stderr: `${cmd}: not found`, timedOut: false };
  }
  const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  return {
    code: r.status ?? (timedOut ? 124 : 1),
    stdout: String(r.stdout ?? ""),
    stderr: String(r.stderr ?? ""),
    timedOut,
  };
}

/** Run a build step; throw with its output when it fails. */
export function runOrThrow(cmd: string, args: string[], what: string, opts: SpawnSyncOptions = {}): string {
  const r = run(cmd, args, opts);
  if (r.code !== 0) throw new Error(`${what} failed:\n${(r.stderr + r.stdout).trim()}`);
  return r.stdout;
}

/** A path relative to the working directory when it is below it (shorter messages). */
export function rel(path: string): string {
  const r = relative(process.cwd(), path);
  return r && !r.startsWith("..") ? r : path;
}

export function exists(path: string): boolean {
  return existsSync(path);
}

/** Pad a table for the terminal. */
export function table(rows: string[][], indent = "  "): string {
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? "").length)));
  return rows
    .map((r) => indent + r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i]!))).join("  "))
    .join("\n");
}

export function hex(n: number, width = 8): string {
  return `0x${(n >>> 0).toString(16).padStart(width, "0")}`;
}
