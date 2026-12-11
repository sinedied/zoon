/**
 * opz firmware — a local backup of your own OP-Z firmware, in dev/dump/ (git-ignored): decrypt your own
 * update package with your own key, or read the installed OS off the unit in update mode.
 */

import { type ParseArgsOptionsConfig, parseArgs } from "node:util";
import { MAX_NAME, READ_NAMES, type ReadName } from "@zoon/core/firmware/protocol.ts";
import type { Command } from "../command.ts";
import { defaultContext, type FirmwareContext } from "../firmware/context.ts";
import { runDecrypt } from "../firmware/decrypt.ts";
import { cmdCheck, cmdClean, cmdRenameTest, cmdStage } from "../firmware/engines.ts";
import { UsageError } from "../firmware/errors.ts";
import { cmdFrames, cmdInfo, cmdList, cmdPing, cmdRead, cmdStats } from "../firmware/read.ts";

const SUMMARY = "Back up your own OP-Z firmware (decrypt your .zfw, or read the OS off the unit) into dev/dump/";

const DECRYPT_USAGE = `opz firmware decrypt <file.zfw> --key-file <file> [--check] [--allow-unknown] [--force] [--out DIR]
opz firmware decrypt <file.zfw> --info

  Decrypts your own copy of teenage engineering's update package (download it only from
  https://teenage.engineering/downloads/op-z) on this computer, offline, with a key you supply. Stops at the first
  failed check: package size and SHA-256 (known: 1.2.45), decryption, ZIP structure, every entry's CRC-32, and for
  a known version the SHA-256 of firmware/blackfin/bin/opz.ldr.

  --key-file <file>  the AES-256 key: 32 raw bytes, or 64 hex digits on the first line. Never printed or saved
  --info             print the package header only; no key needed
  --check            decrypt and run every check; write nothing
  --allow-unknown    go on with a package that is not a known version (its OS image hash is then not checked)
  --out DIR          output folder (default dev/dump/<version>/zfw/). Must be inside dev/dump/,
                     outside any git checkout, or git-ignored
  --force            overwrite existing files in the output folder

  Writes <package-name>.zip (the decrypted ZIP), files/ (its entries) and dump.json (size, SHA-256, CRC-32 of each).`;

const READ_USAGE = `opz firmware read [os.ldr|os.crc32|--experimental-all] [--port P] [--dry-run] [--out DIR]

  Reads the installed OS off your OP-Z through the bootloader's update-mode console: switch the OP-Z on while
  holding SCREEN, close TE's app and any other serial tool. No key is needed. That console is a root shell where one
  wrong byte erases the unit, so this tool sends only the fixed frames \`opz firmware frames\` prints.

  (no file)           read os.crc32, then os.ldr; check them against each other and the known versions
  os.ldr | os.crc32   read only that file
  --experimental-all  EXPERIMENTAL: list the device's files, then read every listed file whose name passes strict
                      checks (in the device's own listing, at most ${MAX_NAME} bytes, plain ASCII, no '..', no leading
                      '/'); skipped names are reported. Stops at the first error, keeping the listing
  --port P            serial port (default: the only one with teenage engineering's USB vendor id 0x2367). The
                      OS's log port (debug mode: 2367:000c next to the OP-Z's MIDI ports) is refused
  --dry-run           print the exact frames that would be sent; opens no port
  --out DIR           output folder (default dev/dump/<version or unknown>/device/<UTC time>/)

  A short or mismatched read saves nothing and exits with an error: read again. An unknown version is saved under
  unknown/ with a warning.`;

const CONSOLE_USAGE = `opz firmware list  [--port P] [--dry-run] [--out DIR]
opz firmware stats [--port P] [--dry-run] [--out DIR]
opz firmware info  [--port P] [--dry-run] [--out DIR]
opz firmware ping  [--port P] [--dry-run]

  list   the device's file listing with sizes (0x21, argument 0x02), saved as listing.txt
  stats  the yaffs2 statistics and NAND geometry (0x27), saved as stats.txt; compare n_page_writes before and after
  info   the bootloader's version texts (0x02, 0x35) and serial number (0x07) between two statistics reads, saved as
         version.txt, version-2.txt, serial.txt, stats-before.txt and stats-after.txt. Exits 1 if n_page_writes moved
  ping   check that the console answers (a warm-up ping, then a second one that must get a pong)
  Saved under dev/dump/console/<UTC time>/ unless --out says otherwise. Options as for read.`;

