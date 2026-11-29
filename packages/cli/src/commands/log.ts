import { closeSync, openSync, readFileSync, writeSync } from "node:fs";
import type { TextCommand } from "@zoon/core";
import type { Command } from "../command.ts";
import { openOpz } from "../device/link.ts";
import { EXIT, guard, parse, UsageError } from "../engine/util.ts";
import { CrashNotes } from "../oslog/crash.ts";
import { findLogPort, openLogSource, portListed } from "../oslog/port.ts";
import { listen, symbolize } from "../oslog/run.ts";
import { repoEngineSymbols, Symbolizer } from "../oslog/symbols.ts";
import { sendVerboseLog } from "./verbose-log.ts";

const usage = `usage: opz log [--debug] [--port P] [--verbose] [--midi NAME] [--out FILE] [--seconds N] [--raw] [--json]
       opz log --debug-off [--midi NAME]
       opz log --symbolize FILE

Shows the OP-Z's log live, as its OS writes it (system.log's lines), from the USB serial port it has in debug mode.
A plain OP-Z has none: --debug sends the hidden text command enable-debug, and the OP-Z comes back on USB as a
composite device (audio, MIDI and that serial port). Its open MIDI and audio connections drop once while it does. The
debug flag lives in RAM: a restart clears it (and the port), so --debug sends it again when the OP-Z comes back.

Engine load errors and the CPU overload killer get notes; so do crash dumps: the exception, the address it touched,
and the engine, function and instruction it happened in (from the engines' build/<name>.elf and .lst, by memory
slot: right only if the OP-Z runs that build). A crash restarts the OP-Z from inside the exception, so its dump most
likely doesn't reach the port: it is in crash01.log (newest; update mode, systeminfo/), for opz log --symbolize.

  --debug          send enable-debug while the OP-Z shows no log port (at start, and again after each restart)
  --debug-off      send disable-debug (USB back to audio and MIDI only), then stop; listens to nothing
  --port P         the serial port (default: the only one with USB id 2367:000c)
  --verbose        ask for the verbose log after each connection (enable-verbose-log, as opz verbose-log on);
                   the OP-Z forgets it when it restarts
  --midi NAME      the MIDI ports for --debug, --debug-off and --verbose: names containing NAME (default OP-Z)
  --out FILE       also append every line to FILE as system.log stores it (for opz log --symbolize FILE)
  --seconds N      stop after N seconds (default: at ctrl-c)
  --raw            also print the bytes received, in hex (stderr)
  --json           one JSON object per line (uptimeUs, clock, module, text, notes) instead of text
  --symbolize FILE offline: the crash dumps and engine errors of a saved log (crash0N.log or system.log from update
                   mode's systeminfo/, an --out file), with their notes; opens no port

The first column is the time since the OP-Z started, in seconds; E marks the OS's error lines. Status lines go to
stderr, so stdout is the log alone. Debug mode stays on when opz log stops: --debug-off or a restart ends it.

SAFETY: the serial port is only read; nothing is ever written to it (the reader has no write path). Over USB-MIDI,
only whitelisted text commands: enable-debug, disable-debug, enable-verbose-log. Debug mode also opens a hidden debug
screen through specific keys (a signal generator among others; dev/docs/device.md). Never send enable-uart-log: it
moves this log off USB.

exit: 0 done, 1 failed, 2 usage`;

/** Sends one whitelisted text command to the OP-Z over USB-MIDI; the line to print. */
async function sendText(midi: string | undefined, command: TextCommand): Promise<string> {
  const link = await openOpz(midi, () => {});
  try {
    await link.opz.textCommand(command);
    return `${link.outPort}: sent ${command}`;
  } finally {
    await link.close();
  }
}

async function verboseWithRetry(midi: string | undefined, sleep: (ms: number) => Promise<void>): Promise<string> {
  let last: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const link = await openOpz(midi, () => {});
      try {
        return `${link.outPort}: ${await sendVerboseLog(link.opz, true)}`;
      } finally {
        await link.close();
      }
    } catch (e) {
      last = e;
      await sleep(1000);
    }
  }
  throw last;
}

const command: Command = {
  summary: "watch the OP-Z's log live over USB (debug mode); crash dumps mapped to engine code",
  usage,
  run: (args) =>
    guard(usage, async () => {
      const { values } = parse(
        args,
        {
          port: { type: "string" },
          debug: { type: "boolean", default: false },
          "debug-off": { type: "boolean", default: false },
          verbose: { type: "boolean", default: false },
          midi: { type: "string" },
          out: { type: "string" },
          seconds: { type: "string" },
          raw: { type: "boolean", default: false },
          json: { type: "boolean", default: false },
          symbolize: { type: "string" },
        },
        0,
      );
      const given = (keys: string[]) =>
        keys.filter((k) => {
          const v = values[k as keyof typeof values];
          return v !== undefined && v !== false;
        });
      const notes = new CrashNotes(new Symbolizer(repoEngineSymbols()));
      if (values.symbolize !== undefined) {
        const others = given(["port", "debug", "debug-off", "verbose", "midi", "out", "seconds", "raw", "json"]);
        if (others.length) throw new UsageError(`--symbolize works offline: drop --${others.join(", --")}`);
        for (const line of symbolize(readFileSync(values.symbolize, "latin1"), notes)) console.log(line);
        return EXIT.ok;
      }
      if (values["debug-off"]) {
        const others = given(["port", "debug", "verbose", "out", "seconds", "raw", "json"]);
        if (others.length) throw new UsageError(`--debug-off only sends disable-debug: drop --${others.join(", --")}`);
        console.log(await sendText(values.midi, "disable-debug"));
        return EXIT.ok;
      }
      if (values.midi !== undefined && !values.verbose && !values.debug) {
        throw new UsageError("--midi goes with --debug, --debug-off or --verbose");
      }
      let durationMs: number | undefined;
      if (values.seconds !== undefined) {
        const s = Number(values.seconds);
        if (!(s > 0)) throw new UsageError("--seconds takes a number of seconds above 0");
        durationMs = s * 1000;
      }
      const fd = values.out === undefined ? null : openSync(values.out, "a");
      let stop = false;
      const onInt = () => {
        stop = true;
      };
      process.once("SIGINT", onInt);
      const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
      try {
        await listen(
          {
            port: values.port,
            durationMs,
            raw: values.raw,
            json: values.json,
            verbose: values.verbose,
            debug: values.debug,
          },
          {
            findPort: () => findLogPort(),
            portListed: (path) => portListed(path),
            open: (path) => openLogSource(path),
            sendVerbose: () => verboseWithRetry(values.midi, sleep),
            sendDebug: () => sendText(values.midi, "enable-debug"),
            out: (line) => console.log(line),
            status: (line) => console.error(line),
            save: fd === null ? undefined : (line) => writeSync(fd, `${line}\n`),
            now: () => performance.now(),
            sleep,
            stopped: () => stop,
          },
          notes,
        );
      } finally {
        process.off("SIGINT", onInt);
        if (fd !== null) closeSync(fd);
      }
      if (values.debug) console.error("debug mode stays on until the OP-Z restarts, or: opz log --debug-off");
      return EXIT.ok;
    }),
};

export default command;
