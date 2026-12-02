/**
 * The OP-Z's file service over SysEx (normal mode), the host side. Independent implementation of the documented
 * hardware flow, initially informed by op-free's tests (`core/src/session.ts`, `fileprotocol.ts`).
 *
 *     open:  host $00 hello (protocol 6) + $51 advertise (again every 1.5 s)  ->  OP-Z $34 (client id, state CRC)
 *     pull:  host $52 (sync-active 0), $35 request (file id, first part)  ->  OP-Z $53 parts, auto-advancing;
 *            a stream that pauses is asked again from the first missing part
 *     push:  host $52 (sync-active 1)  ->  OP-Z $35 for syncjob.json (id 2), then for each listed file it wants;
 *            host $53 parts (200 bytes, zlib)  <-  OP-Z $33 every 200 ms (status 1..126 = share of the bytes,
 *            value = the part of the file it expects next; 127 sync done), $35 again for a part missing after 1 s
 *     close: host $52 (sync-active 0), $55
 *
 * The hello and the file session both time out after ~6 s on the OP-Z, so both are refreshed every second.
 */

import { concat, readU16le, readU32le, u16le, u32le, utf8 } from "./bytes.ts";
import { crc32 } from "./crc32.ts";
import { NOTHING_CHANGED, OpzProtocolError, OpzRefusedError, OpzTimeoutError } from "./errors.ts";
import { deviceJson } from "./json.ts";
import { decodeFrame, frame, helloFrame } from "./sysex.ts";
import type { Clock, Transport } from "./transport.ts";
import { deflate, inflate } from "./zlib.ts";

export const SERVER_ID = 0x4242;
export const PART_SIZE = 200;
export const SLOT_CONFIGURATION_PATH = "settings/slotConfiguration.json";
export const PLUGS_PATH = "settings/plugs.json";
export const PATCH_PATH = "settings/patch.json";
export const SYNC_JOB_ID = 2;
export const STATUS_DONE = 127;
/** `$33` status while no sync runs: the value is the state CRC, crc32 of plugs.json then slotConfiguration.json. */
export const STATUS_IDLE = 255;
/**
 * On a slow link (`Transport.pendingBytes`, Bluetooth) the next `$53` part waits while more than this is still queued
 * (about one part), so a keep-alive never waits behind a long queue: the session ends ~6 s after the last one.
 */
export const SEND_BACKLOG = 320;
/** Seconds after the last part with no new request before a push that reported 127 is done (the OP-Z asks after 1 s). */
const SETTLE = 1.5;

const PROJECT_PATH_RE = /^projects\/project(0[1-9]|10)\.opz$/;

/** Upload id of a path: crc32 of the lower-cased path. */
export function fileId(path: string): number {
  return crc32(utf8(path.toLowerCase()));
}

/** Download id of a path: the served ids 0, 1, 2 and 3–12 (projects 1–10), else crc32 of the lower-cased path. */
export function downloadFileId(path: string): number {
  const key = path.toLowerCase();
  if (key === "settings/slotconfiguration.json") return 0;
  if (key === "settings/plugs.json") return 1;
  if (key === "syncjob.json") return SYNC_JOB_ID;
  const project = PROJECT_PATH_RE.exec(key);
  if (project) return Number(project[1]) + 2;
  return fileId(path);
}

/**
 * Refuse a path the file service would mishandle. More than one folder deep: the OP-Z stages each download in
 * inbox/<path> with a single mkdir, so a/b/x is dropped without an error while the sync reports complete (Q-49).
 * A project path other than projects/project01.opz … project10.opz: the OP-Z reloads it into RAM without a bounds
 * check (RAM corruption).
 */
