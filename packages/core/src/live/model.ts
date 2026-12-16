/**
 * The OP-Z's live state as a StateSync replica keeps it: the open project's bank (its 16 patterns), kept current
 * from the master's deltas and track sounds, and the small states (play, UI, synth, chain, mixer, position). Pure:
 * `apply()` takes one frame and returns what changed and the frames to send back (bank acks, a request for the bank
 * again). The session does the I/O ([session.ts](./session.ts)).
 */

import { concat } from "../bytes.ts";
import { OpzProtocolError } from "../errors.ts";
import {
  bankPattern,
  type GlobalBlock,
  PATTERN_LAYOUT,
  PATTERN_SIZE,
  PATTERN_TRACKS,
  type PatternNote,
  type PatternStep,
  type PatternTrackRecord,
  patternMutes,
  patternNotes,
  patternRegion,
  patternSends,
  patternSound,
  patternStep,
  patternTrack,
  patternTrigs,
  SOUND_BYTES,
} from "../formats/pattern.ts";
import { type DeviceIdentity, decodeIdentity } from "../statesync.ts";
import type { Frame } from "../sysex.ts";
import { inflate } from "../zlib.ts";
import {
  bankAckFrame,
  bankRestartFrame,
  type DeltaRecord,
  decodeAudioVis,
  decodeBankPart,
  decodeChain,
  decodeDeltas,
  decodeGlobal,
  decodeModule,
  decodePatternState,
  decodePlay,
  decodePosition,
  decodeSampler,
  decodeSamplerUi,
  decodeSound,
  decodeSynth,
  decodeUi,
  decodeVizPart,
  LIVE_BANK_SIZE,
  type LiveChain,
  type LiveModule,
  type LivePatternState,
  type LivePlay,
  type LivePosition,
  type LiveSampler,
  type LiveSamplerUi,
  type LiveSynth,
  type LiveUi,
  SAMPLE_VIZ_SIZE,
  SS,
  vizAckFrame,
  vizRequestFrame,
} from "./messages.ts";

/** What a frame changed, for listeners to redraw only that. */
export type LiveTopic =
  | "connection"
  | "identity"
  | "bank"
  | "transfer"
  | "chain"
  | "global"
  | "play"
  | "ui"
  | "synth"
  | "position"
  | "mixer"
  | "pattern-state"
  | "audio"
  | "module"
  | "sampler"
  | "viz"
  | "sounds"
  | "tracks"
  | "steps"
  | "mix";

/** One parameter byte of a track's sound in the active pattern that changed. */
export interface ParamChange {
  track: number;
  index: number;
  from: number;
  to: number;
}

export interface LiveUpdate {
  topics: LiveTopic[];
  params: ParamChange[];
  /**
   * Frames to send to the OP-Z: only bank acks (`$0B`), requests for the bank again (`$08`), for the sampler's waveform
   * picture (`$15`) and its parts' acks (`$17`).
   */
  send: Uint8Array[];
}

/** A track's current sound: its 18 bytes in the active pattern, a held step's locks over them. */
export interface LiveSound {
  bytes: number[];
  /** Per byte: it comes from the held step's lock. */
  locked: boolean[];
}

interface Transfer {
  transfer: number;
  address: number;
  chunks: Uint8Array[];
  next: number;
}

/** Seconds between two requests for the bank again, so a stream of late deltas doesn't flood the OP-Z. */
const RESTART_GAP = 2;
/** Delta records kept while the bank is on its way. */
const PENDING_MAX = 4096;

export class LiveModel {
  /** The OP-Z answered our hello (`$01`). */
  connected = false;
  identity: DeviceIdentity | null = null;
  chain: LiveChain | null = null;
  /** The open project's 16 patterns (342,272 bytes), once a transfer finished. */
  bank: Uint8Array | null = null;
  /** The project (1–10) the bank holds. */
  bankProject: number | null = null;
  /** The master's change counter the bank is at. */
  stamp: number | null = null;
  /** The bank lost track of the master: a new one is asked for. */
  stale = false;
  /** Parts received of the transfer in progress (0 when none). */
  transferParts = 0;
  global: { raw: Uint8Array; block: GlobalBlock } | null = null;
  play: LivePlay | null = null;
  ui: LiveUi | null = null;
  synth: LiveSynth | null = null;
  position: (LivePosition & { at: number }) | null = null;
  mixer: Uint8Array | null = null;
  patternState: LivePatternState | null = null;
  audio: { inputLevel: number; inputGain: number } | null = null;
  module: LiveModule | null = null;
  sampler: LiveSampler | null = null;
  samplerUi: LiveSamplerUi | null = null;
  /** The sampler's waveform picture: the active track's sample pack's amplitude, 8192 bytes. */
  viz: Uint8Array | null = null;
  /** Raw states zoon keeps but doesn't decode: `$0D` persistent. */
  readonly raw = new Map<number, Uint8Array>();
  /** Frames received, by id. */
  readonly counts = new Map<number, number>();
  /** Delta records applied, and those that made the bank stale. */
  deltas = 0;
  resyncs = 0;
  private transfer: Transfer | null = null;
  private pending: DeltaRecord[] = [];
  private restartAt = Number.NEGATIVE_INFINITY;
  /** The picture's parts on their way (null when none), and whether this session asked for one yet. */
  private vizParts: Uint8Array[] | null = null;
  private vizAsked = false;

