/**
 * MIDI from a controller, the OP-Z first: notes, its encoder CCs and pitch bend, routed to the workbench by channel.
 * Pure parsing and routing; the Web MIDI glue is in services/midi.ts. Input only: the workbench never sends MIDI.
 */

import { CC_PARAMS, ccToByte, TRACK } from "./params.ts";

export type MidiEvent =
  | { type: "note"; channel: number; note: number; velocity: number }
  | { type: "cc"; channel: number; cc: number; value: number }
  | { type: "bend"; channel: number; value: number };

/** One MIDI message (running status is resolved by the browser). Note-on with velocity 0 is a note-off. */
export function parseMidi(data: ArrayLike<number>): MidiEvent | null {
  const status = data[0] ?? 0;
  const channel = status & 0x0f;
  const a = (data[1] ?? 0) & 0x7f;
  const b = (data[2] ?? 0) & 0x7f;
  switch (status & 0xf0) {
    case 0x90:
      return { type: "note", channel, note: a, velocity: b };
    case 0x80:
      return { type: "note", channel, note: a, velocity: 0 };
    case 0xb0:
      return { type: "cc", channel, cc: a, value: b };
    case 0xe0:
      return { type: "bend", channel, value: ((b << 7) | a) - 8192 };
    default:
      return null;
  }
}

export type MidiAction =
  | { kind: "note"; note: number; velocity: number }
  | { kind: "param"; track: number; index: number; value: number }
  | { kind: "bend"; cents: number };

/**
 * What a MIDI event does in the workbench. The OP-Z sends each track on its own channel (1 kick … 8 chord, 9 FX1,
 * 10 FX2): notes play when their channel is `track`, the track the keys play (the engine's, or the lead when an effect
 * is under test and a synth plays into it), or always with `omni`; encoder CCs 1–16 move the matching parameter of
 * that track or of FX1/FX2; pitch bend is ±200 cents like the OP-Z's.
 */
export function routeMidi(e: MidiEvent, opts: { track: number; omni: boolean }): MidiAction | null {
  const mine = e.channel === opts.track;
  if (e.type === "note") return mine || opts.omni ? { kind: "note", note: e.note, velocity: e.velocity } : null;
  if (e.type === "bend") {
    return mine || opts.omni ? { kind: "bend", cents: Math.round((e.value / 8192) * 200) } : null;
  }
  const index = CC_PARAMS[e.cc];
  if (index === undefined) return null;
  if (mine || e.channel === TRACK.fx1 || e.channel === TRACK.fx2) {
    return { kind: "param", track: e.channel, index, value: ccToByte(e.value) };
  }
  return null;
}

export type MidiStatus = "off" | "on" | "unsupported" | "denied";

/** The nav bar's short MIDI status: what is connected, or why nothing can be. */
export function midiLabel(status: MidiStatus, inputs: readonly string[]): string {
  switch (status) {
    case "off":
      return "midi…";
    case "unsupported":
      return "no web midi";
    case "denied":
      return "midi blocked";
    default:
      if (!inputs.length) return "no midi";
      return `midi: ${inputs[0]}${inputs.length > 1 ? ` +${inputs.length - 1}` : ""}`;
  }
}