export function checkUploadPath(path: string): void {
  const parts = path.split("/");
  if (
    path === "" ||
    path.startsWith("/") ||
    path.includes("\\") ||
    parts.some((p) => p === "" || p === "." || p === "..")
  ) {
    throw new OpzRefusedError(`"${path}" is not a valid OP-Z file path. ${NOTHING_CHANGED}`);
  }
  if (parts.length > 2) {
    throw new OpzRefusedError(
      `"${path}" is more than one folder deep: the OP-Z would drop it without telling. ${NOTHING_CHANGED}`,
    );
  }
  if (path.toLowerCase().startsWith("projects/") && !PROJECT_PATH_RE.test(path)) {
    throw new OpzRefusedError(`"${path}" is not one of the ten project files. ${NOTHING_CHANGED}`);
  }
}

export interface FileProgress {
  /** The file being transferred; "" in the last report of a push (the sync job is done). */
  file: string;
  /** Bytes so far. */
  done: number;
  /** Bytes in all; 0 when not known yet. */
  total: number;
}

export interface UploadFile {
  path: string;
  data: Uint8Array;
}

interface Descriptor {
  fileId: number;
  path: string;
  crc: number;
  size: number;
}

/**
 * The host side of one sync job: serves syncjob.json and the listed files as the OP-Z asks for them. Parts in flight
 * are counted per file: the OP-Z's `$33` value is the part of the file it fetches that it expects next, back to 0 at
 * every file it asks for (firmware 1.2.45 [code `0x8012702c`, `0x8012bb00`, `0x8012c4bc`]).
 *
 * Pacing is TE's own host controller (Android app 1.3.3 `FileServer::onClientHeartbeat`, `FileSync::update`), on each
 * `$33` while a file is being sent, lag = parts sent − the part the OP-Z expects: under 10, 1 ms less between parts
 * (down to 5 ms, TE's file thread tick); 21–50, 10 ms more (up to 200 ms); over 50, back to the part it expects and a
 * 1 s pause. No `$33` for 2 s while sending: a 1 s pause. The 64-part cap stays as a backstop.
 */
export class UploadState {
  static maximumInFlightParts = 64;
  static readonly minimumDelayMs = 5;
  static readonly maximumDelayMs = 200;

  readonly descriptors: Descriptor[] = [];
  readonly syncJob: Uint8Array;
  /** The file being sent: the OP-Z's last request, until its last part is out. */
  activeFileId: number | null = null;
  /** The file the OP-Z asked for last; kept after its last part is out. */
  requestedFileId: number | null = null;
  nextPart = 0;
  /** The part of `requestedFileId` the OP-Z expects next: set by its `$35`, raised by its `$33`. */
  expectedPart = 0;
  lastPartSentAt = Number.NEGATIVE_INFINITY;
  /** Milliseconds between parts, set by the OP-Z's `$33` lag. */
  delayMs = 10;
  /** No part before this time (seconds). */
  pausedUntil = Number.NEGATIVE_INFINITY;
  /** When the last `$33` progress came; null before the first part goes out. */
  lastReportAt: number | null = null;
  private holding = false;
  /** Pauses and rewinds, for the log. */
  onPacing?: (line: string) => void;
  readonly sentLastFileIds = new Set<number>();
  /** Per file id: bytes sent so far (the furthest part end). */
  readonly sentBytes = new Map<number, number>();
  private readonly files = new Map<number, Uint8Array>();

  constructor(files: readonly UploadFile[], removePlugIds: readonly number[] = []) {
    for (const { path, data } of files) {
      if (data.length === 0)
        throw new OpzRefusedError(`"${path}" is empty; the OP-Z can't receive it. ${NOTHING_CHANGED}`);
      if (data.length > PART_SIZE * 0xffff) {
        throw new OpzRefusedError(`"${path}" is too large for the OP-Z's file service. ${NOTHING_CHANGED}`);
      }
      const id = fileId(path);
      if (this.files.has(id)) throw new OpzRefusedError(`"${path}" is listed twice. ${NOTHING_CHANGED}`);
      this.files.set(id, data);
      this.descriptors.push({ fileId: id, path, crc: crc32(data), size: data.length });
    }
    const entries: object[] = this.descriptors.map((d) => ({
      crc: d.crc,
      fileId: d.fileId,
      path: d.path,
      size: d.size,
    }));
    for (const plugId of removePlugIds) {
      if (!Number.isInteger(plugId) || plugId < 0) throw new RangeError("plug ids are non-negative integers");
      entries.push({ operation: "remove", plugId });
    }
    this.syncJob = deviceJson({ files: entries });
  }