  /** The active pattern, 0–15 (from ChainState). */
  get patternIndex(): number | null {
    return this.chain === null ? null : this.chain.pattern - 1;
  }

  /** The active pattern's bytes, when the bank holds the open project. */
  activePattern(): Uint8Array | null {
    const p = this.patternIndex;
    if (this.bank === null || p === null || this.chain?.project !== this.bankProject) return null;
    return bankPattern(this.bank, p);
  }

  get activeTrack(): number | null {
    return this.play?.track ?? null;
  }

  /** A track's current sound, null before the bank. */
  sound(track: number): LiveSound | null {
    const pattern = this.activePattern();
    if (pattern === null) return null;
    const bytes = patternSound(pattern, track);
    const locked = new Array<boolean>(SOUND_BYTES).fill(false);
    const held = this.ui?.heldStep ?? null;
    if (held !== null && track === this.activeTrack) {
      const step = patternStep(pattern, track, held);
      step.locked.forEach((on, i) => {
        if (on) {
          bytes[i] = step.locks[i]!;
          locked[i] = true;
        }
      });
    }
    return { bytes, locked };
  }

  track(track: number): PatternTrackRecord | null {
    const pattern = this.activePattern();
    return pattern === null ? null : patternTrack(pattern, track);
  }

  trigs(track: number): boolean[] | null {
    const pattern = this.activePattern();
    return pattern === null ? null : patternTrigs(pattern, track);
  }

  step(track: number, step: number): PatternStep | null {
    const pattern = this.activePattern();
    return pattern === null ? null : patternStep(pattern, track, step);
  }

  notes(track: number, step: number): PatternNote[] | null {
    const pattern = this.activePattern();
    return pattern === null ? null : patternNotes(pattern, track, step);
  }

  mutes(): number[] | null {
    const pattern = this.activePattern();
    return pattern === null ? null : patternMutes(pattern);
  }

  sends(): { tape: number; master: number } | null {
    const pattern = this.activePattern();
    return pattern === null ? null : patternSends(pattern);
  }

  /**
   * Each track's step now: the last PositionState, counted on at the tempo while playing (a step of length L lasts
   * L sixteenths), wrapped at the track's step count. Null before a position or the bank.
   */
  playhead(now: number): number[] | null {
    const pos = this.position;
    if (pos === null) return null;
    const tempo = this.global?.block.tempo ?? 120;
    const sixteenths = this.play?.playing ? Math.floor(((now - pos.at) * tempo * 4) / 60) : 0;
    return pos.steps.map((s, t) => {
      const rec = this.track(t);
      const count = rec && rec.stepCount > 0 ? rec.stepCount : 16;
      const length = rec && rec.stepLength > 0 ? rec.stepLength : 1;
      return (s + Math.floor(sixteenths / length)) % count;
    });
  }

  /** The bank is out of date: ask for it again (at most every 2 s). */
  private resync(now: number, send: Uint8Array[]): void {
    this.stale = true;
    this.transfer = null;
    this.transferParts = 0;
    if (now - this.restartAt < RESTART_GAP) return;
    this.restartAt = now;
    this.resyncs += 1;
    send.push(bankRestartFrame());
  }

  /** Ask for the bank again now (the session: none came, or the project changed). */
  requestBank(now: number): Uint8Array[] {
    const send: Uint8Array[] = [];
    this.resync(now, send);
    return send;
  }

  /** A new StateSync session: everything the master said before is gone. */
  reset(): void {
    this.connected = false;
    this.stamp = null;
    this.stale = false;
    this.transfer = null;
    this.transferParts = 0;
    this.pending = [];
    this.restartAt = Number.NEGATIVE_INFINITY;
    this.vizParts = null;
    this.vizAsked = false;
  }

