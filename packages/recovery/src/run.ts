/**
 * The full dump's state and steps: the OP-Z disk picked and read, then the console's port picked, checked and read
 * through core's fullDump, then the zip made in memory and saved on demand.
 */

import { Store } from "@zoon/app/state/store.ts";
import { dumpName, fullDumpZip } from "@zoon/core/firmware/dump-zip.ts";
import { type DumpProgress, type FullDump, fullDump } from "@zoon/core/firmware/full-dump.ts";
import { type PickedDisk, pickDisk } from "./services/disk.ts";
import { opzOsRunning } from "./services/os-port.ts";
import { openLink, requestOpzPort } from "./services/serial.ts";

export type Phase = "ready" | "connecting" | "reading" | "done" | "stopped";
/** The console's state, as the navbar's dot shows it. */
export type LinkState = "away" | "connecting" | "connected" | "error";

export interface RunState {
  /** This browser has Web Serial and the folder picker. */
  supported: boolean;
  phase: Phase;
  link: LinkState;
  disk: PickedDisk | null;
  diskError: string | null;
  consoleError: string | null;
  progress: DumpProgress | null;
  /** As read so far while it runs, then the whole run. */
  dump: Readonly<FullDump> | null;
  name: string;
  zip: Blob | null;
  /** The zip was saved at least once. */
  saved: boolean;
}

export const BUILD = __APP_COMMIT__ ? `${__APP_COMMIT__.slice(0, 7)}${__APP_DEV__ ? "-dev" : ""}` : "dev";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function browserCanDump(): boolean {
  return globalThis.isSecureContext && Boolean(navigator.serial) && typeof window.showDirectoryPicker === "function";
}

export const run = new Store<RunState>({
  supported: browserCanDump(),
  phase: "ready",
  link: "away",
  disk: null,
  diskError: null,
  consoleError: null,
  progress: null,
  dump: null,
  name: dumpName(new Date()),
  zip: null,
  saved: false,
});

export async function chooseDisk(): Promise<void> {
  try {
    const disk = await pickDisk();
    if (disk) run.set({ disk, diskError: null });
  } catch (e) {
    run.set({ diskError: message(e) });
  }
}

export async function connectAndRead(): Promise<void> {
  const disk = run.value.disk;
  if (!disk) return;
  run.set({ consoleError: null });
  let port: SerialPort | null;
  try {
    port = await requestOpzPort();
  } catch (e) {
    run.set({ consoleError: message(e) });
    return;
  }
  if (!port) return;
  run.set({ phase: "connecting", link: "connecting" });
  if (await opzOsRunning()) {
    run.set({
      phase: "ready",
      link: "error",
      consoleError: "The OP-Z is running its OS: switch it off, then on while holding screen.",
    });
    return;
  }
  let link: Awaited<ReturnType<typeof openLink>>;
  try {
    link = await openLink(port);
  } catch (e) {
    run.set({ phase: "ready", link: "error", consoleError: message(e) });
    return;
  }
  const createdAt = new Date();
  run.set({ phase: "reading", link: "connected", name: dumpName(createdAt), progress: null, dump: null, zip: null });
  let dump: FullDump;
  // one render a frame at most: a busy page drains the port late
  let frame = 0;
  let latest = null as Pick<RunState, "progress" | "dump"> | null;
  const onProgress = (progress: DumpProgress, partial: Readonly<FullDump>) => {
    latest = { progress, dump: partial };
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      if (latest) run.set(latest);
    });
  };
  try {
    dump = await fullDump({ link, onProgress });
  } finally {
    cancelAnimationFrame(frame);
    await link.close();
  }
  const { name, zip } = await fullDumpZip(dump, disk.files, {
    createdAt,
    tool: "zoon recovery: full dump",
    build: BUILD,
    browser: navigator.userAgent,
  });
  run.set({
    phase: dump.error ? "stopped" : "done",
    link: dump.error ? "error" : "away",
    progress: latest?.progress ?? null,
    dump,
    name,
    zip: new Blob([zip as Uint8Array<ArrayBuffer>], { type: "application/zip" }),
    saved: false,
  });
}

export function save(): void {
  const { zip, name } = run.value;
  if (!zip) return;
  const url = URL.createObjectURL(zip);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name}.zip`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  run.set({ saved: true });
}

/** Back to the console step, the disk kept. */
export function startAgain(): void {
  run.set({ phase: "ready", link: "away", consoleError: null, progress: null, dump: null, zip: null });
}