  /** A `$35` request: send from that part. True when the OP-Z moved on (another file, a later part), not a retry. */
  acceptRequest(payload: Uint8Array): boolean {
    const id = readU32le(payload, 2);
    const part = readU16le(payload, 6);
    const moved = id !== this.requestedFileId || part > this.expectedPart;
    this.requestedFileId = id;
    this.activeFileId = id;
    this.nextPart = part;
    this.expectedPart = part;
    this.lastPartSentAt = Number.NEGATIVE_INFINITY;
    return moved;
  }

  /** Any `$33` or `$35` from the OP-Z at `now`: it is still there, so a hold for its silence ends. */
  heard(now: number): void {
    this.lastReportAt = now;
  }

  /**
   * A `$33` progress value at `now` (seconds): the part of the requested file the OP-Z expects next. While a file is
   * being sent it sets the pace. True when the OP-Z moved forward.
   */
  observeExpectedPart(part: number, now: number): boolean {
    this.heard(now);
    if (this.activeFileId !== null) {
      const lag = this.nextPart - part;
      if (lag > 50) {
        this.nextPart = Math.max(part, this.expectedPart);
        this.delayMs = Math.min(UploadState.maximumDelayMs, this.delayMs + 10);
        this.pausedUntil = now + 1;
        this.onPacing?.(`pacing: the OP-Z is ${lag} parts behind, back to part ${this.nextPart} after a 1 s pause`);
      } else if (lag > 20) {
        this.delayMs = Math.min(UploadState.maximumDelayMs, this.delayMs + 10);
      } else if (lag < 10) {
        this.delayMs = Math.max(UploadState.minimumDelayMs, this.delayMs - 1);
      }
    }
    if (part <= this.expectedPart) return false;
    this.expectedPart = part;
    return true;
  }

  get inFlightParts(): number {
    return Math.max(0, this.nextPart - this.expectedPart);
  }

  get sentAllFiles(): boolean {
    return this.descriptors.every((d) => this.sentLastFileIds.has(d.fileId));
  }

  isHosted(id: number): boolean {
    return id === SYNC_JOB_ID || this.files.has(id);
  }

  /** The next $53 part, or null while waiting (no request, too many parts in flight, or pacing). Time in seconds. */
  nextFrame(serverId: number, now: number): Uint8Array | null {
    if (this.activeFileId === null || this.inFlightParts >= UploadState.maximumInFlightParts) return null;
    this.lastReportAt ??= now;
    if (now - this.lastReportAt > 2) {
      // TE's host pauses while the OP-Z is silent: it may be struggling.
      if (!this.holding) this.onPacing?.("pacing: nothing from the OP-Z for 2 s, holding the parts");
      this.holding = true;
      return null;
    }
    this.holding = false;
    if (now < this.pausedUntil || now - this.lastPartSentAt < this.delayMs / 1000) return null;
    const id = this.activeFileId;
    const data = id === SYNC_JOB_ID ? this.syncJob : this.files.get(id);
    if (data === undefined) {
      // The OP-Z asked for a file this job does not hold: nothing to send.
      this.activeFileId = null;
      return null;
    }
    const start = this.nextPart * PART_SIZE;
    if (start >= data.length) {
      this.activeFileId = null;
      return null;
    }
    const end = Math.min(start + PART_SIZE, data.length);
    const last = end === data.length;
    const payload = concat(
      u16le(serverId),
      u32le(id),
      u16le(this.nextPart),
      Uint8Array.of(last ? 1 : 0),
      deflate(data.subarray(start, end)),
    );
    this.lastPartSentAt = now;
    if (id !== SYNC_JOB_ID) this.sentBytes.set(id, Math.max(this.sentBytes.get(id) ?? 0, end));
    if (last) {
      if (id !== SYNC_JOB_ID) this.sentLastFileIds.add(id);
      this.activeFileId = null;
    } else {
      this.nextPart += 1;
    }
    return frame(0x53, payload);
  }
}

