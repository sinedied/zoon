/**
 * A session with the update-mode console over a SerialLink. send() is the only way bytes reach the link, and it
 * refuses every byte string outside this session's whitelist: the precomputed read-only frames, plus the 0x19 frames
 * of names from the device's own listing that allowReadsForThisRun() accepted, plus the 0x29 and 0x37 frames of an
 * engine cleanup or the rename test that allowWritesForThisRun() accepted.
 */

import { RefusedError } from "./errors.ts";
import type { Listing } from "./listing.ts";
import {
  baseAllowedFrames,
  deleteFrame,
  FrameReader,
  frameKey,
  PING,
  REPLY_TYPE,
  ROUTING_DEVICE,
  readFrame,
  renameFrame,
  TYPE_LOG,
  TYPE_PING,
} from "./protocol.ts";

/** The serial port, or a fake console in tests. */
export interface SerialLink {
  write(data: Uint8Array): Promise<void>;
  /** The bytes received so far, waiting up to `maxWaitMs` for some; empty when none came. */
  read(maxWaitMs: number): Promise<Uint8Array>;
  /** Drops everything received and not yet read. */
  discardInput(): Promise<void>;
  close(): Promise<void>;
}

export interface Clock {
  /** Milliseconds, monotonic. */
  now(): number;
}

export const systemClock: Clock = { now: () => performance.now() };

const UTF8 = new TextDecoder();

/** How long one read() waits for bytes (the original pyserial reference used 0.2 s). */
export const POLL_MS = 200;

/** Timeouts established by the initial firmware research. */
export const CONSOLE_TIMEOUTS = Object.freeze({
  warmUpPingMs: 1000,
  pingMs: 2000,
  idleMs: 3000,
  statsFirstMs: 5000,
  listFirstMs: 15000,
  readFirstMs: 5000,
  /** The version texts and serial number: short replies, never sent before this tool [code]. */
  infoFirstMs: 3000,
});

export interface Reply {
  /** The reply's payload, or null when none came in time. */
  payload: Uint8Array | null;
  /** Log lines (type 0x04 frames) that arrived meanwhile. */
  logs: string[];
  /** Bytes of the reply received (the whole payload, or what came before the silence). */
  got: number;
  /** The announced length of a reply that stopped short, else 0. */
  announced: number;
}

export interface Timeouts {
  /** No reply started within this: nothing is coming (a 0x19 for a missing file gets no reply at all). */
  firstMs: number;
  /** Silence this long in the middle of a reply: a short read. */
  idleMs: number;
  progress?: (got: number, total: number) => void;
}

export interface DeviceOptions {
  /** null for a dry run: frames are printed, no port is opened. */
  link: SerialLink | null;
  clock: Clock;
  log: (line: string) => void;
}

function shortHex(frame: Uint8Array): string {
  const key = frameKey(frame.subarray(0, 32));
  return frame.length > 32 ? `${key} … (${frame.length} bytes)` : key;
}

export class ConsoleDevice {
  readonly dryRun: boolean;
  #link: SerialLink | null;
  #clock: Clock;
  #log: (line: string) => void;
  #reader = new FrameReader();
  #allowed: Set<string> = baseAllowedFrames();

  constructor(options: DeviceOptions) {
    this.#link = options.link;
    this.dryRun = options.link === null;
    this.#clock = options.clock;
    this.#log = options.log;
  }

  /**
   * Adds, for this session only, the 0x19 frames reading `names`. Each name must be a file in the device's own
   * `listing` and pass checkReadName (readFrame re-checks it); anything else is refused and nothing is added.
   */
  allowReadsForThisRun(names: readonly string[], listing: Listing): void {
    const listed = new Set(listing.files.map((f) => f.name));
    const keys: string[] = [];
    for (const name of names) {
      if (!listed.has(name)) throw new RefusedError("a 0x19 name that is not a file in the device's listing");
      keys.push(frameKey(readFrame(name)));
    }
    for (const key of keys) this.#allowed.add(key);
  }

