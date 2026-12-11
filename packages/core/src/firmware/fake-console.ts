/**
 * An in-memory OP-Z bootloader console in update mode for tests, written independently of protocol.ts (its own
 * escaping and parser). It answers ping, stats, the listing and file reads, deletes (0x29) and renames (0x37) files of
 * its file map; emits log frames; and can eat the first frame (the port-open reset), stall mid-reply (short read), stay
 * silent for missing files, interleave line noise, or never answer. Any other command is recorded in `violations`
 * (0x15 also sets `formatted`): a tool must never send one.
 */

import type { SerialLink } from "./device.ts";

const START = 0xc0;
const ESC = 0x7d;

function escapeAll(data: Uint8Array): number[] {
  const out: number[] = [];
  for (const b of data) {
    if (b === START || b === ESC) out.push(ESC, b ^ 0x20);
    else out.push(b);
  }
  return out;
}

function unescapeAll(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let esc = false;
  for (const b of data) {
    if (esc) {
      out.push(b ^ 0x20);
      esc = false;
    } else if (b === ESC) esc = true;
    else out.push(b);
  }
  return Uint8Array.from(out);
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** A frame as the bootloader sends it: C0, then routing, type, u32 BE length and payload, all escaped. */
export function deviceFrame(type: number, payload: Uint8Array, routing = 0x1e): Uint8Array {
  const body = new Uint8Array(6 + payload.length);
  body[0] = routing;
  body[1] = type;
  new DataView(body.buffer).setUint32(2, payload.length, false);
  body.set(payload, 6);
  return Uint8Array.from([START, ...escapeAll(body)]);
}

export function logFrame(text: string): Uint8Array {
  return deviceFrame(0x04, utf8(`${text}\0`));
}

export interface FakeOptions {
  /** Files below /yaffs2/, by name. */
  files?: Record<string, Uint8Array | string>;
  /** Listed with a size, but a read gets no reply (as if gone). */
  ghosts?: Record<string, number>;
  /** The whole listing text, instead of one built from files and ghosts. */
  listingText?: string;
  /** The port-open reset eats the first frame written (default true). */
  eatFirst?: boolean;
  /** Bytes handed out per read (default 1000). */
  chunk?: number;
  /** After this many bytes in total, nothing more arrives. */
  stallAfter?: number;
  /** Line noise and foreign frames before every reply. */
  garbage?: boolean;
  /** Never answers anything. */
  silent?: boolean;
  /** Replaces a file's content in the 0x19 reply (a damaged read). */
  corrupt?: Record<string, Uint8Array>;
  /** No reply to 0x02, 0x35 and 0x07 (a bootloader without them). */
  noInfo?: boolean;
  /** How many 0x19 replies of these files are cut short (bytes lost on the way) before one is whole. */
  short?: Record<string, number>;
  /** Replaces INFO_TEXT's answers to 0x02, 0x35 and 0x07, by type. */
  info?: Record<number, string>;
  /** 0x37 leaves both files as they are when the target exists (a rename that doesn't replace). */
  renameKeepsTarget?: boolean;
  /** No reply to 0x29 and 0x37 (they still act). */
  noWriteReplies?: boolean;
}

export const STATS_TEXT = "--- yaffs2 ---\nn_page_writes.............  163\nn_page_reads.............  238\n";
/** What the fake answers to 0x02, 0x35 and 0x07 (made up: the real texts are the unit's). */
export const INFO_TEXT: Readonly<Record<number, string>> = {
  2: "bootloader version: 9.9.9\n",
  53: "os version: 9.9.8\n",
  7: "unit: FAKE0001\n",
};

/** Names ending in a zero byte, back to back, filling the payload; [] when the payload is not that. */
function zeroEndedNames(payload: Uint8Array): string[] {
  if (payload.length === 0 || payload[payload.length - 1] !== 0) return [];
  return String.fromCharCode(...payload.subarray(0, -1)).split("\0");
}

export class FakeConsole implements SerialLink {
  readonly clock = { t: 0, now: (): number => this.clock.t };
  readonly written: Uint8Array[] = [];
  readonly violations: string[] = [];
  readonly reads: string[] = [];
  /** Every 0x29 and 0x37 received, as "delete <name>" or "rename <from> -> <to>". */
  readonly writes: string[] = [];
  /** The page-write counter its statistics report: each delete or rename adds one. */
  pageWrites = 163;
  formatted = false;
  closed = false;
  #options: FakeOptions;
  #files: Map<string, Uint8Array>;
  #queue: number[] = [];
  #sent = 0;
  #eatFirst: boolean;
  #cut = new Map<string, number>();

  constructor(options: FakeOptions = {}) {
    this.#options = options;
    this.#eatFirst = options.eatFirst ?? true;
    this.#files = new Map(
      Object.entries(options.files ?? {}).map(([name, data]) => [name, typeof data === "string" ? utf8(data) : data]),
    );
  }

  /** A file's content now, or undefined. */
  file(name: string): Uint8Array | undefined {
    return this.#files.get(name);
  }

  /** Adds or replaces a file (a file the OS wrote in normal mode). */
  put(name: string, data: Uint8Array | string): void {
    this.#files.set(name, typeof data === "string" ? utf8(data) : data);
  }

  listing(): string {
    if (this.#options.listingText !== undefined) return this.#options.listingText;
    const sizes = new Map<string, number>([...this.#files].map(([n, d]) => [n, d.length]));
    for (const [n, s] of Object.entries(this.#options.ghosts ?? {})) sizes.set(n, s);
    const folders = new Set<string>();
    for (const name of sizes.keys()) {
      const parts = name.split("/");
      for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join("/"));
    }
    const lines = [...[...folders].sort().map((f) => `/yaffs2/${f}/`)];
    for (const [name, size] of [...sizes].sort(([a], [b]) => a.localeCompare(b)))
      lines.push(`/yaffs2/${name}: ${size} `);
    return `${lines.join("\n")}\n`;
  }

  #reply(...frames: Uint8Array[]): void {
    if (this.#options.garbage) {
      this.#queue.push(0x11, 0x7d, 0x22, 0x33);
      frames.unshift(deviceFrame(0x20, utf8("not for you"), 0x02), deviceFrame(0x42, utf8("noise")));
    }
    for (const f of frames) for (const b of f) this.#queue.push(b);
  }

  async write(data: Uint8Array): Promise<void> {
    const frame = Uint8Array.from(data);
    this.written.push(frame);
    if (this.#eatFirst) {
      this.#eatFirst = false;
      return;
    }
    if (frame[0] !== START || frame.subarray(1).includes(START)) {
      this.violations.push("not one frame starting with C0");
      return;
    }
    const body = unescapeAll(frame.subarray(1));
    const routing = body[0];
    const type = body[1];
    const length = new DataView(body.buffer).getUint32(2, false);
    const payload = body.subarray(6);
    if (routing !== 0x01) this.violations.push(`routing 0x${routing.toString(16)}`);
    if (length !== payload.length) this.violations.push(`length ${length} for ${payload.length} payload bytes`);
    if (this.#options.silent) return;
    switch (type) {
      case 0x00:
        this.#reply(deviceFrame(0x01, payload));
        break;
      case 0x27:
        this.#reply(logFrame("stats"), deviceFrame(0x28, utf8(STATS_TEXT.replace("163", String(this.pageWrites)))));
        break;
      case 0x02:
      case 0x35:
      case 0x07:
        if (payload.length !== 0) this.violations.push(`0x${type.toString(16)} with a payload`);
        else if (!this.#options.noInfo) {
          this.#reply(deviceFrame(type + 1, utf8(this.#options.info?.[type] ?? INFO_TEXT[type])));
        }
        break;
      case 0x21:
        if (payload.length !== 1 || payload[0] !== 0x02) {
          this.violations.push("0x21 with an argument other than 0x02");
          return;
        }
        this.#reply(logFrame("listing /yaffs2"), deviceFrame(0x22, utf8(this.listing())));
        break;
      case 0x19: {
        if (payload[payload.length - 1] !== 0) {
          this.violations.push("0x19 name without its zero byte");
          return;
        }
        const name = String.fromCharCode(...payload.subarray(0, -1));
        this.reads.push(name);
        const file = this.#options.corrupt?.[name] ?? this.#files.get(name);
        const cut = this.#cut.get(name) ?? 0;
        if (file && cut < (this.#options.short?.[name] ?? 0)) {
          this.#cut.set(name, cut + 1);
          const frame = deviceFrame(0x20, file);
          this.#reply(logFrame(`read /yaffs2/${name}`), frame.subarray(0, frame.length - 100));
        } else if (file) this.#reply(logFrame(`read /yaffs2/${name}`), deviceFrame(0x20, file), logFrame("done"));
        break;
      }
      case 0x29: {
        const names = zeroEndedNames(payload);
        if (names.length !== 1) {
          this.violations.push("0x29 without exactly one name ending in a zero byte");
          return;
        }
        this.writes.push(`delete ${names[0]}`);
        if (this.#files.delete(names[0])) this.pageWrites++;
        if (!this.#options.noWriteReplies) this.#reply(deviceFrame(0x30, new Uint8Array(0)));
        break;
      }
      case 0x37: {
        const names = zeroEndedNames(payload);
        if (names.length !== 2) {
          this.violations.push("0x37 without exactly two names ending in a zero byte");
          return;
        }
        const [from, to] = names;
        this.writes.push(`rename ${from} -> ${to}`);
        const file = this.#files.get(from);
        if (file && !(this.#options.renameKeepsTarget && this.#files.has(to))) {
          this.#files.delete(from);
          this.#files.set(to, file);
          this.pageWrites++;
        }
        if (!this.#options.noWriteReplies) this.#reply(deviceFrame(0x38, new Uint8Array(0)));
        break;
      }
      default:
        this.violations.push(`type 0x${type.toString(16).padStart(2, "0")}`);
        if (type === 0x15) this.formatted = true;
    }
  }

  async read(_maxWaitMs: number): Promise<Uint8Array> {
    const stall = this.#options.stallAfter;
    if (this.#queue.length === 0 || (stall !== undefined && this.#sent >= stall)) {
      this.clock.t += 500;
      return new Uint8Array(0);
    }
    let k = Math.min(this.#options.chunk ?? 1000, this.#queue.length);
    if (stall !== undefined) k = Math.min(k, stall - this.#sent);
    const out = Uint8Array.from(this.#queue.splice(0, k));
    this.#sent += k;
    this.clock.t += 10;
    return out;
  }

  async discardInput(): Promise<void> {
    this.#queue.length = 0;
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}