export interface FileSessionOptions {
  clock: Clock;
  serverId?: number;
  log?: (line: string) => void;
}

export interface PullOptions {
  /** Seconds to wait for the stream before asking again (default 2.5). */
  partTimeout?: number;
  /** Refuse more than this many bytes (default 12 MB). */
  maxSize?: number;
  /** Known size, for progress. */
  expectedSize?: number;
  onProgress?: (p: FileProgress) => void;
}

export interface PushOptions {
  /** Plug ids to remove in the same sync job (`{"operation":"remove","plugId":…}`). */
  remove?: readonly number[];
  /**
   * Seconds without the OP-Z moving forward (a new file or a later part asked for, more progress) before giving up
   * (default 15).
   */
  idleTimeout?: number;
  /** Seconds to wait after `$33 127` for files the OP-Z did not ask for (default 2). */
  grace?: number;
  /** Attempts at a sync job that stalls, the first included (default 3). */
  tries?: number;
  onProgress?: (p: FileProgress) => void;
}

export interface PushResult {
  /** Paths the OP-Z downloaded. */
  requested: string[];
  /** Paths it skipped because the file on the device already had the same CRC. */
  skipped: string[];
}

function hex8(value: number): string {
  return value.toString(16).padStart(8, "0");
}

function seconds(value: number): string {
  return `${value.toFixed(2)} s`;
}

/** One file-service session. Open, pull and push, close; one at a time. */
export class FileSession {
  readonly transport: Transport;
  readonly clock: Clock;
  readonly serverId: number;
  readonly log: (line: string) => void;
  clientId: number | null = null;
  stateCrc: number | null = null;
  /** The last `$07` (TE's ChainState) the OP-Z sent during this session (it comes with the first hello of a state session). */
  chainState: Uint8Array | null = null;
  private lastKeepalive = Number.NEGATIVE_INFINITY;
  private active = 0;

  constructor(transport: Transport, options: FileSessionOptions) {
    this.transport = transport;
    this.clock = options.clock;
    this.serverId = options.serverId ?? SERVER_ID;
    this.log = options.log ?? (() => {});
  }

  private sid(): Uint8Array {
    return u16le(this.serverId);
  }

  private async recv(timeoutSeconds: number): Promise<[number, Uint8Array] | null> {
    const raw = await this.transport.receive(timeoutSeconds * 1000);
    if (raw === null) return null;
    try {
      const f = decodeFrame(raw);
      const p = f.payload;
      if (f.id === 0x07 && p.length === 20) this.chainState = p;
      if (f.id === 0x33 && p.length >= 7 && p[2] === STATUS_IDLE && readU16le(p, 0) === this.clientId) {
        this.stateCrc = readU32le(p, 3);
      }
      return [f.id, p];
    } catch (e) {
      if (e instanceof OpzProtocolError) return null;
      throw e;
    }
  }

  private keepalive(force = false): void {
    const now = this.clock.now();
    if (force || now - this.lastKeepalive >= 1.0) {
      this.transport.send(helloFrame(this.serverId));
      this.transport.send(frame(0x52, concat(this.sid(), Uint8Array.of(this.active))));
      this.lastKeepalive = now;
    }
  }

  private requireOpen(): number {
    if (this.clientId === null) throw new Error("the file session is not open");
    return this.clientId;
  }

