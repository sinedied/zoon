/**
 * How the library talks to an OP-Z: a pull-style SysEx transport (send a message, wait for the next one) and a clock.
 * `MessageQueue` adapts push-style MIDI input (Web MIDI `midimessage` events, a CoreMIDI bridge) to it.
 */

import { SysexStreamParser } from "./sysex.ts";

export interface Clock {
  /** Monotonic time in seconds. */
  now(): number;
  sleep(ms: number): Promise<void>;
}

export interface Transport {
  /** Send one complete SysEx message (F0 … F7). */
  send(message: Uint8Array): void;
  /** The next complete SysEx message from the OP-Z, or null if none arrives within `timeoutMs`. */
  receive(timeoutMs: number): Promise<Uint8Array | null>;
  close?(): void;
  /** The time base the transport waits in (a fake OP-Z brings its virtual clock). */
  readonly clock?: Clock;
  /**
   * Bytes `send()` took that are not on the wire yet, on a link slower than the file service (Bluetooth). Undefined
   * when a send goes out at once (USB).
   */
  readonly pendingBytes?: number;
}

export const realClock: Clock = {
  now: () => performance.now() / 1000,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms))),
};

/** A clock that only moves when told to: tests and the fake OP-Z. `sleep` returns at once and moves it. */
export class VirtualClock implements Clock {
  private t: number;

  constructor(start = 0) {
    this.t = start;
  }

  now(): number {
    return this.t;
  }

  async sleep(ms: number): Promise<void> {
    this.advance(Math.max(0, ms) / 1000);
  }

  advance(seconds: number): void {
    this.t += seconds;
  }
}

export interface MessageQueueOptions {
  /** Oldest messages are dropped past this many unread ones (default 4096). */
  maxQueued?: number;
}

/**
 * A Transport over push-style MIDI: give it the send function, call `push()` (one complete SysEx message) or
 * `feed()` (raw MIDI bytes) for every incoming event, and the session pulls them with `receive()`.
 */
export class MessageQueue implements Transport {
  private readonly sendMessage: (message: Uint8Array) => void;
  private readonly queue: Uint8Array[] = [];
  private readonly maxQueued: number;
  private readonly parser = new SysexStreamParser();
  private waiter: { resolve: (m: Uint8Array | null) => void; timer: ReturnType<typeof setTimeout> | null } | null =
    null;
  private closed = false;

  constructor(send: (message: Uint8Array) => void, options: MessageQueueOptions = {}) {
    this.sendMessage = send;
    this.maxQueued = options.maxQueued ?? 4096;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** Unread messages. */
  get pending(): number {
    return this.queue.length;
  }

  send(message: Uint8Array): void {
    if (this.closed) throw new Error("the MIDI connection is closed");
    this.sendMessage(message);
  }

  /** One complete incoming SysEx message. */
  push(message: Uint8Array): void {
    if (this.closed) return;
    const w = this.waiter;
    if (w !== null) {
      this.waiter = null;
      if (w.timer !== null) clearTimeout(w.timer);
      w.resolve(message);
      return;
    }
    this.queue.push(message);
    if (this.queue.length > this.maxQueued) this.queue.shift();
  }

  /** Raw incoming MIDI bytes: complete SysEx messages are pushed, everything else is ignored. */
  feed(bytes: Uint8Array): void {
    for (const message of this.parser.feed(bytes)) this.push(message);
  }

  receive(timeoutMs: number): Promise<Uint8Array | null> {
    const next = this.queue.shift();
    if (next !== undefined) return Promise.resolve(next);
    if (this.closed || timeoutMs <= 0) return Promise.resolve(null);
    if (this.waiter !== null) {
      const previous = this.waiter;
      this.waiter = null;
      if (previous.timer !== null) clearTimeout(previous.timer);
      previous.resolve(null);
    }
    return new Promise((resolve) => {
      const waiter: { resolve: (m: Uint8Array | null) => void; timer: ReturnType<typeof setTimeout> | null } = {
        resolve,
        timer: null,
      };
      waiter.timer = setTimeout(() => {
        if (this.waiter === waiter) this.waiter = null;
        resolve(null);
      }, timeoutMs);
      this.waiter = waiter;
    });
  }

  /** Drop unread messages. */
  clear(): void {
    this.queue.length = 0;
    this.parser.reset();
  }

  close(): void {
    this.closed = true;
    this.queue.length = 0;
    const w = this.waiter;
    this.waiter = null;
    if (w !== null) {
      if (w.timer !== null) clearTimeout(w.timer);
      w.resolve(null);
    }
  }
}
