import { closeSync, openSync, readFileSync, writeSync } from "node:fs";
import type { Command } from "../command.ts";
import { openOpz } from "../device/link.ts";
import { EXIT, guard, parse, UsageError } from "../engine/util.ts";
import { CrashNotes } from "../oslog/crash.ts";
import { findLogPort, openLogSource, portListed } from "../oslog/port.ts";
import { listen, symbolize } from "../oslog/run.ts";
import { repoEngineSymbols, Symbolizer } from "../oslog/symbols.ts";
import { sendVerboseLog } from "./verbose-log.ts";

const usage = `usage: opz log [--port P] [--verbose [--midi NAME]] [--out FILE] [--seconds N] [--raw] [--json]
       opz log --symbolize FILE

Shows the OP-Z's log live, as its OS writes it (system.log's lines), from the USB serial port it has in normal mode.
Crash dumps get notes: the exception, the address it touched, and the engine, function and instruction it happened
in (from the engines' build/<name>.elf and .lst, by memory slot: right only if the OP-Z runs that build). Engine load
errors and the CPU overload killer get notes too. It keeps listening across restarts: a crash restarts the OP-Z.

  --port P         the serial port (default: the only one with USB id 2367:000c, an OP-Z in normal mode)
  --verbose        ask the OP-Z for its verbose log after each connection: the whitelisted text command
                   enable-verbose-log over USB-MIDI (as opz verbose-log on); the OP-Z forgets it when it restarts
  --midi NAME      with --verbose: the MIDI ports whose name contains NAME (default OP-Z)
  --out FILE       also append every line to FILE as system.log stores it (for opz log --symbolize FILE)
  --seconds N      stop after N seconds (default: at ctrl-c)
  --raw            also print the bytes received, in hex (stderr)
  --json           one JSON object per line (uptimeUs, clock, module, text, notes) instead of text
  --symbolize FILE offline: the crash dumps and engine errors of a saved log (crash0N.log or system.log from update
                   mode's systeminfo/, an --out file), with their notes; opens no port

The first column is the time since the OP-Z started, in seconds; E marks the OS's error lines. Status lines go to
stderr, so stdout is the log alone.

SAFETY: receive-only. The serial port is opened for reading and nothing is ever written to it (the reader has no
write path). --verbose sends one whitelisted text command over USB-MIDI. Never send enable-uart-log: it moves this
log off USB (dev/docs/device.md).

exit: 0 done, 1 failed, 2 usage`;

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
  summary: "watch the OP-Z's log live over USB (normal mode); crash dumps mapped to engine code",
  usage,
  run: (args) =>
    guard(usage, async () => {
      const { values } = parse(
        args,
        {
          port: { type: "string" },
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
      const notes = new CrashNotes(new Symbolizer(repoEngineSymbols()));
      if (values.symbolize !== undefined) {
        const others = ["port", "verbose", "midi", "out", "seconds", "raw", "json"].filter(
          (k) => values[k as keyof typeof values] !== undefined && values[k as keyof typeof values] !== false,
        );
        if (others.length) throw new UsageError(`--symbolize works offline: drop --${others.join(", --")}`);
        for (const line of symbolize(readFileSync(values.symbolize, "latin1"), notes)) console.log(line);
        return EXIT.ok;
      }
      if (values.midi !== undefined && !values.verbose) throw new UsageError("--midi goes with --verbose");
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
          { port: values.port, durationMs, raw: values.raw, json: values.json, verbose: values.verbose },
          {
            findPort: () => findLogPort(),
            portListed: (path) => portListed(path),
            open: (path) => openLogSource(path),
            sendVerbose: () => verboseWithRetry(values.midi, sleep),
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
      return EXIT.ok;
    }),
};

export default command;