  /**
   * Open the session. An unbound OP-Z answers the advert (`$51` → `$34`). One still bound to this server id (a
   * session closed less than 6 s ago: `$55` ends a sync, not the binding) ignores adverts until the binding times
   * out [code `0x80126e4c`, `0x80127338`]. `resume`, the client of a session this host closed under 5 s ago: one
   * `$52` keeps that binding, and the client's idle `$33` (status 255, every second) brings its state CRC; the `$52`
   * binds an unbound OP-Z too [code `0x80127230`]. Only one: repeated, it would keep a binding that is not this
   * host's alive for good. Without `resume`, no `$52` before the `$34` (a page reloaded within 6 s waits it out).
   */
  async open(timeoutSeconds = 10, resume?: { clientId: number }): Promise<void> {
    // Idle reports queued since the last session would vouch for a binding and a state that may be gone.
    for (let i = 0; i < 4096 && (await this.transport.receive(0)) !== null; i++);
    this.transport.send(helloFrame(this.serverId));
    this.transport.send(frame(0x51, this.sid()));
    if (resume) this.transport.send(frame(0x52, concat(this.sid(), Uint8Array.of(0))));
    const start = this.clock.now();
    let lastAdvert = start;
    let adverts = 1;
    while (this.clock.now() - start < timeoutSeconds) {
      if (this.clock.now() - lastAdvert > 1.5) {
        this.transport.send(frame(0x51, this.sid()));
        lastAdvert = this.clock.now();
        adverts += 1;
      }
      const msg = await this.recv(0.25);
      if (msg === null) continue;
      const [id, p] = msg;
      let how: string;
      if (id === 0x34 && p.length >= 6) {
        this.clientId = readU16le(p, 0);
        this.stateCrc = readU32le(p, 2);
        how = `${adverts} advert${adverts > 1 ? "s" : ""}`;
      } else if (
        resume &&
        id === 0x33 &&
        p.length >= 7 &&
        p[2] === STATUS_IDLE &&
        readU16le(p, 0) === resume.clientId
      ) {
        this.clientId = resume.clientId;
        this.stateCrc = readU32le(p, 3);
        how = "still bound";
      } else continue;
      this.log(
        `session open: client ${this.clientId}, state CRC ${hex8(this.stateCrc)} ` +
          `(${seconds(this.clock.now() - start)}, ${how})`,
      );
      this.active = 0;
      this.keepalive(true);
      return;
    }
    throw new OpzTimeoutError(
      "Your OP-Z did not answer. Check that it is switched on (not in content mode), connected, and that teenage " +
        `engineering's OP-Z app is closed, then try again. ${NOTHING_CHANGED}`,
    );
  }

  async close(): Promise<void> {
    if (this.clientId === null) return;
    this.active = 0;
    this.transport.send(frame(0x52, concat(this.sid(), Uint8Array.of(0))));
    this.transport.send(frame(0x55, this.sid()));
    this.clientId = null;
    this.log("session closed");
  }

