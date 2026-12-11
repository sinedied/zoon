/**
 * `opz log`'s two jobs: listen to the OP-Z's log port (debug mode) and print each line as it comes, with notes on
 * crash dumps and engine errors, staying on across restarts; or annotate the dumps in a saved log, offline.
 */

import { FrameReader } from "@zoon/core/firmware/protocol.ts";
import type { CrashNotes } from "./crash.ts";
import { isDumpLine } from "./crash.ts";
import { decodeLogFrame, formatLine, type OsLogLine, parseLine } from "./line.ts";
import type { LogSource } from "./port.ts";

export interface ListenOptions {
  /** The port to use; else the one findPort() finds, each time the OP-Z comes back. */
  port?: string;
  /** Stop after this long (ms); else at stopped(). */
  durationMs?: number;
  raw: boolean;
  json: boolean;
  /** Ask for the verbose log after every connection (the OP-Z forgets it when it restarts). */
  verbose: boolean;
  /** Send enable-debug while the OP-Z has no log port (the flag, and with it the port, is gone after a restart). */
  debug?: boolean;
}

export interface ListenDeps {
  findPort(): Promise<string | null>;
  portListed(path: string): Promise<boolean>;
  open(path: string): Promise<LogSource>;
  sendVerbose(): Promise<string>;
  /** Sends enable-debug over USB-MIDI; throws when there is no OP-Z MIDI port. */
  sendDebug(): Promise<string>;
  /** A log line (stdout). */
  out(line: string): void;
  /** Status lines (stderr), so stdout stays the log. */
  status(line: string): void;
  /** Appends a line to --out's file, as system.log stores it. */
  save?(line: string): void;
  now(): number;
  sleep(ms: number): Promise<void>;
  stopped(): boolean;
}

/** How long one read waits, and how often a missing port is looked for again. */
export const POLL_MS = 200;
export const RETRY_MS = 500;
/** How often --debug sends enable-debug again while the log port doesn't show (the OP-Z re-enumerates in ~1 s). */
export const DEBUG_RETRY_MS = 5000;

const NOTE_INDENT = " ".repeat(12);

function hexBytes(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(" ");
}

export function printLine(l: OsLogLine, notes: CrashNotes, o: Pick<ListenOptions, "json">, d: ListenDeps): void {
  const extra = notes.annotate(l.module, l.text);
  if (o.json) d.out(JSON.stringify({ ...l, notes: extra }));
  else {
    d.out(formatLine(l));
    for (const n of extra) d.out(`${NOTE_INDENT}→ ${n}`);
  }
  d.save?.(l.line);
}

/** Listens until stopped() or the duration ends; reconnects when the port goes and comes back. */
export async function listen(o: ListenOptions, d: ListenDeps, notes: CrashNotes): Promise<void> {
  const end = o.durationMs === undefined ? Number.POSITIVE_INFINITY : d.now() + o.durationMs;
  const running = () => !d.stopped() && d.now() < end;
  let connections = 0;
  let waiting = false;
  let lastDebug = Number.NEGATIVE_INFINITY;
  let debugFailed = false;
  while (running()) {
    const path = o.port ?? (await d.findPort());
    if (path === null || (o.port !== undefined && !(await d.portListed(o.port)))) {
      if (!waiting) {
        d.status(
          o.debug
            ? "waiting for the OP-Z's log port (debug mode, USB 2367:000c with a serial port) …"
            : "waiting for the OP-Z's log port: it has one in debug mode only (opz log --debug) …",
        );
      }
      waiting = true;
      if (o.debug && d.now() - lastDebug >= DEBUG_RETRY_MS) {
        lastDebug = d.now();
        try {
          d.status(await d.sendDebug());
          debugFailed = false;
        } catch (e) {
          if (!debugFailed) d.status(`enable-debug not sent yet: ${(e as Error).message}`);
          debugFailed = true;
        }
      }
      await d.sleep(RETRY_MS);
      continue;
    }
    let source: LogSource;
    try {
      source = await d.open(path);
    } catch (e) {
      if (!waiting) d.status(`can't open ${path} yet: ${(e as Error).message}`);
      waiting = true;
      await d.sleep(RETRY_MS);
      continue;
    }
    waiting = false;
    lastDebug = Number.NEGATIVE_INFINITY;
    const until = Number.isFinite(end) ? `for ${Math.round(o.durationMs! / 1000)} s` : "ctrl-c stops";
    d.status(`--- ${connections ? "back on" : "listening on"} ${path} (${until}) ---`);
    connections++;
    if (o.verbose) {
      try {
        d.status(await d.sendVerbose());
      } catch (e) {
        d.status(`verbose log not turned on: ${(e as Error).message}`);
      }
    }
    const reader = new FrameReader();
    try {
      while (running()) {
        const chunk = await source.read(POLL_MS);
        if (chunk === null) {
          d.status(
            "--- the port is gone (the OP-Z restarting, switched off or unplugged): waiting for it. After a crash, " +
              "its dump is in crash01.log (update mode, systeminfo/): opz log --symbolize <file> ---",
          );
          break;
        }
        if (chunk.length === 0) continue;
        if (o.raw) d.status(`<< ${hexBytes(chunk)}`);
        reader.feed(chunk);
        for (const frame of reader.take()) {
          const line = decodeLogFrame(frame);
          if (line.line.trim()) printLine(line, notes, o, d);
        }
      }
    } finally {
      await source.close();
    }
  }
}

/**
 * The crash dumps and annotated lines of a saved log (crash0N.log, system.log, an --out file), with their line
 * numbers and notes; a message when there is none.
 */
export function symbolize(text: string, notes: CrashNotes): string[] {
  const out: string[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.replace(/\0+$/, "");
    const { module, text: body } = parseLine(line);
    const extra = notes.annotate(module, body);
    if (extra.length === 0 && !isDumpLine(module, body)) return;
    out.push(`${String(i + 1).padStart(6)}: ${line}`);
    for (const n of extra) out.push(`${NOTE_INDENT}→ ${n}`);
  });
  if (out.length === 0) out.push("no crash dump and no engine error in this log");
  return out;
}
