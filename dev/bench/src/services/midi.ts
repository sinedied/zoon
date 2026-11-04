/** Web MIDI input for the workbench: list inputs (the OP-Z first) and listen to one. Never sends anything. */

import { type MidiEvent, parseMidi } from "../model/midi.ts";

export interface MidiInputs {
  names(): string[];
  /** Listen to one input by name (null: none); returns the name used, or null. */
  select(name: string | null, onEvent: (e: MidiEvent) => void): string | null;
  close(): void;
}

const isOpz = (name: string) => /op-?z/i.test(name);

/** MIDI access without SysEx. `onChange` runs when a device comes or goes. */
export async function openMidi(onChange: () => void): Promise<MidiInputs> {
  const access = await navigator.requestMIDIAccess({ sysex: false });
  let current: MIDIInput | null = null;
  let handler: ((e: MIDIMessageEvent) => void) | null = null;
  const inputs = () => [...access.inputs.values()];
  const stop = () => {
    if (current && handler) current.removeEventListener("midimessage", handler);
    current = null;
  };
  access.onstatechange = () => onChange();
  return {
    names: () =>
      inputs()
        .map((i) => i.name ?? i.id)
        .sort((x, y) => Number(isOpz(y)) - Number(isOpz(x)) || x.localeCompare(y)),
    select(name, onEvent) {
      stop();
      current = inputs().find((i) => (i.name ?? i.id) === name) ?? null;
      if (!current) return null;
      handler = (e: MIDIMessageEvent) => {
        const ev = e.data ? parseMidi(e.data) : null;
        if (ev) onEvent(ev);
      };
      current.addEventListener("midimessage", handler);
      return current.name ?? current.id;
    },
    close() {
      stop();
      access.onstatechange = null;
    },
  };
}