  /** Download one served file (settings, projects). */
  async pull(path: string, options: PullOptions = {}): Promise<Uint8Array> {
    const clientId = this.requireOpen();
    const partTimeout = options.partTimeout ?? 2.5;
    const cap = options.maxSize ?? 12_000_000;
    const total = options.expectedSize ?? 0;
    const started = this.clock.now();
    this.active = 0;
    const fid = downloadFileId(path);
    const got = new Map<number, Uint8Array>();
    let want = 0;
    let bytes = 0;
    let lastPart: number | null = null;
    let retries = 0;
    // Seconds between parts, averaged: a slow link (Bluetooth) may space them wider than USB's pause limit.
    let gap = 0;
    this.keepalive(true);
    options.onProgress?.({ file: path, done: 0, total });
    for (;;) {
      this.transport.send(frame(0x35, concat(this.sid(), u32le(fid), u16le(want))));
      const deadline = this.clock.now() + partTimeout;
      let progressed = false;
      let lastRx: number | null = null;
      while (this.clock.now() < deadline) {
        this.keepalive();
        const pause = Math.max(0.3, 4 * gap);
        if (progressed && lastRx !== null && this.clock.now() - lastRx > pause) break; // stream paused: ask again
        const msg = await this.recv(0.05);
        if (msg?.[0] !== 0x53 || msg[1].length < 9) continue;
        const p = msg[1];
        if (readU16le(p, 0) !== clientId || readU32le(p, 2) !== fid) continue;
        const part = readU16le(p, 6);
        if (part < want) continue;
        let chunk: Uint8Array;
        try {
          chunk = inflate(p.subarray(9), PART_SIZE);
        } catch (e) {
          if (e instanceof OpzProtocolError) continue;
          throw e;
        }
        if (!got.has(part)) bytes += chunk.length;
        got.set(part, chunk);
        if (p[8]) lastPart = part;
        const at = this.clock.now();
        if (lastRx !== null) gap = gap === 0 ? at - lastRx : gap * 0.75 + (at - lastRx) * 0.25;
        lastRx = at;
        if (part === want) {
          progressed = true;
          retries = 0;
          while (got.has(want)) want += 1;
          if (bytes > cap) {
            throw new OpzProtocolError(`${path} on the OP-Z is larger than expected (over ${cap} bytes).`, {
              deviceChange: "none",
            });
          }
          options.onProgress?.({ file: path, done: bytes, total });
        }
        if (lastPart !== null && want > lastPart) {
          const parts: Uint8Array[] = [];
          for (let i = 0; i <= lastPart; i++) parts.push(got.get(i)!);
          const data = concat(...parts);
          this.log(
            `pulled ${path}: ${data.length} bytes in ${lastPart + 1} parts, ${seconds(this.clock.now() - started)}`,
          );
          options.onProgress?.({ file: path, done: data.length, total: data.length });
          return data;
        }
      }
      // The OP-Z serves the settings and projects only; other ids get no answer at all.
      if (got.size === 0 && !(fid <= 12 && fid !== SYNC_JOB_ID)) {
        throw new OpzProtocolError(`Your OP-Z does not share ${path} with this app. ${NOTHING_CHANGED}`, {
          deviceChange: "none",
        });
      }
      if (!progressed) {
        retries += 1;
        if (retries >= 3) {
          throw new OpzTimeoutError(
            got.size === 0
              ? `Your OP-Z stopped answering (${path} never came). ${NOTHING_CHANGED} Try again.`
              : `Your OP-Z stopped sending ${path} part way (part ${want} never came). ${NOTHING_CHANGED} Try again.`,
          );
        }
      }
    }
  }

  /**
   * Serve one sync job. The OP-Z downloads syncjob.json, then each listed file unless the file already at its path
   * has the listed CRC. Done when it reports `$33 127`, every file was sent and no part was asked for again in the
   * 1.5 s after the last one, or `grace` seconds after 127 for the files it skipped. A sync that stops moving forward (while it stalls the OP-Z keeps asking for the same part and
   * reporting the same progress, which is not progress) is ended and started again, `tries` times in all, as TE's app
   * does: the OP-Z writes nothing from an ended sync, and skips the files it already has from a finished one.
   */
  async push(files: readonly UploadFile[], options: PushOptions = {}): Promise<PushResult> {
    const clientId = this.requireOpen();
    for (const f of files) checkUploadPath(f.path);
    const idleTimeout = options.idleTimeout ?? 15;
    const tries = Math.max(1, options.tries ?? 3);
    for (let attempt = 1; ; attempt++) {
      const result = await this.serve(files, options, clientId, idleTimeout);
      if (result !== null) return result;
      if (attempt >= tries) {
        throw new OpzTimeoutError(
          `Your OP-Z stopped taking files for ${idleTimeout} seconds${tries > 1 ? ` (${tries} tries)` : ""}. The ` +
            "transfer did not finish; some files may or may not have been written. If your OP-Z seems stuck, " +
            "restart it, then try again.",
          { deviceChange: "unknown" },
        );
      }
      this.log(`push stalled for ${idleTimeout} s: starting it again (try ${attempt + 1} of ${tries})`);
      await this.settle(1);
    }
  }

  /** Keep-alives with sync-active 0 for `secondsToWait`: the OP-Z ends a stalled sync. */
  private async settle(secondsToWait: number): Promise<void> {
    const until = this.clock.now() + secondsToWait;
    this.keepalive(true);
    while (this.clock.now() < until) {
      this.keepalive();
      await this.recv(0.05);
    }
  }

