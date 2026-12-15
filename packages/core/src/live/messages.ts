/**
 * StateSync as a replica sees it: what the OP-Z (the master) sends to a connected client, decoded, and the only two
 * frames a replica sends besides the hello. Names are TE's (`StateSync`, `Sequencer::copy…State`), the bit layouts
 * TE's own copy and apply pairs [code app, Android 1.3.3; dev/docs/protocol.md § StateSync].
 *
 * zoon never sends a frame that writes: `$02`, `$07`, `$09`, `$0A`, `$0C`, `$0E` and `$10` change the open project
 * or the MIDI settings when a client sends them. A replica only says hello (`$00`), acks each bank part (`$0B`) and
 * asks for the bank again (`$08`) when it lost track of it.
 */

import { concat, readU16le, readU32le, u16le } from "../bytes.ts";
import { OpzProtocolError } from "../errors.ts";
import { GLOBAL_SIZE, type GlobalBlock, parseGlobal } from "../formats/pattern.ts";
import { frame } from "../sysex.ts";
import { inflate } from "../zlib.ts";

/** StateSync message ids. */
export const SS = {
  hello: 0x00,
  reply: 0x01,
  delta: 0x02,
  play: 0x03,
  synth: 0x04,
  position: 0x05,
  ui: 0x06,
  chain: 0x07,
  restart: 0x08,
  part: 0x09,
  lastPart: 0x0a,
  ack: 0x0b,
  global: 0x0c,
  persistent: 0x0d,
  sound: 0x0e,
  version: 0x11,
  mixer: 0x12,
  pattern: 0x13,
  module: 0x14,
  sampler: 0x19,
  samplerUi: 0x1a,
  audioVis: 0x1b,
} as const;

/** The highest StateSync id: `$00`–`$1B` are StateSync's, the file service's start at `$33`. */
export const SS_LAST = 0x1b;

/** Bytes of bank data in every part but the last (184-byte payloads: a 6-byte header, then 178). */
export const BANK_PART_DATA = 178;
/** The bank of one project: its 16 patterns. */
export const LIVE_BANK_SIZE = 342_272;

/** Ack one bank part (`$0B`): `09 00 00 00`, the transfer, the part. The next part comes only after it. */
export function bankAckFrame(transfer: number, part: number): Uint8Array {
  return frame(SS.ack, concat(Uint8Array.of(0x09, 0, 0, 0), u16le(transfer & 0xffff), u16le(part & 0xffff)));
}

/** Ask for the whole bank again (`$08`, payload ignored: TE sends `FF FF FF FF`). */
export function bankRestartFrame(): Uint8Array {
  return frame(SS.restart, Uint8Array.of(0xff, 0xff, 0xff, 0xff));
}

/** `$03` PlayState. */
export interface LivePlay {
  /** 0–15. */
  track: number;
  playing: boolean;
  /** The active track's octave (signed). */
  octave: number;
}

export function decodePlay(p: Uint8Array): LivePlay | null {
  if (p.length !== 2) return null;
  return { track: p[1]! & 0x0f, playing: (p[1]! & 0x10) !== 0, octave: (p[0]! << 24) >> 24 };
}

/** `$06` UiState: the buttons held, the parameter page, the held and selected step. */
export interface LiveUi {
  /** 0–3: the dials' page (sound, envelope, LFO, mix on an instrument track). */
  page: number;
  /** 0–15 while a step key is held, else null. */
  heldStep: number | null;
  /** The last step selected, null when none. */
  selectedStep: number | null;
  /** 0–63 while a clear (track, pattern, parameter, step component) is in progress. */
  clearProgress: number;
  shift: boolean;
  tempo: boolean;
  mixer: boolean;
  /** The screen button. */
  screen: boolean;
  stop: boolean;
  record: boolean;
  track: boolean;
  /** The project/pattern button. */
  project: boolean;
}

