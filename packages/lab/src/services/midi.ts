/**
 * Web MIDI input for the workbench: every input listened to, as devices are plugged in or out (an OP-Z on USB, or any
 * controller, just works). Never sends anything, never asks for SysEx.
 */

import { type MidiEvent, parseMidi } from "../model/midi.ts";

/** What the service needs of a MIDIAccess (a fake in tests). */
export interface MidiAccessLike {
  inputs: { values(): Iterable<MidiInputLike> };
  onstatechange: ((e: Event) => void) | null;
}

export interface MidiInputLike {
  id: string;
  name: string | null;
  state?: string;
  addEventListener(type: "midimessage", listener: (e: MIDIMessageEvent) => void): void;
  removeEventListener(type: "midimessage", listener: (e: MIDIMessageEvent) => void): void;
}

export interface MidiConnection {
  /** The inputs listened to, the OP-Z first. */
  names(): string[];
  close(): void;
}

const isOpz = (name: string) => /op-?z/i.test(name);

/** Input names, an OP-Z first, then alphabetical. */
export function sortInputs(names: readonly string[]): string[] {
  return [...names].sort((x, y) => Number(isOpz(y)) - Number(isOpz(x)) || x.localeCompare(y));
}

/**
 * Listen to every connected input of `access`, and again whenever one comes or goes (`statechange`). `onEvent` gets
 * every parsed message, `onChange` the input names after each change (and once at the start).
 */
export function listenAll(
  access: MidiAccessLike,
  onEvent: (e: MidiEvent) => void,
  onChange: (names: string[]) => void,
): MidiConnection {
  const attached = new Map<MidiInputLike, (e: MIDIMessageEvent) => void>();
  const names = () => sortInputs([...attached.keys()].map((i) => i.name ?? i.id));
  const sync = () => {
    const live = new Set([...access.inputs.values()].filter((i) => i.state !== "disconnected"));
    for (const [input, handler] of attached) {
      if (live.has(input)) continue;
      input.removeEventListener("midimessage", handler);
      attached.delete(input);
    }
    for (const input of live) {
      if (attached.has(input)) continue;
      const handler = (e: MIDIMessageEvent) => {
        const ev = e.data ? parseMidi(e.data) : null;
        if (ev) onEvent(ev);
      };
      input.addEventListener("midimessage", handler);
      attached.set(input, handler);
    }
    onChange(names());
  };
  access.onstatechange = () => sync();
  sync();
  return {
    names,
    close() {
      access.onstatechange = null;
      for (const [input, handler] of attached) input.removeEventListener("midimessage", handler);
      attached.clear();
    },
  };
}

/** Ask for MIDI (no SysEx) and listen to every input; rejects when the browser has no Web MIDI or it is refused. */
export async function connectMidi(
  onEvent: (e: MidiEvent) => void,
  onChange: (names: string[]) => void,
): Promise<MidiConnection> {
  if (!("requestMIDIAccess" in navigator)) throw new Error("unsupported");
  const access = await navigator.requestMIDIAccess({ sysex: false });
  return listenAll(access as unknown as MidiAccessLike, onEvent, onChange);
}