  /** One attempt at a sync job; null when the OP-Z stopped moving forward for `idleTimeout` seconds. */
  private async serve(
    files: readonly UploadFile[],
    options: PushOptions,
    clientId: number,
    idleTimeout: number,
  ): Promise<PushResult | null> {
    const grace = options.grace ?? 2;
    const state = new UploadState(files, options.remove ?? []);
    state.onPacing = (line) => this.log(line);
    const paths = new Map(state.descriptors.map((d) => [d.fileId, d.path] as const));
    const total = state.descriptors.reduce((n, d) => n + d.size, 0);
    const requested = new Set<number>();
    let reported = -1;
    const progress = (file: string) => {
      let done = 0;
      for (const n of state.sentBytes.values()) done += n;
      if (done !== reported) {
        reported = done;
        options.onProgress?.({ file, done, total });
      }
    };
    // The sync may change the settings: their CRC is unknown until the next idle report.
    this.stateCrc = null;
    this.active = 1;
    this.keepalive(true);
    const started = this.clock.now();
    let lastProgress = this.clock.now();
    let lastStatus = 0;
    let doneAt: number | null = null;
    let sawDone = false;
    for (;;) {
      const now = this.clock.now();
      const activeId = state.activeFileId;
      const backlog = this.transport.pendingBytes ?? 0;
      const out = backlog > SEND_BACKLOG ? null : state.nextFrame(this.serverId, now);
      if (out !== null) {
        this.transport.send(out);
        if (activeId !== null && activeId !== SYNC_JOB_ID) progress(paths.get(activeId) ?? "");
      }
      const msg = await this.recv(0.002);
      if (msg) {
        const [id, p] = msg;
        if (id === 0x35 && p.length === 8 && readU16le(p, 0) === clientId) {
          state.heard(now);
          if (state.acceptRequest(p)) lastProgress = now;
          const fid = state.activeFileId;
          if (fid !== null && paths.has(fid)) requested.add(fid);
          if (fid !== null && !state.isHosted(fid)) this.log(`the OP-Z asked for unknown file id ${fid}`);
          doneAt = null;
        } else if (id === 0x33 && p.length >= 7 && readU16le(p, 0) === clientId) {
          state.heard(now);
          const status = p[2];
          const value = readU32le(p, 3);
          if (status >= 1 && status <= 126) {
            if (state.observeExpectedPart(value, now) || status > lastStatus) lastProgress = now;
            lastStatus = Math.max(lastStatus, status);
          } else if (status === STATUS_DONE && doneAt === null) {
            doneAt = now;
            // Only the first counts as progress: a sync missing a part repeats 127 and the request for that part.
            if (!sawDone) {
              lastProgress = now;
              this.log("OP-Z reports sync complete");
            }
            sawDone = true;
          }
        }
      }
      // 127 is also the share of bytes received, so it can come with the last parts on their way or lost. Sync-active
      // stays 1 meanwhile: a 0 would end a sync still missing a part, writing nothing [code `0x80127230`], and a 1
      // starts nothing while the OP-Z is in sync mode. It asks again for a missing part a second after the last one
      // it got, so the job is done once no request came for `SETTLE` seconds after the last part; `grace` when it
      // skipped files (it never asks for them).
      if (doneAt !== null && state.activeFileId === null) {
        const wait = state.sentAllFiles ? SETTLE : grace;
        if (now - Math.max(doneAt, state.lastPartSentAt) >= wait) break;
      }
      if (now - lastProgress > idleTimeout) {
        this.active = 0;
        this.keepalive(true);
        return null;
      }
      this.keepalive();
    }
    this.active = 0;
    this.keepalive(true);
    options.onProgress?.({ file: "", done: total, total });
    let sent = 0;
    for (const n of state.sentBytes.values()) sent += n;
    this.log(
      `push done: ${sent} of ${total} bytes sent, ${seconds(this.clock.now() - started)}, ` +
        `parts every ${state.delayMs} ms at the end`,
    );
    const ids = [...paths.keys()];
    return {
      requested: ids.filter((i) => requested.has(i)).map((i) => paths.get(i)!),
      skipped: ids.filter((i) => !requested.has(i)).map((i) => paths.get(i)!),
    };
  }
}
