import type { Opz } from "@zoon/core";
import type { Command } from "../command.ts";
import { openOpz } from "../device/link.ts";
import { EXIT, guard, parse, UsageError } from "../engine/util.ts";

const usage = `usage: opz verbose-log on|off [--midi NAME]

Asks the OP-Z to log more, or stop: with it on, engine loads and CPU errors land in system.log, which update mode
shows in systeminfo/ (hold screen at power-on; dev/docs/device.md). The OP-Z doesn't say whether it is on, and
forgets it when it restarts: send it again after a restart.

  --midi NAME   the MIDI ports whose name contains NAME (default OP-Z)

SAFETY: sends one whitelisted text command (enable-verbose-log or disable-verbose-log) through @zoon/core's file
service; it changes no file on the OP-Z. Close teenage engineering's OP-Z app first.

exit: 0 sent, 1 failed (no OP-Z, no answer), 2 usage`;

/** Sends the verbose-log text command; returns the line to print. */
export async function sendVerboseLog(opz: Opz, on: boolean): Promise<string> {
  const command = on ? "enable-verbose-log" : "disable-verbose-log";
  await opz.textCommand(command);
  return on
    ? "sent enable-verbose-log: engine loads and CPU errors go to system.log (update mode, systeminfo/)"
    : "sent disable-verbose-log";
}

const command: Command = {
  summary: "turn the OP-Z's verbose log (system.log) on or off over USB-MIDI",
  usage,
  run: (args) =>
    guard(usage, async () => {
      const { values, positionals } = parse(args, { midi: { type: "string" } }, 1);
      const state = positionals[0];
      if (state !== "on" && state !== "off") throw new UsageError("say on or off");
      const link = await openOpz(values.midi, () => {});
      try {
        console.log(`${link.outPort}: ${await sendVerboseLog(link.opz, state === "on")}`);
      } finally {
        await link.close();
      }
      return EXIT.ok;
    }),
};

export default command;