  apply(f: Frame, now: number): LiveUpdate {
    const topics: LiveTopic[] = [];
    const params: ParamChange[] = [];
    const send: Uint8Array[] = [];
    this.counts.set(f.id, (this.counts.get(f.id) ?? 0) + 1);
    const p = f.payload;
    switch (f.id) {
      case SS.reply:
        if (!this.connected) topics.push("connection");
        this.connected = true;
        break;
      case SS.version: {
        const identity = decodeIdentity(p);
        if (identity !== null) {
          this.identity = identity;
          topics.push("identity");
        }
        break;
      }
      case SS.chain: {
        const chain = decodeChain(p);
        if (chain === null) break;
        const before = this.sounds();
        this.chain = chain;
        topics.push("chain");
        if (this.bank !== null && chain.project !== this.bankProject) this.stale = true;
        this.diffSounds(before, params, topics);
        break;
      }
      case SS.part:
      case SS.lastPart:
        this.onPart(f.id, p, now, topics, params, send);
        break;
      case SS.delta:
        this.onDelta(p, now, topics, params, send);
        break;
      case SS.sound: {
        const s = decodeSound(p);
        const pattern = this.activePattern();
        if (s === null || pattern === null) break;
        const at = PATTERN_LAYOUT.sounds + s.track * SOUND_BYTES;
        const before = this.sounds();
        pattern.set(s.bytes, at);
        this.diffSounds(before, params, topics);
        break;
      }
      case SS.global:
        this.global = decodeGlobal(p);
        topics.push("global");
        break;
      case SS.play: {
        const play = decodePlay(p);
        if (play === null) break;
        const before = this.sounds();
        this.play = play;
        topics.push("play");
        this.diffSounds(before, params, topics);
        break;
      }
      case SS.ui: {
        const ui = decodeUi(p);
        if (ui === null) break;
        const before = this.sounds();
        this.ui = ui;
        topics.push("ui");
        this.diffSounds(before, params, topics);
        break;
      }
      case SS.synth:
        this.synth = decodeSynth(p);
        if (this.synth) topics.push("synth");
        break;
      case SS.position: {
        const pos = decodePosition(p);
        if (pos === null) break;
        this.position = { ...pos, at: now };
        topics.push("position");
        break;
      }
      case SS.mixer:
        if (p.length === 18) {
          this.mixer = p.slice();
          topics.push("mixer");
        }
        break;
      case SS.pattern:
        this.patternState = decodePatternState(p);
        if (this.patternState) topics.push("pattern-state");
        break;
      case SS.audioVis:
        this.audio = decodeAudioVis(p);
        if (this.audio) topics.push("audio");
        break;
      case SS.module:
        this.module = decodeModule(p);
        topics.push("module");
        break;
      case SS.sampler:
        this.sampler = decodeSampler(p);
        if (this.sampler) topics.push("sampler");
        break;
      case SS.samplerUi: {
        const ui = decodeSamplerUi(p);
        if (ui === null) break;
        const wasRecording = (this.samplerUi?.record ?? 0) > 0;
        this.samplerUi = ui;
        topics.push("sampler");
        // a sampling ended: the OP-Z has a new picture
        if (wasRecording && ui.record === 0 && this.vizParts === null) send.push(vizRequestFrame());
        break;
      }
      case SS.vizPart:
      case SS.vizLast:
        this.onVizPart(f.id, p, topics, send);
        break;
      case SS.persistent:
        this.raw.set(f.id, p.slice());
        break;
      default:
        break;
    }
    return { topics, params, send };
  }

