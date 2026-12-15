/**
 * A live StateSync session as a replica, over any Transport (USB MIDI, Bluetooth MIDI, the fake OP-Z): a hello every
 * second, each bank part acked, the bank asked for again when it is missing or out of date, and the session started
 * over when the OP-Z stops talking. What it sends: `$00`, `$0B` and `$08` only (live/messages.ts).
 *
 * The OP-Z keeps one StateSync client: a hello from another id while one is connected gets no answer. It sends its
 * opening burst (identity, play, UI, synth, chain, global block, bank) only to a new client, so a session reopened
 * while the previous one is still live (within ~6 s of its last hello) waits for it to end first.
 */

import { OpzProtocolError } from "../errors.ts";
import { SERVER_ID } from "../session.ts";
import { STATE_EXPIRY } from "../statesync.ts";
import { decodeFrame, helloFrame, isTeFrame } from "../sysex.ts";
import { type Clock, realClock, type Transport } from "../transport.ts";
import { SS, SS_LAST } from "./messages.ts";
import { LiveModel, type LiveUpdate } from "./model.ts";

export type LiveStatus =
  /** Saying hello, no answer yet. */
  | "connecting"
  /** The OP-Z still holds an earlier session: waiting for it to end. */
  | "waiting"
  /** Connected, the bank on its way. */
  | "loading"
  /** Connected, the bank current. */
  | "live"
  | "closed";

export interface LiveSessionOptions {
  /** Default: the transport's clock, else real time. */
  clock?: Clock;
  /** The hello's client id (default zoon's file server id, so file reads on the same link share the session). */
  clientId?: number;
  log?: (line: string) => void;
  /** Every frame received and sent, raw (recordings). */
  onFrame?: (direction: "in" | "out", raw: Uint8Array, at: number) => void;
  onUpdate?: (update: LiveUpdate) => void;
  onStatus?: (status: LiveStatus) => void;
}

const HELLO_EVERY = 1;
/** After the OP-Z's reply, how long its opening burst may take before the session counts as an old one. */
const BURST_WAIT = 1.5;
/** After the reply, how long the bank may take to start before it is asked for. */
const BANK_WAIT = 3;
/** A stale bank (another project opened) the OP-Z doesn't resend by itself within this is asked for. */
const STALE_WAIT = 2;

export class LiveSession {
  readonly model = new LiveModel();
  readonly transport: Transport;
  readonly clock: Clock;
  readonly clientId: number;
  #status: LiveStatus = "connecting";
  private readonly log: (line: string) => void;
  private readonly onFrame?: LiveSessionOptions["onFrame"];
  private readonly onUpdate?: LiveSessionOptions["onUpdate"];
  private readonly onStatus?: LiveSessionOptions["onStatus"];
  private closed = false;
  private lastHello = Number.NEGATIVE_INFINITY;
  private heardAt: number | null = null;
  private replyAt: number | null = null;
  private burst = false;
  private staleSince: number | null = null;
  private pausedUntil: number | null = null;

  constructor(transport: Transport, options: LiveSessionOptions = {}) {
    this.transport = transport;
    this.clock = options.clock ?? transport.clock ?? realClock;
    this.clientId = options.clientId ?? SERVER_ID;
    this.log = options.log ?? (() => {});
    this.onFrame = options.onFrame;
    this.onUpdate = options.onUpdate;
    this.onStatus = options.onStatus;
  }

  get status(): LiveStatus {
    return this.#status;
  }

  private setStatus(status: LiveStatus): void {
    if (this.#status === status) return;
    this.#status = status;
    this.log(`live: ${status}`);
    this.onStatus?.(status);
  }

  private send(raw: Uint8Array): void {
    this.onFrame?.("out", raw, this.clock.now());
    this.transport.send(raw);
  }

  /** Run the session for `seconds` (default: until close()). */
  async run(seconds = Number.POSITIVE_INFINITY): Promise<void> {
    const end = this.clock.now() + seconds;
    while (!this.closed && this.clock.now() < end) {
      const now = this.clock.now();
      this.timers(now);
      if (this.pausedUntil === null && now - this.lastHello >= HELLO_EVERY) {
        this.send(helloFrame(this.clientId));
        this.lastHello = now;
      }
      const wait = Math.max(1, Math.min(100, (end - now) * 1000));
      const raw = await this.transport.receive(wait);
      if (raw === null || this.closed) continue;
      this.receive(raw);
    }
  }

  /** Stop: no more hellos, the OP-Z ends the session ~6 s later. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.setStatus("closed");
  }

  private receive(raw: Uint8Array): void {
    const now = this.clock.now();
    if (!isTeFrame(raw) || raw[5]! > SS_LAST) return;
    this.onFrame?.("in", raw, now);
    let f: ReturnType<typeof decodeFrame>;
    try {
      f = decodeFrame(raw);
    } catch (e) {
      if (e instanceof OpzProtocolError) return;
      throw e;
    }
    if (this.pausedUntil !== null) return;
    this.heardAt = now;
    if (f.id === 0x01 && this.replyAt === null) this.replyAt = now;
    if (f.id === 0x11 || f.id === 0x07) this.burst = true;
    let update: LiveUpdate;
    try {
      update = this.model.apply(f, now);
    } catch (e) {
      if (!(e instanceof OpzProtocolError)) throw e;
      this.log(`live: ${e.message}`);
      return;
    }
    for (const out of update.send) {
      if (out[5] === SS.restart) this.log("live: the bank is out of date: asking for it again");
      this.send(out);
    }
    this.refreshStatus();
    if (update.topics.length || update.params.length) this.onUpdate?.(update);
  }

  private refreshStatus(): void {
    if (this.pausedUntil !== null) this.setStatus("waiting");
    else if (!this.model.connected) this.setStatus("connecting");
    else this.setStatus(this.model.bank !== null && !this.model.stale ? "live" : "loading");
  }

  private timers(now: number): void {
    if (this.pausedUntil !== null) {
      if (now < this.pausedUntil) return;
      this.pausedUntil = null;
      this.log("live: saying hello again");
      this.setStatus("connecting");
      return;
    }
    // The OP-Z went quiet (cable, Bluetooth, power): start over with a fresh session.
    if (this.heardAt !== null && now - this.heardAt > STATE_EXPIRY) {
      this.log("live: the OP-Z stopped answering");
      this.restart();
      this.setStatus("connecting");
      return;
    }
    const replied = this.replyAt;
    if (replied === null) return;
    if (!this.burst && now - replied > BURST_WAIT) {
      this.log(`live: no opening burst (an earlier session is still live): waiting ${STATE_EXPIRY} s for it to end`);
      this.restart();
      this.pausedUntil = now + STATE_EXPIRY;
      this.setStatus("waiting");
      return;
    }
    const m = this.model;
    if (m.bank === null && m.transferParts === 0 && now - replied > BANK_WAIT) this.askBank(now, "no bank came");
    if (m.stale && m.transferParts === 0) {
      this.staleSince ??= now;
      if (now - this.staleSince > STALE_WAIT) this.askBank(now, "the bank is out of date");
    } else this.staleSince = null;
  }

  private askBank(now: number, why: string): void {
    const frames = this.model.requestBank(now);
    if (!frames.length) return;
    this.log(`live: ${why}: asking for it again`);
    for (const f of frames) this.send(f);
    this.staleSince = now;
    this.refreshStatus();
  }

  private restart(): void {
    this.model.reset();
    this.heardAt = null;
    this.replyAt = null;
    this.burst = false;
    this.staleSince = null;
    this.lastHello = Number.NEGATIVE_INFINITY;
  }
}