  isAllowed(frame: Uint8Array): boolean {
    return this.#allowed.has(frameKey(frame));
  }

  /**
   * Adds, for this session only, the 0x29 frames deleting `deletes` and the 0x37 frames making `renames`. Each must be
   * a file in the device's own `listing` and pass deleteFrame's or renameFrame's checks (the rename's source must be
   * listed, its target is replaced); anything else is refused and nothing is added.
   */
  allowWritesForThisRun(
    writes: { deletes?: readonly string[]; renames?: ReadonlyArray<readonly [string, string]> },
    listing: Listing,
  ): void {
    const listed = new Set(listing.files.map((f) => f.name));
    const keys: string[] = [];
    for (const name of writes.deletes ?? []) {
      if (!listed.has(name)) throw new RefusedError(`a 0x29 name that is not a file in the device's listing: ${name}`);
      keys.push(frameKey(deleteFrame(name)));
    }
    for (const [from, to] of writes.renames ?? []) {
      if (!listed.has(from))
        throw new RefusedError(`a 0x37 source that is not a file in the device's listing: ${from}`);
      keys.push(frameKey(renameFrame(from, to)));
    }
    for (const key of keys) this.#allowed.add(key);
  }

  /** Writes `frame` if, byte for byte, it is one of this session's allowed frames; refuses anything else. */
  async send(frame: Uint8Array): Promise<void> {
    const bytes = Uint8Array.from(frame);
    const key = frameKey(bytes);
    if (!this.#allowed.has(key)) throw new RefusedError(`${shortHex(bytes)} is not an allowed frame`);
    this.#log(`  >> ${key}`);
    if (this.#link) await this.#link.write(bytes);
  }

  /** Reads until a reply of `wantType` from routing 0x1E is complete, or a timeout. */
  async collect(wantType: number, t: Timeouts): Promise<Reply> {
    const link = this.#link;
    if (!link) throw new Error("collect() needs a port");
    const logs: string[] = [];
    const start = this.#clock.now();
    let last = start;
    let started = false;
    for (;;) {
      const chunk = await link.read(POLL_MS);
      const now = this.#clock.now();
      if (chunk.length > 0) {
        last = now;
        this.#reader.feed(chunk);
      }
      for (const f of this.#reader.take()) {
        if (f.type === TYPE_LOG) {
          const end = f.payload.indexOf(0);
          logs.push(UTF8.decode(f.payload.subarray(0, end < 0 ? f.payload.length : end)));
        } else if (f.type === wantType && f.routing === ROUTING_DEVICE) {
          return { payload: f.payload, logs, got: f.payload.length, announced: 0 };
        } else {
          const r = f.routing.toString(16).padStart(2, "0");
          const ty = f.type.toString(16).padStart(2, "0");
          this.#log(`  << ignored frame r=0x${r} type=0x${ty} len=${f.payload.length}`);
        }
      }
      const pending = this.#reader.pending();
      const ours = pending !== null && pending.type === wantType;
      if (ours) {
        started = true;
        t.progress?.(pending.got, pending.length);
      }
      if (started && now - last > t.idleMs) {
        return { payload: null, logs, got: ours ? pending.got : 0, announced: ours ? pending.length : 0 };
      }
      if (!started && now - start > t.firstMs) return { payload: null, logs, got: 0, announced: 0 };
    }
  }

  /** Sends `frame` (a request of type `type`) and collects its reply; null in a dry run. */
  async request(frame: Uint8Array, type: number, t: Timeouts): Promise<Reply | null> {
    await this.send(frame);
    if (this.dryRun) return null;
    return this.collect(REPLY_TYPE[type], t);
  }

  async ping(firstMs: number): Promise<boolean> {
    const reply = await this.request(PING, TYPE_PING, { firstMs, idleMs: 3000 });
    return reply?.payload?.length === 0;
  }

  async drain(): Promise<void> {
    if (this.#link) await this.#link.discardInput();
    this.#reader = new FrameReader();
  }

  async close(): Promise<void> {
    if (this.#link) await this.#link.close();
  }
}
