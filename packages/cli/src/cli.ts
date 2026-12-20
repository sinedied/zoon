#!/usr/bin/env node
/**
 * opz — the zoon dev CLI. Each command lives in ./commands/<name>.ts and exports a `Command`.
 * Run with `npm run opz -- <command> [args]` or `node packages/cli/src/cli.ts <command> [args]`.
 */

import type { Command } from "./command.ts";

const COMMANDS: Record<string, () => Promise<{ default: Command }>> = {
  new: () => import("./commands/new.ts"),
  sim: () => import("./commands/sim.ts"),
  golden: () => import("./commands/golden.ts"),
  build: () => import("./commands/build.ts"),
  verify: () => import("./commands/verify.ts"),
  crashcheck: () => import("./commands/crashcheck.ts"),
  cycles: () => import("./commands/cycles.ts"),
  estimate: () => import("./commands/estimate.ts"),
  release: () => import("./commands/release.ts"),
  catalog: () => import("./commands/catalog.ts"),
  check: () => import("./commands/check.ts"),
  wasm: () => import("./commands/wasm.ts"),
  firmware: () => import("./commands/firmware.ts"),
  ab: () => import("./commands/ab.ts"),
  "verbose-log": () => import("./commands/verbose-log.ts"),
  log: () => import("./commands/log.ts"),
  genome: () => import("./commands/genome.ts"),
  live: () => import("./commands/live.ts"),
  internal: () => import("./commands/internal.ts"),
  community: () => import("./commands/community.ts"),
};

async function load(name: string): Promise<Command | null> {
  const loader = COMMANDS[name];
  if (!loader) return null;
  try {
    return (await loader()).default;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND") return null;
    throw e;
  }
}

async function help(): Promise<void> {
  console.log("usage: opz <command> [options]\n\ncommands:");
  for (const name of Object.keys(COMMANDS)) {
    const cmd = await load(name);
    console.log(`  ${name.padEnd(11)} ${cmd ? cmd.summary : "(not implemented yet)"}`);
  }
  console.log("\nopz <command> --help for details");
}

async function main(argv: string[]): Promise<number> {
  const [name, ...rest] = argv;
  if (!name || name === "--help" || name === "-h" || name === "help") {
    await help();
    return 0;
  }
  const cmd = await load(name);
  if (!cmd) {
    console.error(`opz: unknown or unavailable command '${name}'`);
    await help();
    return 2;
  }
  if (rest.includes("--help") || rest.includes("-h")) {
    console.log(cmd.usage);
    return 0;
  }
  return cmd.run(rest);
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    console.error(`opz: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  },
);