const ENGINES_USAGE = `opz firmware check [--port P] [--dry-run] [--out DIR]
opz firmware stage <check folder> [--midi NAME]
opz firmware clean <check folder> --experimental [--port P] [--dry-run] [--out DIR]
opz firmware stage --test [--midi NAME]
opz firmware rename-test [--port P] [--dry-run] [--out DIR]

  The engines on an OP-Z that aren't official (the reference unit's system/content/engines/) or zoon's, in
  system/content/ (which a factory reset copies back to user/) and user/, and their removal.

  check        update mode, read-only: reads both plugs.json, the slot maps and every engine file, prints what is
               official, zoon's or unofficial, and saves the reads and plan.json under
               dev/dump/<version>/engines/<UTC time>/. When system/content/ holds none, a factory reset (after a
               backup) is the safer fix
  stage        normal mode (USB MIDI, TE's app closed): puts the plan's edited plugs.json files on the OP-Z as
               settings/zoon-clean-system.json and settings/zoon-clean-user.json, the only files it writes, proven
               by pushing them twice (the second push is skipped)
  clean        update mode: checks the unit, the OS, the staged files and every file to delete against the plan,
               saves them in backups/, then renames each staged file over its plugs.json (0x37) and deletes the
               unofficial engine files and the inbox copies (0x29), each step confirmed by the listing.
               --experimental until rename-test has proven both commands on a unit
  stage --test, rename-test
               stage two test files (normal mode), then rename one over the other, read it back and delete both
               (update mode): the hardware proof of 0x37 and 0x29, on those files only
  --midi NAME  part of the OP-Z's MIDI port names (default OP-Z)`;

const FRAMES_USAGE = `opz firmware frames

  Prints every frame opz firmware can send to the update-mode console; opens no port.`;

const USAGE = `usage: opz firmware <subcommand> [options]

Backs up your own OP-Z firmware into dev/dump/ (git-ignored): decrypt your .zfw update package, or read
the installed OS off the unit. Everything written there is teenage engineering's code: keep it on this computer,
never commit or share it. zoon ships no key. Only stage, clean and rename-test write to the OP-Z.

subcommands:
  decrypt   decrypt and check your own .zfw update package, offline, with your own key
  read      read the installed OS (os.ldr, os.crc32) off the unit in update mode
  list      the unit's file listing (update mode)
  stats     the unit's yaffs2 statistics (update mode)
  info      the bootloader's versions and serial number (update mode)
  ping      check the update-mode console answers
  frames    print every frame the console subcommands can send
  check     the unofficial engines on the unit and the plan to remove them (update mode, read-only)
  stage     put a plan's edited plugs.json files on the unit (normal mode)
  clean     remove the unofficial engines (update mode, experimental)
  rename-test  prove the console's rename and delete on two test files (after stage --test)
  help <subcommand>

${DECRYPT_USAGE}

${READ_USAGE}

${CONSOLE_USAGE}

${ENGINES_USAGE}

${FRAMES_USAGE}`;

interface Subcommand {
  usage: string;
  run(args: string[], ctx: FirmwareContext): Promise<number>;
}

function parse<T extends ParseArgsOptionsConfig>(args: string[], options: T) {
  return parseArgs({ args, options, allowPositionals: true, strict: true });
}

const consoleOptions = {
  port: { type: "string" },
  "dry-run": { type: "boolean", default: false },
  out: { type: "string" },
} as const;

function consoleArgs(values: { port?: string | boolean; "dry-run"?: string | boolean; out?: string | boolean }) {
  return {
    port: typeof values.port === "string" ? values.port : undefined,
    dryRun: values["dry-run"] === true,
    out: typeof values.out === "string" ? values.out : undefined,
  };
}

function noPositionals(positionals: string[], sub: string): void {
  if (positionals.length > 0) throw new UsageError(`${sub} takes no file argument`);
}

