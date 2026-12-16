/** Web MIDI: find the OP-Z's ports and turn them into an `@zoon/core` Transport. */

import { MessageQueue } from "@zoon/core";
import type { DeviceLink } from "./link.ts";

export interface MidiPortPair {
  id: string;
  name: string;
  input: MIDIInput;
  output: MIDIOutput;
  isOpz: boolean;
}

export async function requestMidi(): Promise<MIDIAccess> {
  try {
    return await navigator.requestMIDIAccess({ sysex: true });
  } catch (e) {
    const name = (e as DOMException).name;
    if (name === "SecurityError" || name === "NotAllowedError") {
      throw new Error(
        "MIDI access was refused. Allow MIDI (with SysEx) for this site in the browser's site settings, then try again.",
      );
    }
    throw new Error(`This browser could not open MIDI (${(e as Error).message}).`);
  }
}

function base(name: string): string {
  return name
    .replace(/\s*(MIDI\s*)?(in|out|input|output)(\s*\d+)?$/i, "")
    .trim()
    .toLowerCase();
}

/** Pairs inputs with outputs of the same device; the OP-Z first. */
export function listPorts(access: MIDIAccess): MidiPortPair[] {
  const outputs = [...access.outputs.values()];
  const pairs: MidiPortPair[] = [];
  for (const input of access.inputs.values()) {
    const name = input.name ?? "MIDI device";
    const output =
      outputs.find((o) => o.name === input.name && o.manufacturer === input.manufacturer) ??
      outputs.find((o) => base(o.name ?? "") === base(name));
    if (!output) continue;
    pairs.push({ id: `${input.id}|${output.id}`, name, input, output, isOpz: /op-?z/i.test(name) });
  }
  return pairs.sort((a, b) => Number(b.isOpz) - Number(a.isOpz) || a.name.localeCompare(b.name));
}

export async function openPort(access: MIDIAccess, pair: MidiPortPair): Promise<DeviceLink> {
  await pair.input.open();
  await pair.output.open();
  const queue = new MessageQueue((message) => pair.output.send(message));
  const midiListeners: Array<(message: Uint8Array) => void> = [];
  const onMessage = (event: MIDIMessageEvent) => {
    if (!event.data) return;
    if (event.data[0] === 0xf0) queue.push(new Uint8Array(event.data));
    else if (event.data[0]! < 0xf0) for (const l of midiListeners) l(new Uint8Array(event.data));
  };
  pair.input.addEventListener("midimessage", onMessage);
  const lostListeners: Array<() => void> = [];
  const onState = (event: MIDIConnectionEvent) => {
    if (event.port?.id === pair.input.id && event.port.state === "disconnected") {
      for (const l of lostListeners.splice(0)) l();
    }
  };
  access.addEventListener("statechange", onState);
  return {
    transport: queue,
    name: pair.name,
    onLost: (listener) => lostListeners.push(listener),
    onMidi: (listener) => midiListeners.push(listener),
    close() {
      pair.input.removeEventListener("midimessage", onMessage);
      access.removeEventListener("statechange", onState);
      queue.close?.();
      pair.input.close().catch(() => {});
      pair.output.close().catch(() => {});
    },
  };
}