export function decodeUi(p: Uint8Array): LiveUi | null {
  if (p.length !== 4) return null;
  const w = readU32le(p, 0);
  const bit = (n: number) => ((w >>> n) & 1) === 1;
  const held = (w >>> 8) & 0x1f;
  const selected = (w >>> 16) & 0x1f;
  return {
    page: (w >>> 6) & 3,
    heldStep: held < 16 ? held : null,
    selectedStep: selected < 16 ? selected : null,
    clearProgress: w & 0x3f,
    shift: bit(13),
    tempo: bit(14),
    mixer: bit(15),
    screen: bit(21),
    stop: bit(22),
    record: bit(23),
    track: bit(24),
    project: bit(25),
  };
}

/** A UiState word for these values (the fake OP-Z). */
export function encodeUi(ui: LiveUi): Uint8Array {
  let w = (ui.clearProgress & 0x3f) | ((ui.page & 3) << 6);
  w |= (ui.heldStep ?? 31) << 8;
  w |= (ui.selectedStep ?? 31) << 16;
  const set = (on: boolean, n: number) => {
    if (on) w |= 1 << n;
  };
  set(ui.shift, 13);
  set(ui.tempo, 14);
  set(ui.mixer, 15);
  set(ui.screen, 21);
  set(ui.stop, 22);
  set(ui.record, 23);
  set(ui.track, 24);
  set(ui.project, 25);
  return Uint8Array.of(w & 0xff, (w >>> 8) & 0xff, (w >>> 16) & 0xff, (w >>> 24) & 0xff);
}

/** `$04` SynthState. */
export interface LiveSynth {
  /** Percent. */
  battery: number;
  /** 0–255. */
  volume: number;
  micLevel: number;
  /** Bit 0: the mic into FX1, bit 1: into FX2. */
  micEffect: number;
  micMode: boolean;
  monitoring: boolean;
  input: number;
}

export function decodeSynth(p: Uint8Array): LiveSynth | null {
  if (p.length !== 4) return null;
  const w = readU32le(p, 0);
  return {
    battery: w & 0xff,
    volume: (w >>> 8) & 0xff,
    micLevel: ((w >>> 16) & 0x0f) + 1,
    micEffect: (w >>> 20) & 3,
    monitoring: ((w >>> 22) & 1) === 1,
    input: (w >>> 24) & 0x0f,
    micMode: ((w >>> 28) & 1) === 1,
  };
}

/** `$05` PositionState: each track's current step (a correction: the replica counts between them). */
export interface LivePosition {
  steps: number[];
  /** The global step, 0–15. */
  step: number;
}

export function decodePosition(p: Uint8Array): LivePosition | null {
  if (p.length !== 17) return null;
  return { steps: Array.from(p.subarray(0, 16), (b) => b >> 4), step: p[16]! & 0x0f };
}

/** `$07` ChainState. */
export interface LiveChain {
  /** 1–10. */
  project: number;
  /** 1–16. */
  pattern: number;
  /** The chain, 1-based patterns. */
  chain: number[];
}

export function decodeChain(p: Uint8Array): LiveChain | null {
  if (p.length !== 20 || p[19]! > 9) return null;
  const length = Math.min(32, p[16]!);
  const chain: number[] = [];
  for (let i = 0; i < length; i++) chain.push(((p[i >> 1]! >> ((i & 1) * 4)) & 0x0f) + 1);
  return { project: p[19]! + 1, pattern: (p[17]! & 0x0f) + 1, chain };
}

/** A ChainState for these values (the fake OP-Z). */
export function encodeChain(chain: LiveChain): Uint8Array {
  const out = new Uint8Array(20);
  chain.chain.slice(0, 32).forEach((pattern, i) => {
    out[i >> 1]! |= ((pattern - 1) & 0x0f) << ((i & 1) * 4);
  });
  out[16] = Math.min(32, chain.chain.length);
  out[17] = ((chain.project - 1) << 4) | (chain.pattern - 1);
  out[19] = chain.project - 1;
  return out;
}

