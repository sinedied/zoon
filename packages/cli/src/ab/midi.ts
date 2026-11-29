/**
 * The only MIDI `opz ab` can send to an OP-Z: note on, note off, the parameter CCs, pitch bend and all notes off.
 *
 * SAFETY: an OP-Z takes SysEx (its file service writes projects, samples and settings), program changes (switch
 * patterns), clock and transport. None of them can be encoded here: encode() builds bytes only from the message
 * kinds below, and checkBytes(), run again on every byte string before it leaves (MidiSender.send), refuses any
 * status byte outside 0x80–0x9F, 0xB0–0xBF and 0xE0–0xEF, any data byte ≥ 0x80, any length but 3 and any CC but
 * the parameter CCs and 123. A dry run prints every message instead of sending it.
 */

/** CC 1–16: the four pages of four encoders, P1 P2 filter resonance · attack decay sustain release · LFO depth speed
 * target shape · FX1 FX2 pan level (the OP-Z's MIDI implementation). */
export const PARAM_CCS: readonly number[] = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
/** The parameter index (0–17) each CC sets. */
export const CC_PARAM: Readonly<Record<number, number>> = Object.freeze({
  1: 0,
  2: 1,
  3: 8,
  4: 9,
  5: 2,
  6: 3,
  7: 4,
  8: 5,
  9: 13,
  10: 14,
  11: 15,
  12: 16,
  13: 6,
  14: 7,
  15: 10,
  16: 11,
});
export const CC_ALL_NOTES_OFF = 123;
const ALLOWED_CCS = new Set([...PARAM_CCS, CC_ALL_NOTES_OFF]);

export type AbMidi =
  | { type: "noteOn"; channel: number; note: number; velocity: number }
  | { type: "noteOff"; channel: number; note: number }
  | { type: "cc"; channel: number; cc: number; value: number }
  | { type: "bend"; channel: number; value: number }
  | { type: "allNotesOff"; channel: number };

export class RefusedMidi extends Error {}

function int(v: number, lo: number, hi: number, what: string): number {
  if (!Number.isInteger(v) || v < lo || v > hi) throw new RefusedMidi(`${what} ${v} is outside ${lo}..${hi}`);
  return v;
}

/** The three bytes of an allowed message; channels are 1–16. */
export function encode(m: AbMidi): number[] {
  const ch = int(m.channel, 1, 16, "channel") - 1;
  switch (m.type) {
    case "noteOn":
      return [0x90 | ch, int(m.note, 0, 127, "note"), int(m.velocity, 1, 127, "velocity")];
    case "noteOff":
      return [0x80 | ch, int(m.note, 0, 127, "note"), 0];
    case "cc": {
      const cc = int(m.cc, 0, 127, "CC");
      if (!PARAM_CCS.includes(cc)) throw new RefusedMidi(`CC ${cc} is not a parameter CC (1–16)`);
      return [0xb0 | ch, cc, int(m.value, 0, 127, "CC value")];
    }
    case "bend": {
      const v = int(m.value, -8192, 8191, "bend") + 8192;
      return [0xe0 | ch, v & 0x7f, v >> 7];
    }
    case "allNotesOff":
      return [0xb0 | ch, CC_ALL_NOTES_OFF, 0];
    default:
      throw new RefusedMidi(`unknown message ${JSON.stringify(m)}`);
  }
}

/** Why `bytes` may not be sent, or null when it is one allowed message. */
export function checkBytes(bytes: readonly number[]): string | null {
  if (bytes.length !== 3) return `${bytes.length} bytes (every allowed message has 3)`;
  const [status, d1, d2] = bytes as [number, number, number];
  if (!Number.isInteger(status) || status < 0x80 || status > 0xff) return "no status byte";
  if (![d1, d2].every((d) => Number.isInteger(d) && d >= 0 && d < 0x80)) return "a data byte ≥ 0x80";
  const kind = status & 0xf0;
  if (kind === 0x80 || kind === 0x90 || kind === 0xe0) return null;
  if (kind === 0xb0) return ALLOWED_CCS.has(d1) ? null : `CC ${d1} is not allowed`;
  return `status ${status.toString(16).toUpperCase()} is not allowed (only note on/off, CC 1–16, 123, bend)`;
}

/** The parameter byte the OP-Z stores for CC value v: 2v + (v & 1) (0 → 0, 64 → 128, 127 → 255). */
export function ccByte(v: number): number {
  return 2 * v + (v & 1);
}

/** The CC value whose byte is nearest to `byte` (bytes ≡ 1 or 2 mod 4 are out of reach). */
export function ccValueFor(byte: number): number {
  let best = 0;
  for (let v = 0; v < 128; v++) if (Math.abs(ccByte(v) - byte) < Math.abs(ccByte(best) - byte)) best = v;
  return best;
}

export function describe(m: AbMidi): string {
  switch (m.type) {
    case "noteOn":
      return `ch ${m.channel} note on ${m.note} vel ${m.velocity}`;
    case "noteOff":
      return `ch ${m.channel} note off ${m.note}`;
    case "cc":
      return `ch ${m.channel} CC ${m.cc} = ${m.value} (byte ${ccByte(m.value)})`;
    case "bend":
      return `ch ${m.channel} bend ${m.value}`;
    case "allNotesOff":
      return `ch ${m.channel} all notes off`;
  }
}

/** Where bytes go: a MIDI output port, or nothing in a dry run. */
export interface MidiLink {
  send(bytes: number[]): void;
  close(): void;
}

/** Sends allowed messages only, each checked twice (encode, then checkBytes); logs every one. */
export class MidiSender {
  readonly sent: number[][] = [];
  #link: MidiLink | null;
  #log: (line: string) => void;

  /** `link` null = dry run: nothing leaves the computer. */
  constructor(link: MidiLink | null, log: (line: string) => void = () => {}) {
    this.#link = link;
    this.#log = log;
  }

  send(m: AbMidi, at?: number): void {
    const bytes = encode(m);
    const why = checkBytes(bytes);
    if (why) throw new RefusedMidi(`${describe(m)}: ${why}`);
    this.sent.push(bytes);
    const hex = bytes.map((b) => b.toString(16).padStart(2, "0")).join(" ");
    const time = at !== undefined ? `${at.toFixed(3).padStart(8)} s  ` : "";
    this.#log(`${time}${hex}  ${describe(m)}${this.#link ? "" : "  (dry run)"}`);
    this.#link?.send(bytes);
  }

  close(): void {
    this.#link?.close();
  }
}