const SUBCOMMANDS: Record<string, Subcommand> = {
  decrypt: {
    usage: DECRYPT_USAGE,
    run: async (args, ctx) => {
      const { values, positionals } = parse(args, {
        "key-file": { type: "string" },
        check: { type: "boolean", default: false },
        info: { type: "boolean", default: false },
        "allow-unknown": { type: "boolean", default: false },
        force: { type: "boolean", default: false },
        out: { type: "string" },
      });
      // Never echo positionals: a key typed by mistake must not be printed.
      if (positionals.length !== 1) {
        throw new UsageError(`decrypt takes one package file (got ${positionals.length} arguments)`);
      }
      const check = values.check === true;
      const info = values.info === true;
      const force = values.force === true;
      const out = typeof values.out === "string" ? values.out : undefined;
      if (check && info) throw new UsageError("--check and --info cannot be combined");
      if ((check || info) && (out !== undefined || force)) {
        throw new UsageError("--out and --force write files: they cannot be combined with --check or --info");
      }
      return runDecrypt(
        {
          file: positionals[0],
          keyFile: typeof values["key-file"] === "string" ? values["key-file"] : undefined,
          check,
          info,
          allowUnknown: values["allow-unknown"] === true,
          force,
          out,
        },
        ctx,
      );
    },
  },
  read: {
    usage: READ_USAGE,
    run: async (args, ctx) => {
      const { values, positionals } = parse(args, {
        ...consoleOptions,
        "experimental-all": { type: "boolean", default: false },
      });
      const all = values["experimental-all"] === true;
      if (positionals.length > 1) throw new UsageError("read takes at most one file name");
      const name = positionals[0];
      if (name !== undefined && !(READ_NAMES as readonly string[]).includes(name)) {
        throw new UsageError(`read takes ${READ_NAMES.join(" or ")} (or no file name)`);
      }
      if (name !== undefined && all) throw new UsageError("a file name and --experimental-all cannot be combined");
      return cmdRead({ ...consoleArgs(values), name: name as ReadName | undefined, all }, ctx);
    },
  },
  list: {
    usage: CONSOLE_USAGE,
    run: async (args, ctx) => {
      const { values, positionals } = parse(args, consoleOptions);
      noPositionals(positionals, "list");
      return cmdList(consoleArgs(values), ctx);
    },
  },
  info: {
    usage: CONSOLE_USAGE,
    run: async (args, ctx) => {
      const { values, positionals } = parse(args, consoleOptions);
      noPositionals(positionals, "info");
      return cmdInfo(consoleArgs(values), ctx);
    },
  },
  stats: {
    usage: CONSOLE_USAGE,
    run: async (args, ctx) => {
      const { values, positionals } = parse(args, consoleOptions);
      noPositionals(positionals, "stats");
      return cmdStats(consoleArgs(values), ctx);
    },
  },
  ping: {
    usage: CONSOLE_USAGE,
    run: async (args, ctx) => {
      const { values, positionals } = parse(args, { port: consoleOptions.port, "dry-run": consoleOptions["dry-run"] });
      noPositionals(positionals, "ping");
      return cmdPing(consoleArgs(values), ctx);
    },
  },
  check: {
    usage: ENGINES_USAGE,
    run: async (args, ctx) => {
      const { values, positionals } = parse(args, consoleOptions);
      noPositionals(positionals, "check");
      return cmdCheck(consoleArgs(values), ctx);
    },
  },
  stage: {
    usage: ENGINES_USAGE,
    run: async (args, ctx) => {
      const { values, positionals } = parse(args, {
        test: { type: "boolean", default: false },
        midi: { type: "string" },
      });
      const test = values.test === true;
      if (test ? positionals.length > 0 : positionals.length !== 1) {
        throw new UsageError(test ? "stage --test takes no folder" : "stage takes one check folder (or plan.json)");
      }
      return cmdStage(
        { plan: positionals[0], test, match: typeof values.midi === "string" ? values.midi : undefined },
        ctx,
      );
    },
  },
  clean: {
    usage: ENGINES_USAGE,
    run: async (args, ctx) => {
      const { values, positionals } = parse(args, {
        ...consoleOptions,
        experimental: { type: "boolean", default: false },
      });
      if (positionals.length !== 1) throw new UsageError("clean takes one check folder (or plan.json)");
      return cmdClean(
        { ...consoleArgs(values), plan: positionals[0], experimental: values.experimental === true },
        ctx,
      );
    },
  },
  "rename-test": {
    usage: ENGINES_USAGE,
    run: async (args, ctx) => {
      const { values, positionals } = parse(args, consoleOptions);
      noPositionals(positionals, "rename-test");
      return cmdRenameTest(consoleArgs(values), ctx);
    },
  },
  frames: {
    usage: FRAMES_USAGE,
    run: async (args, ctx) => {
      const { positionals } = parse(args, {});
      noPositionals(positionals, "frames");
      return cmdFrames(ctx);
    },
  },
};

/** Runs `opz firmware <args>` with `ctx`; the exit code. */
export async function runFirmware(args: string[], ctx: FirmwareContext): Promise<number> {
  const [name, ...rest] = args;
  if (name === undefined) {
    ctx.io.err(USAGE);
    return 2;
  }
  if (name === "help" || name === "--help" || name === "-h") {
    const topic = rest[0];
    const sub = topic === undefined ? undefined : SUBCOMMANDS[topic];
    ctx.io.out(sub ? sub.usage : USAGE);
    return topic === undefined || sub ? 0 : 2;
  }
  const sub = Object.hasOwn(SUBCOMMANDS, name) ? SUBCOMMANDS[name] : undefined;
  if (!sub) {
    ctx.io.err("opz firmware: unknown subcommand");
    ctx.io.err(USAGE);
    return 2;
  }
  try {
    return await sub.run(rest, ctx);
  } catch (e) {
    const parseError = e instanceof Error && String((e as NodeJS.ErrnoException).code).startsWith("ERR_PARSE_ARGS");
    if (e instanceof UsageError || parseError) {
      ctx.io.err(`opz firmware ${name}: ${e.message}`);
      ctx.io.err("");
      ctx.io.err(sub.usage);
      return 2;
    }
    ctx.io.endProgress();
    ctx.io.err(`opz firmware ${name}: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

export default {
  summary: SUMMARY,
  usage: USAGE,
  run: (args: string[]) => runFirmware(args, defaultContext()),
} satisfies Command;