/** `$13` PatternState. */
export interface LivePatternState {
  patternCopied: number;
  projectCopied: number;
  liftMode: number;
  chainMode: boolean;
  autosave: boolean;
}

export function decodePatternState(p: Uint8Array): LivePatternState | null {
  if (p.length !== 4) return null;
  return {
    patternCopied: p[0]!,
    projectCopied: p[1]!,
    liftMode: p[2]! & 0x0f,
    chainMode: (p[2]! & 0x10) !== 0,
    autosave: (p[2]! & 0x20) !== 0,
  };
}

/** `$1B` AudioVisState: the input level and gain the sampler and the mic show. */
export function decodeAudioVis(p: Uint8Array): { inputLevel: number; inputGain: number } | null {
  if (p.length !== 4) return null;
  return { inputLevel: p[0]! & 0x0f, inputGain: p[0]! >> 4 };
}

/** `$0C`: the open project's global block, zlib. */
export function decodeGlobal(p: Uint8Array): { raw: Uint8Array; block: GlobalBlock } {
  const raw = inflate(p, GLOBAL_SIZE);
  if (raw.length !== GLOBAL_SIZE) {
    throw new OpzProtocolError(`The OP-Z sent a global block of ${raw.length} bytes.`, { deviceChange: "none" });
  }
  return { raw, block: parseGlobal(raw) };
}

/** `$0E`: a track and its 18 parameter bytes in the active pattern. */
export function decodeSound(p: Uint8Array): { track: number; bytes: number[] } | null {
  if (p.length !== 19 || p[0]! > 15) return null;
  return { track: p[0]!, bytes: Array.from(p.subarray(1)) };
}

/** `$09`/`$0A`: one part of the bank's zlib stream. */
export interface BankPart {
  /** project × 16 + pattern, 0-based: the active pattern when the transfer started. */
  address: number;
  /** The master's change counter at the transfer: deltas continue from it. */
  transfer: number;
  part: number;
  data: Uint8Array;
  last: boolean;
}

export function decodeBankPart(id: number, p: Uint8Array): BankPart | null {
  const last = id === SS.lastPart;
  if (p.length < 6 || p.length > 6 + BANK_PART_DATA || (!last && p.length !== 6 + BANK_PART_DATA)) return null;
  return {
    address: readU16le(p, 0),
    transfer: readU16le(p, 2),
    part: readU16le(p, 4),
    data: p.subarray(6),
    last,
  };
}

/** One record of a `$02` delta: a change the master made, numbered. */
export interface DeltaRecord {
  timestamp: number;
  /** project × 16 + pattern, 0-based. */
  address: number;
  /**
   * 0: `data` written at `offset` of that pattern. 1 clear track, 2 clear pattern, 3 rotate trigs, 4 copy step, 5
   * clear step, 6 copy pattern: operations a replica replays (zoon asks for the bank again instead).
   */
  type: number;
  offset: number;
  data: Uint8Array;
}

/** The records of a `$02`: `u16 timestamp, u16 offset, u8 pattern, u8 length, u8 type`, then `length` bytes. */
export function decodeDeltas(p: Uint8Array): DeltaRecord[] | null {
  const out: DeltaRecord[] = [];
  let at = 0;
  while (at < p.length) {
    if (at + 7 > p.length) return null;
    const length = p[at + 5]!;
    if (at + 7 + length > p.length) return null;
    out.push({
      timestamp: readU16le(p, at),
      offset: readU16le(p, at + 2),
      address: p[at + 4]!,
      type: p[at + 6]!,
      data: p.slice(at + 7, at + 7 + length),
    });
    at += 7 + length;
  }
  return out;
}

/** One delta record as the master writes it (the fake OP-Z). */
export function encodeDelta(record: DeltaRecord): Uint8Array {
  return concat(
    u16le(record.timestamp & 0xffff),
    u16le(record.offset),
    Uint8Array.of(record.address, record.data.length, record.type),
    record.data,
  );
}
