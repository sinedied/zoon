/**
 * Dev server only (`npm run dev`): turns the OP-Z's verbose log on or off with the whitelisted hidden text commands.
 * With it on, engine loads and CPU errors land in `system.log`, which update mode shows in `systeminfo/`
 * (dev/docs/device.md). The OP-Z doesn't report whether it is on.
 */

import type { AppController } from "../state/app.ts";

/** Offered on the dev server only: Vite sets this false in every build, so the control never ships. */
export const VERBOSE_LOG_CONTROL: boolean = import.meta.env.DEV;

export async function setVerboseLog(app: AppController, on: boolean): Promise<void> {
  const opz = app.opz;
  if (!opz) throw new Error("Connect the OP-Z first.");
  const command = on ? "enable-verbose-log" : "disable-verbose-log";
  await app.exclusive(() => opz.textCommand(command));
  app.log(
    on
      ? "sent enable-verbose-log: engine loads and CPU errors go to system.log (update mode, systeminfo/)"
      : "sent disable-verbose-log",
  );
}