  private onPart(
    id: number,
    p: Uint8Array,
    now: number,
    topics: LiveTopic[],
    params: ParamChange[],
    send: Uint8Array[],
  ): void {
    const part = decodeBankPart(id, p);
    if (part === null) {
      this.resync(now, send);
      return;
    }
    if (part.part === 0) {
      this.transfer = { transfer: part.transfer, address: part.address, chunks: [], next: 0 };
    }
    const t = this.transfer;
    if (t === null || part.transfer !== t.transfer || part.part !== t.next) {
      this.resync(now, send);
      return;
    }
    t.chunks.push(part.data.slice());
    t.next += 1;
    this.transferParts = t.next;
    topics.push("transfer");
    if (!part.last) {
      send.push(bankAckFrame(part.transfer, part.part));
      return;
    }
    this.transfer = null;
    this.transferParts = 0;
    // once the bank is in (it goes first through the OP-Z's one compressor), the sampler's picture
    if (!this.vizAsked && this.vizParts === null) {
      this.vizAsked = true;
      send.push(vizRequestFrame());
    }
    let bank: Uint8Array;
    try {
      bank = inflate(concat(...t.chunks), LIVE_BANK_SIZE);
    } catch (e) {
      if (!(e instanceof OpzProtocolError)) throw e;
      this.resync(now, send);
      return;
    }
    if (bank.length !== LIVE_BANK_SIZE) {
      this.resync(now, send);
      return;
    }
    const before = this.sounds();
    this.bank = bank;
    this.bankProject = (t.address >> 4) + 1;
    this.stamp = t.transfer;
    this.stale = false;
    topics.push("bank", "tracks", "steps", "mix");
    this.diffSounds(before, params, topics);
    const pending = this.pending;
    this.pending = [];
    this.applyDeltas(pending, now, topics, params, send);
  }

  /** A part of the waveform picture: each `$16` acked, the picture whole at `$18`. Bad parts are dropped. */
  private onVizPart(id: number, p: Uint8Array, topics: LiveTopic[], send: Uint8Array[]): void {
    const part = decodeVizPart(id, p);
    if (part === null) return;
    if (part.index === 0) this.vizParts = [];
    const parts = this.vizParts;
    if (parts === null || part.index !== parts.length) {
      this.vizParts = null;
      return;
    }
    parts.push(part.data.slice());
    if (!part.last) {
      send.push(vizAckFrame(part.index));
      return;
    }
    this.vizParts = null;
    try {
      const viz = inflate(concat(...parts), SAMPLE_VIZ_SIZE);
      if (viz.length !== SAMPLE_VIZ_SIZE) return;
      this.viz = viz;
      topics.push("viz");
    } catch (e) {
      if (!(e instanceof OpzProtocolError)) throw e;
    }
  }

  private onDelta(p: Uint8Array, now: number, topics: LiveTopic[], params: ParamChange[], send: Uint8Array[]): void {
    const records = decodeDeltas(p);
    if (records === null) {
      this.resync(now, send);
      return;
    }
    // Changes made while the bank is on its way are newer than it: kept, then applied over it.
    if (this.transfer !== null || this.bank === null) {
      this.pending.push(...records);
      if (this.pending.length > PENDING_MAX) this.pending.splice(0, this.pending.length - PENDING_MAX);
      return;
    }
    if (this.stale) return;
    this.applyDeltas(records, now, topics, params, send);
  }

  private applyDeltas(
    records: readonly DeltaRecord[],
    now: number,
    topics: LiveTopic[],
    params: ParamChange[],
    send: Uint8Array[],
  ): void {
    if (this.bank === null || this.stamp === null) return;
    const before = this.sounds();
    for (const r of records) {
      const behind = (this.stamp - r.timestamp) & 0xffff;
      if (behind < 0x8000) continue; // already in the bank
      if (r.timestamp !== ((this.stamp + 1) & 0xffff) || r.type !== 0) {
        this.resync(now, send);
        break;
      }
      this.stamp = r.timestamp;
      this.deltas += 1;
      if (r.address >> 4 !== this.bankProject! - 1) continue;
      if (r.offset + r.data.length > PATTERN_SIZE) {
        this.resync(now, send);
        break;
      }
      bankPattern(this.bank, r.address & 0x0f).set(r.data, r.offset);
      if ((r.address & 0x0f) !== this.patternIndex) continue;
      const region = patternRegion(r.offset, r.data.length);
      if (region.tracks.length) topics.push("tracks");
      if (region.notes || region.steps) topics.push("steps");
      if (region.mix) topics.push("mix");
    }
    this.diffSounds(before, params, topics);
  }

  /** Every track's current sound (null before the bank). */
  private sounds(): number[][] | null {
    if (this.activePattern() === null) return null;
    return Array.from({ length: PATTERN_TRACKS }, (_, t) => this.sound(t)!.bytes);
  }

  private diffSounds(before: number[][] | null, params: ParamChange[], topics: LiveTopic[]): void {
    const after = this.sounds();
    if (after === null) return;
    let changed = false;
    after.forEach((bytes, track) => {
      bytes.forEach((to, index) => {
        const from = before?.[track]?.[index];
        if (from === to) return;
        changed = true;
        if (from !== undefined) params.push({ track, index, from, to });
      });
    });
    if (changed && !topics.includes("sounds")) topics.push("sounds");
  }
}
