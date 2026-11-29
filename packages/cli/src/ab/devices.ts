/**
 * The OP-Z's USB-MIDI input (our output) through CoreMIDI/ALSA/WinMM (`@julusian/midi`, loaded only when a port is
 * opened) and its USB audio output (our input) through ffmpeg. Nothing here sends anything by itself: bytes reach
 * MIDI only through MidiSender (midi.ts), which refuses everything but notes, parameter CCs and bend.
 */

import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import type { MidiLink } from "./midi.ts";

export class DeviceError extends Error {}

type MidiPort = {
  getPortCount(): number;
  getPortName(i: number): string;
  openPort(i: number): void;
  closePort(): void;
};

export type MidiModule = {
  Output: new () => MidiPort & { sendMessage(bytes: number[]): void };
  Input: new () => MidiPort & {
    ignoreTypes(sysex: boolean, timing: boolean, activeSensing: boolean): void;
    on(event: "message", listener: (deltaTime: number, message: number[]) => void): void;
  };
};

export async function midiModule(): Promise<MidiModule> {
  try {
    const m = (await import("@julusian/midi")) as unknown as MidiModule & { default?: MidiModule };
    return m.default ?? m;
  } catch (e) {
    throw new DeviceError(`no MIDI support (@julusian/midi): ${(e as Error).message}; run npm install`);
  }
}

/** The MIDI output ports' names. */
export async function midiOutputs(): Promise<string[]> {
  const { Output } = await midiModule();
  const o = new Output();
  const names = Array.from({ length: o.getPortCount() }, (_, i) => o.getPortName(i));
  o.closePort();
  return names;
}

/** The one output whose name contains `match` (default "OP-Z"); otherwise an error listing them. */
export function pickPort(names: readonly string[], match = "OP-Z"): number {
  const hits = names.flatMap((n, i) => (n.toLowerCase().includes(match.toLowerCase()) ? [i] : []));
  if (hits.length === 1) return hits[0]!;
  const list = names.length ? names.map((n) => `"${n}"`).join(", ") : "none";
  throw new DeviceError(
    `${hits.length ? "more than one" : "no"} MIDI output matches "${match}" (outputs: ${list}); plug the OP-Z in, or pass --midi NAME`,
  );
}

export async function openMidiOutput(match?: string): Promise<{ name: string; link: MidiLink }> {
  const { Output } = await midiModule();
  const o = new Output();
  const names = Array.from({ length: o.getPortCount() }, (_, i) => o.getPortName(i));
  const i = pickPort(names, match);
  o.openPort(i);
  return {
    name: names[i]!,
    link: {
      send: (bytes) => o.sendMessage(bytes),
      close: () => o.closePort(),
    },
  };
}

export interface AudioInput {
  index: number;
  name: string;
}

/** ffmpeg's AVFoundation audio devices, from `ffmpeg -f avfoundation -list_devices true -i ""`. */
export function parseAvfoundationList(text: string): AudioInput[] {
  const out: AudioInput[] = [];
  let audio = false;
  for (const line of text.split("\n")) {
    if (/AVFoundation audio devices/.test(line)) audio = true;
    else if (/AVFoundation video devices/.test(line)) audio = false;
    else if (audio) {
      const m = /\]\s*\[(\d+)\]\s*(.+)$/.exec(line);
      if (m) out.push({ index: Number(m[1]), name: m[2]!.trim() });
    }
  }
  return out;
}

export function ffmpegPath(): string {
  return process.env.OPZ_FFMPEG ?? "ffmpeg";
}

export function audioInputs(): AudioInput[] {
  if (process.platform !== "darwin") throw new DeviceError("audio capture uses ffmpeg's avfoundation: macOS only");
  const r = spawnSync(ffmpegPath(), ["-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", ""], {
    encoding: "utf8",
  });
  if (r.error) throw new DeviceError(`ffmpeg not found (${r.error.message}): brew install ffmpeg, or set OPZ_FFMPEG`);
  return parseAvfoundationList(`${r.stdout}\n${r.stderr}`);
}

export function pickAudio(list: readonly AudioInput[], match = "OP-Z"): AudioInput {
  const hits = list.filter((d) => d.name.toLowerCase().includes(match.toLowerCase()));
  if (hits.length === 1) return hits[0]!;
  const names = list.length ? list.map((d) => `[${d.index}] "${d.name}"`).join(", ") : "none";
  throw new DeviceError(
    `${hits.length ? "more than one" : "no"} audio input matches "${match}" (inputs: ${names}); plug the OP-Z in, or pass --audio NAME`,
  );
}

/** A running capture: ffmpeg writes 24-bit PCM at the device's own rate and channel count. */
export interface Capture {
  /** Resolves once ffmpeg reports that it is reading the device. */
  started: Promise<void>;
  /** Resolves when ffmpeg exits (after `seconds`, or stop()). */
  done: Promise<void>;
  stop(): void;
}

export function startCapture(input: AudioInput, seconds: number, wavPath: string): Capture {
  const args = ["-hide_banner", "-nostdin", "-f", "avfoundation", "-i", `:${input.index}`];
  args.push("-t", String(seconds), "-c:a", "pcm_s24le", "-y", wavPath);
  const p: ChildProcess = spawn(ffmpegPath(), args, { stdio: ["ignore", "ignore", "pipe"] });
  let log = "";
  let markStarted: () => void = () => {};
  const started = new Promise<void>((res) => {
    markStarted = res;
  });
  p.stderr?.on("data", (d: Buffer) => {
    log += d.toString();
    if (/Output #0|size=/.test(log)) markStarted();
  });
  const done = new Promise<void>((res, rej) => {
    p.on("error", (e) => rej(new DeviceError(`ffmpeg: ${e.message}`)));
    p.on("exit", (code) => {
      markStarted();
      if (code === 0 || code === 255) res();
      else rej(new DeviceError(`ffmpeg exited with ${code}:\n${log.split("\n").slice(-8).join("\n")}`));
    });
  });
  return { started, done, stop: () => p.kill("SIGINT") };
}
