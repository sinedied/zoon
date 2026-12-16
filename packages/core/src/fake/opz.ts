/**
 * An in-memory OP-Z speaking the device side of the same SysEx protocols, for tests and the app's demo mode. It
 * models the documented firmware behavior from reverse-engineering notes and hardware runs, not everything:
 *
 * - `$00` hello → `$01`; the first hello of a StateSync session also brings the opening burst: `$11` (serial, OS
 *   version), `$03` (play), `$04` (synth), `$07` (chain state: the active project and pattern), `$0C` (global block)
 *   and the active project's bank, part by part (`$06`, the UI state, only when it changes): each `$09` waits for its `$0B` ack, `$0A` is the
 *   last, `$08` starts it over. The session ends 5 s after the last hello. While a client is connected the `live…`
 *   methods change what it mirrors as the device does: a knob sends `$0E` (the track's 18 bytes), a pattern edit a
 *   `$02` delta, and the play, UI, synth, chain and global states their message.
 * - `$51` advertise (after a hello) → `$34` (client id, CRC of plugs.json + slotConfiguration.json), only while no
 *   server is bound. A `$52` binds an unbound client to its server id; `$55` ends a sync but keeps the binding; the
 *   binding ends 6 s after the bound server's last `$52` [code `0x80126e4c`, `0x80127230`, `0x80127338`]. While
 *   bound and not syncing, `$33` status 255 with the state CRC every second.
 * - Downloads: ids 0 (slot map), 1 (plugs.json), 3–12 (projects 1–10), auto-advancing `$53` parts. Others: silence.
 * - Sync jobs: syncjob.json, then each listed file unless the file at that path has the listed CRC (0 is always
 *   fetched); paths more than one folder deep are fetched but dropped at the end, and the sync still reports `$33 127`.
 *   While syncing, `$33` every 200 ms: status 1 + received/listed bytes × 127, value the part of the current file
 *   expected next (0 at each file). A part that does not arrive is asked for again after 1 s, for good. `$55` (close)
 *   or `$52` with sync-active 0 ends a sync without writing anything; after the job the OP-Z stays in sync mode,
 *   reporting 127, until the host sets sync-active 0 (a `$52` 1 meanwhile starts nothing) [code `0x8012702c`,
 *   `0x80127230`]. After the sync: files written, `remove` operations
 *   delete the plug and its sample, `settings/patch.json` is imported (engine registered, plug imported if new or newer,
 *   tracks assigned only if listed) and kept (so identical bytes pushed again are skipped and not re-imported).
 * - Text commands: `restart-into-content` switches to content mode (no MIDI answers until a FakeDisk ejects);
 *   `restart-into-synth` restarts (presets sent by patch are dropped); the verbose-log and debug pairs set flags.
 * - Every start (and restart) loads the user-mask presets of `config/userPresets.dat` for installed plugs.
 *
 * Time is `clock`: real time by default (the app's demo), a VirtualClock in tests (no real waiting).
 */

import { concat, fromUtf8, readU16le, readU32le, u16le, u32le, utf8 } from "../bytes.ts";
import { crc32 } from "../crc32.ts";
import { type DevicePreset, devicePresets } from "../formats/patch.ts";
import { GLOBAL_LAYOUT, PATTERN_LAYOUT, PATTERN_SIZE, SOUND_BYTES } from "../formats/pattern.ts";
import { emptyProjectLike, projectNumber, projectPath } from "../formats/project.ts";
import {
  type DevicePlug,
  PLUGS,
  type PlugsFile,
  parsePlugs,
  parseSlotMap,
  SLOT_CONFIGURATION,
  type SlotMap,
  serializePlugs,
  serializeSlotMap,
} from "../formats/settings.ts";
import { storedUserPresets, USER_PRESETS, userPresetsProblems } from "../formats/userpresets.ts";
import {
  encodeChain,
  encodeDelta,
  encodeModule,
  encodeSampler,
  encodeSamplerUi,
  encodeUi,
  type LiveModule,
  type LiveSampler,
  type LiveSamplerUi,
  type LiveUi,
  SAMPLE_VIZ_SIZE,
  SS,
  samplerLength,
  VIZ_PART_DATA,
} from "../live/messages.ts";
import { type DeviceIdentity, encodeIdentity } from "../statesync.ts";
import { decodeFrame, frame } from "../sysex.ts";
import { decodeTextCommand } from "../textcommands.ts";
import { PROJECT_COUNT, SLOTS_PER_TRACK } from "../tracks.ts";
import { type Clock, realClock, type Transport } from "../transport.ts";
import { deflate, inflate } from "../zlib.ts";

const PART = 200;
const STATE_TIMEOUT = 5.0;
const OPZ_SESSION = 0x95f5;
const BANK_CHUNK = 178;

/** The fake's sample packs: a drum pack's 24 slices (their lengths in picture bytes), a synth track's one sample. */
function fakeSlices(track: number): number[] {
  return track < 4 ? Array.from({ length: 24 }, (_, i) => 150 + ((i * 97 + track * 31) % 230)) : [6200];
}

/** The waveform picture of the fake's pack on a track: each byte a point's amplitude, as the OS draws its own. */
export function fakePicture(track: number): Uint8Array {
  const out = new Uint8Array(SAMPLE_VIZ_SIZE);
  let seed = 0x1234 + track * 977;
  const noise = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 16) / 65536;
  };
  let at = 0;
  for (const len of fakeSlices(track)) {
    for (let i = 0; i < len && at + i < SAMPLE_VIZ_SIZE; i++) {
      const x = i / len;
      const env =
        track < 4
          ? Math.exp(-x * 5)
          : Math.min(1, x * 12) * (0.75 + 0.25 * Math.sin(x * 40)) * Math.min(1, (1 - x) * 6);
      out[at + i] = Math.round(250 * env * (0.35 + 0.65 * noise()));
    }
    at += len;
  }
  return out;
}
const UPLOAD_RETRY = 1.0;
const SYNC_STATUS = 0.2;
const STATUS_DONE = 127;
const STATUS_IDLE = 255;
/** The client drops a server 6 s after its last `$52` [code `0x80127168`]. */
const SERVER_TIMEOUT = 6.0;
/** `$33` status 255 (the state CRC) every second while bound and not syncing [code `0x801271bc`]. */
const IDLE_REPORT = 1.0;

export interface FakeState {
  /** Every file under the OP-Z's user root, by path. */
  files: Map<string, Uint8Array> | Record<string, Uint8Array>;
  /** One-based. Default project 1, pattern 1. */
  active?: { project: number; pattern: number };
}

export interface FakeOpzOptions {
  /** Delay before each answer reaches the host (default 1 ms). */
  latencyMs?: number;
  /** Default: real time. Pass a VirtualClock in tests. */
  clock?: Clock;
  /** The client id the OP-Z gives the file session (default 21899, as on a real unit). */
  clientId?: number;
  /** What `$11` says (default serial "F0000001", OS "1.2.45+" as a stock unit sends it). */
  identity?: DeviceIdentity;
  /**
   * Keep settings/patch.json after importing it (default true, as the device does): pushing identical bytes again
   * is then skipped by the CRC rule and nothing is re-imported (zoon adds a nonce to every patch).
   */
  keepPatch?: boolean;
}

export type FakeFault =
  /** The device drops part `part` of `path` when serving it (a lost MIDI message). */
  | { kind: "drop-part"; path: string; part: number; times?: number }
  /** A part the host uploads for `path` gets lost (the device asks for it again after 1 s). */
  | { kind: "drop-upload-part"; path: string; part: number; times?: number }
  /** The device serves a changed copy of `path` (default: one byte flipped), after `skip` good reads. */
  | {
      kind: "corrupt-read";
      path: string;
      times?: number;
      skip?: number;
      transform?: (data: Uint8Array) => Uint8Array;
    }
  /** The device takes `path` in a sync but does not write it (as on a CRC failure). */
  | { kind: "refuse-write"; path: string; times?: number }
  /** The device ignores the host's next `$51` advertisements. */
  | { kind: "ignore-advert"; times?: number }
  /** The device answers nothing at all. */
  | { kind: "silent" };

export type FakeMode = "normal" | "content";

/** What a live client mirrors besides the bank: the fake's dials page, buttons, transport and battery. */
export interface FakeLiveState {
  track: number;
  octave: number;
  playing: boolean;
  ui: LiveUi;
  battery: number;
  volume: number;
  /** The mic: mic mode on, its level (1–16), the FX it goes into (bit 0 FX1, bit 1 FX2). */
  mic: { mode: boolean; level: number; effect: number };
  /** The inputs (bit 0 headset, 1 mic, 2 module, 3 USB) and whether they play through. */
  input: { sources: number; monitoring: boolean };
  /** The sampler's input meter (0–15) and gain (0–12, 3 is 0 dB). */
  audio: { level: number; gain: number };
  module: LiveModule;
  sampler: LiveSampler;
  samplerUi: LiveSamplerUi;
}

/** The buttons a `liveHold` can press. */
export type FakeButton = "shift" | "tempo" | "mixer" | "screen" | "stop" | "record" | "track" | "project";

interface Queued {
  readyAt: number;
  data: Uint8Array;
}

interface ManifestEntry {
  fileId?: number;
  path?: string;
  crc?: number;
  size?: number;
  operation?: string;
  plugId?: number;
}

/** Built `$53` frames and bank streams by content, shared by every fake (demo states repeat across tests). */
const SHARED = new Map<string, Uint8Array[]>();
const SHARED_MAX = 64;

function shared(key: string, build: () => Uint8Array[]): Uint8Array[] {
  let hit = SHARED.get(key);
  if (hit === undefined) {
    hit = build();
    SHARED.set(key, hit);
    if (SHARED.size > SHARED_MAX) SHARED.delete(SHARED.keys().next().value!);
  }
  return hit;
}

function flipMiddle(data: Uint8Array): Uint8Array {
  const out = data.slice();
  if (out.length) out[out.length >> 1] ^= 0x01;
  return out;
}

export class FakeOpz {
  readonly files: Map<string, Uint8Array>;
  readonly clock: Clock;
  readonly clientId: number;
  readonly identity: DeviceIdentity;
  readonly latency: number;
  readonly keepPatch: boolean;
  /** One-based active project and pattern (what `$07` reports). */
  active: { project: number; pattern: number };
  mode: FakeMode = "normal";
  verboseLog = false;
  /** The OS's debug flag (`enable-debug`): on a real unit, USB then carries the log port. */
  debugMode = false;
  /** Presets per plug id as last imported (RAM only: a restart drops them). */
  presets = new Map<number, DevicePreset[]>();
  /** What the fake did, for test failure messages. */
  readonly log: string[] = [];
  /** Completed sync jobs. */
  syncCount = 0;
  /** Paths written by the last sync. */
  written = new Set<string>();
  /** Paths the last sync asked the host for. */
  requested = new Set<string>();
  readonly faults: FakeFault[] = [];
  private out: Queued[] = [];
  private hello = false;
  /** The file server this client is bound to (a `$52` binds it), and when its last `$52` came. */
  private serverId: number | null = null;
  private serverSeenAt = 0;
  /** When the next idle `$33` (status 255) is due. */
  private idleAt: number | null = null;
  private lastHello: number | null = null;
  private syncing = false;
  /** The job is done but the OP-Z stays in sync mode, reporting `$33` 127, until the host sets sync-active 0. */
  private finished = false;
  private incoming = new Map<number, Uint8Array[]>();
  private incomingSize = new Map<number, number>();
  private manifest: ManifestEntry[] = [];
  private queue: ManifestEntry[] = [];
  private staged = new Map<string, Uint8Array>();
  private waiting: { fid: number; since: number; retries: number } | null = null;
  /** Bytes of the files the sync job lists, and of those received so far (`$33` status is their ratio). */
  private jobBytes = 0;
  private bytesReceived = 0;
  /** When the next `$33` progress report is due during a sync. */
  private statusAt: number | null = null;
  private readonly partCache = new Map<string, { data: Uint8Array; frames: Uint8Array[] }>();
  /** What a live client sees of the device besides the bank. */
  readonly live: FakeLiveState = {
    track: 0,
    octave: 0,
    playing: false,
    ui: {
      page: 0,
      heldStep: null,
      selectedStep: null,
      clearProgress: 0,
      shift: false,
      tempo: false,
      mixer: false,
      screen: false,
      stop: false,
      record: false,
      track: false,
      project: false,
    },
    battery: 87,
    volume: 200,
    mic: { mode: false, level: 1, effect: 0 },
    input: { sources: 2, monitoring: false },
    audio: { level: 0, gain: 3 },
    module: { caps: 0, status: 0, name: "", connected: false },
    sampler: { start: 0, end: 0, loopIn: 0, loopOut: 0, pitch: 0, gain: 0, reverse: false, playMode: 0 },
    samplerUi: { slice: null, create: 0, record: 0, page: 0, open: false, testTone: false },
  };
  /** The waveform picture on its way: its zlib stream and the next part. */
  private vizJob: { z: Uint8Array; next: number } | null = null;
  /** The track the picture was drawn for. */
  private vizTrack: number | null = null;
  /** The master's change counter: each pattern edit is one, a bank transfer starts from it. */
  private stamp = 1;
  /** The bank on its way to the client: its zlib stream and the next part to send. */
  private bankJob: { transfer: number; address: number; z: Uint8Array; next: number } | null = null;

  constructor(state?: FakeState, options: FakeOpzOptions = {}) {
    const files = state?.files ?? new Map<string, Uint8Array>();
    this.files = new Map(files instanceof Map ? files : Object.entries(files));
    this.active = { ...(state?.active ?? { project: 1, pattern: 1 }) };
    this.clock = options.clock ?? realClock;
    this.clientId = options.clientId ?? 21899;
    this.identity = options.identity ?? { serial: "F0000001", firmware: "1.2.45+" };
    this.latency = (options.latencyMs ?? 1) / 1000;
    this.keepPatch = options.keepPatch ?? true;
    if (!this.files.has(PLUGS)) this.files.set(PLUGS, serializePlugs({ engines: [], plugs: [] }));
    if (!this.files.has(SLOT_CONFIGURATION)) this.files.set(SLOT_CONFIGURATION, serializeSlotMap({ tracks: [] }));
    this.presets = this.storedPresets();
  }

  // -- inspection ------------------------------------------------------------------------------------------------

  slotMap(): SlotMap {
    return parseSlotMap(this.files.get(SLOT_CONFIGURATION)!);
  }

  plugs(): PlugsFile {
    return parsePlugs(this.files.get(PLUGS)!);
  }

  /** Project n's file (the OS's empty project if there is none). */
  project(n: number): Uint8Array {
    return this.files.get(projectPath(n)) ?? emptyProjectLike();
  }

  stateCrc(): number {
    return crc32(concat(this.files.get(PLUGS)!, this.files.get(SLOT_CONFIGURATION)!));
  }

  // -- control ---------------------------------------------------------------------------------------------------

  inject(fault: FakeFault): void {
    this.faults.push(fault);
  }

  clearFaults(): void {
    this.faults.length = 0;
  }

  /** The host's MIDI connection to this OP-Z (every transport shares the one port). */
  transport(): Transport {
    const fake = this;
    return {
      clock: this.clock,
      send(message: Uint8Array): void {
        fake.receiveFromHost(message);
      },
      receive(timeoutMs: number): Promise<Uint8Array | null> {
        return fake.sendToHost(timeoutMs);
      },
      close(): void {},
    };
  }

  /** What a start loads: the user-mask presets of `config/userPresets.dat` for installed plugs (none if it is bad). */
  private storedPresets(): Map<number, DevicePreset[]> {
    const out = new Map<number, DevicePreset[]>();
    const file = this.files.get(USER_PRESETS);
    if (file === undefined || userPresetsProblems(file).length) return out;
    const installed = new Set(this.plugs().plugs.map((p) => p.id));
    for (const [id, presets] of storedUserPresets(file)) if (installed.has(id)) out.set(id, presets);
    return out;
  }

  /** A restart: StateSync and file sessions end, presets sent by patch are gone, stored presets are loaded. */
  restart(): void {
    this.presets = this.storedPresets();
    this.lastHello = null;
    this.hello = false;
    this.bankJob = null;
    this.serverId = null;
    this.idleAt = null;
    this.syncing = false;
    this.finished = false;
    this.waiting = null;
    this.out = [];
    this.log.push("restart");
  }

  /** Content mode: the disk is up, MIDI is silent (`FakeDisk` puts it back with `eject()`). */
  enterContentMode(): void {
    this.restart();
    this.mode = "content";
    this.log.push("content mode");
  }

  /** Back to normal mode after content mode: drops user samples in no slot (or whose file is gone) and their files. */
  leaveContentMode(): string[] {
    const plugs = this.plugs();
    const slots = this.slotMap();
    const assigned = new Set(slots.tracks.flatMap((t) => t.packs.map((p) => p.id)));
    const keep: DevicePlug[] = [];
    for (const p of plugs.plugs) {
      if (p.flags & 2 && (!this.files.has(p.samples) || !assigned.has(p.id))) {
        this.log.push(`found unassigned or dangling user sample ${p.id}, removing`);
        this.presets.delete(p.id);
      } else keep.push(p);
    }
    plugs.plugs = keep;
    const named = new Set(keep.map((p) => p.samples));
    const gone = [...this.files.keys()].filter((f) => f.startsWith("samplepacks/user/") && !named.has(f)).sort();
    for (const f of gone) {
      this.files.delete(f);
      this.log.push(`remove unused sample pack ${f}`);
    }
    this.save(plugs, slots);
    this.restart();
    this.mode = "normal";
    return gone;
  }

  // -- transport ---------------------------------------------------------------------------------------------------

  private takeFault<K extends FakeFault["kind"]>(
    kind: K,
    match: (f: Extract<FakeFault, { kind: K }>) => boolean,
  ): Extract<FakeFault, { kind: K }> | null {
    const i = this.faults.findIndex((f) => f.kind === kind && match(f as Extract<FakeFault, { kind: K }>));
    if (i < 0) return null;
    const f = this.faults[i] as Extract<FakeFault, { kind: K }> & { times?: number };
    if (f.kind !== "silent") {
      const left = (f.times ?? 1) - 1;
      if (left <= 0) this.faults.splice(i, 1);
      else f.times = left;
    }
    return f;
  }

  private get silent(): boolean {
    return this.mode !== "normal" || this.faults.some((f) => f.kind === "silent");
  }

  private emit(data: Uint8Array): void {
    this.out.push({ readyAt: this.clock.now() + this.latency, data });
  }

  private receiveFromHost(raw: Uint8Array): void {
    if (this.silent) return;
    if (raw[5] === 0x62) {
      const command = decodeTextCommand(raw);
      if (command !== null) this.onTextCommand(command);
      return;
    }
    let f: ReturnType<typeof decodeFrame>;
    try {
      f = decodeFrame(raw);
    } catch {
      return;
    }
    if (f.id === 0x00) this.on00(f.payload);
    else if (f.id === SS.ack) this.on0b(f.payload);
    else if (f.id === SS.restart) this.on08();
    else if (f.id === SS.vizRequest) this.startViz(false);
    else if (f.id === SS.vizAck) this.on17(f.payload);
    else if (f.id === 0x51) this.on51(f.payload);
    else if (f.id === 0x52) this.on52(f.payload);
    else if (f.id === 0x55) this.on55(f.payload);
    else if (f.id === 0x35) this.on35(f.payload);
    else if (f.id === 0x53) this.on53(f.payload);
  }

  private async sendToHost(timeoutMs: number): Promise<Uint8Array | null> {
    const deadline = this.clock.now() + Math.max(0, timeoutMs) / 1000;
    for (;;) {
      this.tick();
      const now = this.clock.now();
      const head = this.out[0];
      if (head !== undefined && head.readyAt <= now + 1e-9 && !this.silent) {
        this.out.shift();
        return head.data;
      }
      if (now >= deadline - 1e-9) return null;
      let wake = deadline;
      if (!this.silent) {
        if (head !== undefined) wake = Math.min(wake, head.readyAt);
        const retryAt = this.waiting !== null && this.syncing ? this.waiting.since + UPLOAD_RETRY : null;
        if (retryAt !== null && retryAt > now) wake = Math.min(wake, retryAt);
        if ((this.syncing || this.finished) && this.statusAt !== null && this.statusAt > now)
          wake = Math.min(wake, this.statusAt);
        const expiry = this.serverId === null ? null : this.serverSeenAt + SERVER_TIMEOUT;
        for (const t of [this.idleAt, expiry]) if (t !== null && t > now) wake = Math.min(wake, t);
      }
      if (wake <= now) wake = deadline;
      await this.clock.sleep((wake - now) * 1000);
    }
  }

  /**
   * Time-based device behaviour: the binding ends 6 s after the server's last `$52`; while bound and idle, `$33`
   * status 255 with the state CRC every second; while syncing, progress every 200 ms and an upload part that did not
   * come asked for again.
   */
  private tick(): void {
    if (this.silent) return;
    const now = this.clock.now();
    if (this.serverId !== null && now - this.serverSeenAt >= SERVER_TIMEOUT - 1e-9) {
      this.log.push(`server ${this.serverId} timed out`);
      if (this.syncing) this.abortSync("the server timed out");
      this.finished = false;
      this.serverId = null;
      this.idleAt = null;
    }
    if (
      this.serverId !== null &&
      !this.syncing &&
      !this.finished &&
      this.idleAt !== null &&
      now >= this.idleAt - 1e-9
    ) {
      this.emit(frame(0x33, concat(u16le(this.clientId), Uint8Array.of(STATUS_IDLE), u32le(this.stateCrc()))));
      this.idleAt = now + IDLE_REPORT;
    }
    if (!this.syncing && !this.finished) return;
    if (this.statusAt !== null && now >= this.statusAt - 1e-9) {
      this.reportProgress();
      this.statusAt = now + SYNC_STATUS;
    }
    const w = this.waiting;
    if (!this.syncing || w === null || now - w.since < UPLOAD_RETRY) return;
    // Forever, as the device does [code `0x8012c304`]: the sync ends only with the host ($52 0, $55, 6 s silence).
    const part = Math.floor(this.receivedSize(w.fid) / PART);
    this.log.push(`asking again for file ${w.fid} part ${part}`);
    this.request(w.fid, part);
    this.waiting = { fid: w.fid, since: now, retries: w.retries + 1 };
  }

  /**
   * `$33` during a sync: status 1 + the share of the listed bytes received × 127 (so it can read 127 just before the
   * last part lands), value the part of the file being fetched that is expected next (0 at each new file).
   */
  private reportProgress(): void {
    const w = this.waiting;
    const share = this.jobBytes > 0 ? Math.floor((this.bytesReceived * 127) / this.jobBytes) : 0;
    const status = this.finished ? STATUS_DONE : Math.min(STATUS_DONE, 1 + share);
    const part = w === null ? 0 : Math.floor(this.receivedSize(w.fid) / PART);
    this.emit(frame(0x33, concat(u16le(this.clientId), Uint8Array.of(status), u32le(part))));
  }

  // -- StateSync -------------------------------------------------------------------------------------------------

  private stateLive(): boolean {
    return this.lastHello !== null && this.clock.now() - this.lastHello <= STATE_TIMEOUT;
  }

  private address(): number {
    return ((this.active.project - 1) << 4) | (this.active.pattern - 1);
  }

  private on00(p: Uint8Array): void {
    this.hello = true;
    const fresh = !this.stateLive();
    this.lastHello = this.clock.now();
    this.emit(frame(0x01, concat(Uint8Array.of(OPZ_SESSION >> 8, OPZ_SESSION & 0xff), p.subarray(0, 2))));
    if (!fresh) return;
    this.emit(frame(0x11, encodeIdentity(this.identity)));
    this.emit(frame(SS.module, encodeModule(this.live.module)));
    this.emit(frame(SS.play, this.playState()));
    this.emit(frame(SS.synth, this.synthState()));
    this.emit(frame(SS.chain, this.chainState()));
    const project = this.project(this.active.project);
    this.emit(frame(0x0c, deflate(project.subarray(4, 4 + 568))));
    this.startBank();
  }

  private chainState(): Uint8Array {
    return encodeChain({
      project: this.active.project,
      pattern: this.active.pattern,
      chain: [this.active.pattern],
      pending: 0,
    });
  }

  private playState(): Uint8Array {
    return Uint8Array.of(this.live.octave & 0xff, (this.live.track & 0x0f) | (this.live.playing ? 0x10 : 0));
  }

  private synthState(): Uint8Array {
    const { mode, level, effect } = this.live.mic;
    const { sources, monitoring } = this.live.input;
    return Uint8Array.of(
      this.live.battery & 0xff,
      this.live.volume & 0xff,
      ((level - 1) & 0x0f) | ((effect & 3) << 4) | (monitoring ? 0x40 : 0),
      (sources & 0x0f) | (mode ? 0x10 : 0),
    );
  }

  /** A full bank to the client, from the current change counter: part 0 now, each next one after its ack. */
  private startBank(): void {
    const project = this.project(this.active.project);
    this.bankJob = { transfer: this.stamp, address: this.address(), z: this.bankStream(project), next: 0 };
    this.sendBankPart();
  }

  private sendBankPart(): void {
    const job = this.bankJob;
    if (job === null) return;
    const part = job.next;
    const last = (part + 1) * BANK_CHUNK >= job.z.length;
    const header = concat(u16le(job.address), u16le(job.transfer), u16le(part));
    this.emit(frame(last ? 0x0a : 0x09, concat(header, job.z.subarray(part * BANK_CHUNK, (part + 1) * BANK_CHUNK))));
    job.next += 1;
    if (last) this.bankJob = null;
  }

  /** `$0B`: the client has a part, the next one goes [code app `StateSync::updateSlaveDevice`]. */
  private on0b(p: Uint8Array): void {
    const job = this.bankJob;
    if (job === null || p.length !== 8 || p[0] !== 9) return;
    if (readU16le(p, 4) !== job.transfer || readU16le(p, 6) !== job.next - 1) return;
    this.sendBankPart();
  }

  /**
   * The waveform picture to the client (a `$15`, or `fresh`: the pack changed or a sampling ended): part 0 now, each next
   * one after its ack. A `$15` sends the picture as it is, the OS only draws a new one when the pack changes.
   */
  private startViz(fresh: boolean): void {
    if (!this.stateLive() || this.vizJob !== null) return;
    const track = this.live.track < 8 ? this.live.track : (this.vizTrack ?? 0);
    if (fresh || this.vizTrack === null) this.vizTrack = track;
    this.vizJob = { z: deflate(fakePicture(this.vizTrack), 1), next: 0 };
    this.sendVizPart();
  }

  private sendVizPart(): void {
    const job = this.vizJob;
    if (job === null) return;
    const n = job.next;
    const more = (n + 1) * VIZ_PART_DATA <= job.z.length;
    const data = job.z.subarray(n * VIZ_PART_DATA, (n + 1) * VIZ_PART_DATA);
    this.emit(frame(more ? SS.vizPart : SS.vizLast, concat(Uint8Array.of(n), data)));
    job.next += 1;
    if (!more) this.vizJob = null;
  }

  private on17(p: Uint8Array): void {
    if (this.vizJob === null || p.length !== 1 || p[0] !== this.vizJob.next - 1) return;
    this.sendVizPart();
  }

  /** `$08`: the client lost track of the bank, so a full one goes again. */
  private on08(): void {
    if (!this.stateLive()) return;
    this.log.push("bank asked for again");
    this.startBank();
  }

  // -- live: what a connected client mirrors ---------------------------------------------------------------------

  /** The open project's bytes, created if the device had none (live edits change it in place). */
  private openProject(): Uint8Array {
    const path = projectPath(this.active.project);
    let data = this.files.get(path);
    if (data === undefined) {
      data = emptyProjectLike();
      this.files.set(path, data);
    }
    return data;
  }

  /** The project changed in place: served copies are rebuilt. */
  private touched(): void {
    this.partCache.delete(projectPath(this.active.project));
    this.bankCache = null;
  }

  private patternAt(pattern: number): number {
    return 4 + 568 + (pattern - 1) * PATTERN_SIZE;
  }

  /** A knob turned: one byte of a track's sound in the active pattern (`$0E`, as the OS sends a knob). */
  liveParam(track: number, index: number, value: number): void {
    const project = this.openProject();
    const at = this.patternAt(this.active.pattern) + PATTERN_LAYOUT.sounds + track * SOUND_BYTES;
    project[at + index] = value & 0xff;
    this.touched();
    if (this.stateLive()) this.emit(frame(SS.sound, concat(Uint8Array.of(track), project.subarray(at, at + 18))));
  }

  /** A pattern edit (`pattern` 1–16, bytes at `offset` of it): one `$02` delta with the next change number. */
  liveEdit(pattern: number, offset: number, bytes: Uint8Array): void {
    const project = this.openProject();
    project.set(bytes, this.patternAt(pattern) + offset);
    this.touched();
    this.stamp = (this.stamp + 1) & 0xffff;
    const address = ((this.active.project - 1) << 4) | (pattern - 1);
    const delta = encodeDelta({ timestamp: this.stamp, address, type: 0, offset, data: bytes });
    if (this.stateLive()) this.emit(frame(SS.delta, delta));
  }

  liveTrack(track: number): void {
    this.live.track = track & 0x0f;
    if (!this.stateLive()) return;
    this.emit(frame(SS.play, this.playState()));
    // another sample pack on the active track: the OS draws and pushes its picture
    if (this.live.track < 8 && this.vizTrack !== null && this.live.track !== this.vizTrack) this.startViz(true);
  }

  /** The sampler's input meter and gain (`$1B`). */
  liveAudio(change: Partial<FakeLiveState["audio"]>): void {
    Object.assign(this.live.audio, change);
    const { level, gain } = this.live.audio;
    if (this.stateLive()) this.emit(frame(SS.audioVis, Uint8Array.of((level & 0x0f) | ((gain & 0x0f) << 4), 0, 0, 0)));
  }

  /** The expansion module: plugged in (its name), or out. */
  liveModule(change: Partial<LiveModule>): void {
    Object.assign(this.live.module, change);
    if (this.stateLive()) this.emit(frame(SS.module, encodeModule(this.live.module)));
  }

  /**
   * The sampler: open or closed, a slice selected (its start and end follow, on the fake's pack), its page, a
   * sampling's progress (its end pushes a new picture), or the sample's settings.
   */
  liveSampler(ui: Partial<LiveSamplerUi>, sample: Partial<LiveSampler> = {}): void {
    const was = this.live.samplerUi;
    const next = { ...was, ...ui };
    this.live.samplerUi = next;
    if (next.slice !== was.slice || next.open !== was.open) {
      const lens = fakeSlices(this.live.track);
      const step = samplerLength(this.live.track) / SAMPLE_VIZ_SIZE;
      const i = next.open ? Math.min(next.slice ?? 0, lens.length - 1) : -1;
      const from = i < 0 ? 0 : lens.slice(0, i).reduce((a, b) => a + b, 0);
      const start = Math.round(from * step);
      const end = i < 0 ? 0 : Math.round((from + lens[i]!) * step);
      Object.assign(this.live.sampler, { start, end, loopIn: start, loopOut: end });
    }
    Object.assign(this.live.sampler, sample);
    if (!this.stateLive()) return;
    this.emit(frame(SS.samplerUi, encodeSamplerUi(next)));
    this.emit(frame(SS.sampler, encodeSampler(this.live.sampler)));
    if (was.record > 0 && next.record === 0) this.startViz(true);
  }

  livePlaying(playing: boolean): void {
    this.live.playing = playing;
    if (!this.stateLive()) return;
    this.emit(frame(SS.play, this.playState()));
    if (playing) this.emit(frame(SS.position, new Uint8Array(17)));
  }

  /** The dials' page, a held step (null: none), or a button held or released. */
  liveUi(change: Partial<LiveUi>): void {
    Object.assign(this.live.ui, change);
    if (this.stateLive()) this.emit(frame(SS.ui, encodeUi(this.live.ui)));
  }

  liveHold(button: FakeButton, held: boolean): void {
    this.liveUi({ [button]: held });
  }

  livePattern(pattern: number): void {
    this.active.pattern = pattern;
    if (this.stateLive()) this.emit(frame(SS.chain, this.chainState()));
  }

  /** Another project open: its chain state, then its bank. */
  liveProject(project: number): void {
    this.active.project = project;
    if (!this.stateLive()) return;
    this.emit(frame(SS.chain, this.chainState()));
    this.startBank();
  }

  liveTempo(bpm: number): void {
    const project = this.openProject();
    new DataView(project.buffer, project.byteOffset).setUint16(4 + GLOBAL_LAYOUT.tempo, bpm, true);
    this.touched();
    if (this.stateLive()) this.emit(frame(0x0c, deflate(project.subarray(4, 4 + 568))));
  }

  liveBattery(percent: number): void {
    this.live.battery = percent;
    if (this.stateLive()) this.emit(frame(SS.synth, this.synthState()));
  }

  liveMic(change: Partial<FakeLiveState["mic"]>): void {
    Object.assign(this.live.mic, change);
    if (this.stateLive()) this.emit(frame(SS.synth, this.synthState()));
  }

  private bankCache: { data: Uint8Array; z: Uint8Array } | null = null;

  private bankStream(project: Uint8Array): Uint8Array {
    if (this.bankCache?.data !== project)
      this.bankCache = { data: project, z: deflate(project.subarray(572, 572 + 342_272), 1) };
    return this.bankCache.z;
  }

  private onTextCommand(command: string): void {
    this.log.push(`text command ${command}`);
    if (command === "restart-into-content") this.enterContentMode();
    else if (command === "restart-into-synth") this.restart();
    else if (command === "enable-verbose-log") this.verboseLog = true;
    else if (command === "disable-verbose-log") this.verboseLog = false;
    else if (command === "enable-debug") this.debugMode = true;
    else if (command === "disable-debug") this.debugMode = false;
  }

  // -- file service ----------------------------------------------------------------------------------------------

  private on51(p: Uint8Array): void {
    if (!this.hello || p.length < 2) return;
    if (this.takeFault("ignore-advert", () => true)) {
      this.log.push("advert ignored");
      return;
    }
    if (this.serverId !== null) {
      this.log.push(`advert from ${readU16le(p, 0)} ignored: bound to server ${this.serverId}`);
      return;
    }
    this.emit(frame(0x34, concat(u16le(this.clientId), u32le(this.stateCrc()))));
  }

  /** Close: a sync in progress ends (nothing written) [code `0x80127338`]; the binding stays. */
  private on55(p: Uint8Array): void {
    if (p.length < 2 || readU16le(p, 0) !== this.serverId) return;
    if (this.syncing) this.abortSync("the host closed the session");
    this.finished = false;
  }

  private abortSync(reason: string): void {
    this.log.push(`sync aborted: ${reason}`);
    this.syncing = false;
    this.waiting = null;
    this.statusAt = null;
  }

  /** Server heartbeat: binds an unbound client to the sender, refreshes the binding, starts or ends a sync. */
  private on52(p: Uint8Array): void {
    if (p.length < 3) return;
    const id = readU16le(p, 0);
    if (this.serverId !== null && this.serverId !== id) return;
    if (this.serverId === null) {
      this.serverId = id;
      this.idleAt = this.clock.now() + IDLE_REPORT;
      this.log.push(`bound to server ${id}`);
    }
    this.serverSeenAt = this.clock.now();
    if (p[2] === 0 && this.syncing) this.abortSync("the host set sync-active 0");
    if (p[2] === 0 && this.finished) {
      this.finished = false;
      this.statusAt = null;
      this.log.push("sync job completed");
    }
    if (p[2] === 1 && !this.syncing && !this.finished) {
      this.syncing = true;
      this.written = new Set();
      this.requested = new Set();
      this.staged = new Map();
      this.incoming = new Map();
      this.incomingSize = new Map();
      this.manifest = [];
      this.queue = [];
      this.jobBytes = 0;
      this.bytesReceived = 0;
      this.statusAt = this.clock.now() + SYNC_STATUS;
      this.request(2, 0);
      this.waiting = { fid: 2, since: this.clock.now(), retries: 0 };
    }
  }

  private servedPath(fid: number): string | null {
    if (fid === 0) return SLOT_CONFIGURATION;
    if (fid === 1) return PLUGS;
    if (fid >= 3 && fid < 3 + PROJECT_COUNT) return projectPath(fid - 2);
    return null;
  }

  private partFrames(path: string, fid: number, data: Uint8Array): Uint8Array[] {
    const cached = this.partCache.get(path);
    if (cached !== undefined && cached.data === data) return cached.frames;
    const key = `parts:${fid}:${this.clientId}:${data.length}:${crc32(data)}`;
    const frames = shared(key, () => this.buildFrames(fid, data));
    this.partCache.set(path, { data, frames });
    return frames;
  }

  private buildFrames(fid: number, data: Uint8Array): Uint8Array[] {
    const frames: Uint8Array[] = [];
    const last = Math.max(0, Math.ceil(data.length / PART) - 1);
    for (let i = 0; i <= last; i++) {
      const chunk = data.subarray(i * PART, (i + 1) * PART);
      const payload = concat(
        u16le(this.clientId),
        u32le(fid),
        u16le(i),
        Uint8Array.of(i === last ? 1 : 0),
        deflate(chunk),
      );
      frames.push(frame(0x53, payload));
    }
    return frames;
  }

  private on35(p: Uint8Array): void {
    if (p.length < 8 || this.serverId === null || readU16le(p, 0) !== this.serverId) return;
    const fid = readU32le(p, 2);
    const first = readU16le(p, 6);
    const path = this.servedPath(fid);
    if (path === null) return;
    let data = path.startsWith("projects/") ? this.project(projectNumber(path)!) : this.files.get(path)!;
    let corrupt: Extract<FakeFault, { kind: "corrupt-read" }> | null = null;
    if (first === 0) {
      const pending = this.faults.find(
        (f): f is Extract<FakeFault, { kind: "corrupt-read" }> => f.kind === "corrupt-read" && f.path === path,
      );
      if (pending?.skip) pending.skip -= 1;
      else corrupt = this.takeFault("corrupt-read", (f) => f.path === path);
    }
    if (corrupt) data = (corrupt.transform ?? flipMiddle)(data);
    const frames = corrupt ? this.buildFrames(fid, data) : this.partFrames(path, fid, data);
    for (let i = first; i < frames.length; i++) {
      if (this.takeFault("drop-part", (f) => f.path === path && f.part === i)) {
        this.log.push(`dropped part ${i} of ${path}`);
        continue;
      }
      this.emit(frames[i]);
    }
  }

  private request(fid: number, part: number): void {
    this.emit(frame(0x35, concat(u16le(this.clientId), u32le(fid), u16le(part))));
  }

  private receivedSize(fid: number): number {
    return this.incomingSize.get(fid) ?? 0;
  }

  private pathOf(fid: number): string {
    if (fid === 2) return "syncjob.json";
    return this.manifest.find((e) => e.fileId === fid)?.path ?? `#${fid}`;
  }

  private on53(p: Uint8Array): void {
    if (!this.syncing || p.length < 9 || readU16le(p, 0) !== this.serverId) return;
    const fid = readU32le(p, 2);
    const part = readU16le(p, 6);
    const last = p[8] === 1;
    const path = this.pathOf(fid);
    if (this.takeFault("drop-upload-part", (f) => f.path === path && f.part === part)) {
      this.log.push(`lost upload part ${part} of ${path}`);
      return;
    }
    if (part * PART !== this.receivedSize(fid)) return; // out of order: ignored until asked again
    let chunk: Uint8Array;
    try {
      chunk = inflate(p.subarray(9), PART);
    } catch {
      return;
    }
    if (!this.incoming.has(fid)) this.incoming.set(fid, []);
    this.incoming.get(fid)!.push(chunk);
    this.incomingSize.set(fid, this.receivedSize(fid) + chunk.length);
    if (fid !== 2) this.bytesReceived += chunk.length;
    this.waiting = { fid, since: this.clock.now(), retries: 0 };
    if (!last) return;
    const data = concat(...this.incoming.get(fid)!);
    this.incoming.delete(fid);
    this.incomingSize.delete(fid);
    if (fid === 2) {
      let entries: ManifestEntry[] = [];
      try {
        entries = JSON.parse(fromUtf8(data)).files ?? [];
      } catch {
        this.log.push("sync job does not parse");
      }
      this.manifest = entries;
      this.queue = entries.filter((e) => e.fileId !== undefined && this.differs(e));
      this.requested = new Set(this.queue.map((e) => e.path ?? ""));
      this.jobBytes = entries.reduce((n, e) => n + (e.fileId !== undefined ? (e.size ?? 0) : 0), 0);
      this.log.push(`sync job: ${entries.length} entries, ${this.queue.length} to fetch`);
    } else {
      const entry = this.queue.shift();
      if (entry !== undefined && entry.fileId === fid && entry.path !== undefined) this.staged.set(entry.path, data);
    }
    if (this.queue.length) {
      this.request(this.queue[0].fileId!, 0);
      this.waiting = { fid: this.queue[0].fileId!, since: this.clock.now(), retries: 0 };
    } else {
      this.waiting = null;
      this.finishSync();
    }
  }

  private differs(entry: ManifestEntry): boolean {
    const current = entry.path === undefined ? undefined : this.files.get(entry.path);
    return entry.crc === 0 || current === undefined || crc32(current) !== entry.crc;
  }

  private finishSync(): void {
    for (const e of this.manifest) {
      if (e.fileId === undefined || e.path === undefined || (e.operation ?? "write") !== "write") continue;
      const data = this.staged.get(e.path);
      if (data === undefined) continue;
      if (e.path.split("/").length > 2) {
        this.log.push(`failed to write file inbox/${e.path} (folder missing): not written`);
        continue;
      }
      if (crc32(data) !== e.crc || data.length !== e.size) {
        this.log.push(`invalid file crc, can't finalize ${e.path}: not written`);
        continue;
      }
      if (this.takeFault("refuse-write", (f) => f.path === e.path)) {
        this.log.push(`refused ${e.path}: not written`);
        continue;
      }
      this.files.set(e.path, data);
      this.written.add(e.path);
      this.log.push(`wrote ${e.path} (${data.length} bytes)`);
    }
    for (const e of this.manifest)
      if (e.operation === "remove" && Number.isInteger(e.plugId)) this.removePlug(e.plugId!);
    const patch = this.files.get("settings/patch.json");
    if (patch !== undefined && this.written.has("settings/patch.json")) {
      if (!this.keepPatch) this.files.delete("settings/patch.json");
      try {
        this.importPatch(JSON.parse(fromUtf8(patch)));
      } catch {
        this.log.push("Failed to import patch");
      }
    }
    this.syncing = false;
    this.finished = true;
    this.syncCount += 1;
    this.emit(frame(0x33, concat(u16le(this.clientId), Uint8Array.of(STATUS_DONE), u32le(0))));
  }

  // -- plug manager ----------------------------------------------------------------------------------------------

  /** Replace both settings files (sorted like the device writes them). */
  writeSettings(plugs: PlugsFile, slots: SlotMap): void {
    this.save(plugs, slots);
  }

  private save(plugs: PlugsFile, slots: SlotMap): void {
    plugs.engines.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    plugs.plugs.sort((a, b) => a.id - b.id);
    this.files.set(PLUGS, serializePlugs(plugs));
    this.files.set(SLOT_CONFIGURATION, serializeSlotMap(slots));
  }

  /** PlugManager::importPatch, as far as the initial protocol research documented it. */
  // biome-ignore lint/suspicious/noExplicitAny: a parsed patch.json
  importPatch(doc: any): void {
    const plugs = this.plugs();
    const slots = this.slotMap();
    // biome-ignore lint/suspicious/noExplicitAny: a parsed patch.json
    const engine = (e: any) => {
      if (typeof e?.path !== "string") return;
      plugs.engines = plugs.engines.filter((x) => x.path !== e.path);
      plugs.engines.push({ path: e.path, memoryslot: e.memoryslot ?? 0, version: e.version ?? 0 });
    };
    // biome-ignore lint/suspicious/noExplicitAny: a parsed patch.json
    const plug = (pl: any, checkVersion: boolean): boolean => {
      if (!Number.isInteger(pl?.id)) return false;
      const old = plugs.plugs.find((x) => x.id === pl.id);
      if (checkVersion && old !== undefined && old.version >= pl.version) {
        this.log.push(`plug ${pl.id} skipped (version ${pl.version} <= ${old.version})`);
        return false;
      }
      plugs.plugs = plugs.plugs.filter((x) => x.id !== pl.id);
      plugs.plugs.push({
        id: pl.id,
        engine: pl.engine,
        samples: pl.samples ?? "",
        flags: pl.flags ?? 0,
        version: pl.version ?? 0,
      });
      try {
        // biome-ignore lint/suspicious/noExplicitAny: device preset keys
        const presets = (Array.isArray(pl.presets) ? pl.presets : []).map((p: any) => ({
          ...p,
          default_octave: p.defaultOctave,
        }));
        this.presets.set(pl.id, devicePresets(presets));
      } catch {
        this.log.push(`plug ${pl.id}: presets not readable`);
      }
      this.log.push(`imported plug ${pl.id} v${pl.version}`);
      return true;
    };
    for (const entry of doc?.auto_import ?? []) {
      engine(entry.engine);
      plug(entry.plug, true);
      for (const t of entry.tracks ?? []) this.assignFirstFree(slots, t, entry.plug.id);
    }
    for (const e of doc?.engines ?? []) engine(e);
    for (const pl of doc?.plugs ?? []) plug(pl, false);
    this.save(plugs, slots);
  }

  private assignFirstFree(slots: SlotMap, track: number, plugId: number): void {
    let t = slots.tracks.find((x) => x.index === track);
    if (t === undefined) {
      t = { index: track, packs: [] };
      slots.tracks.push(t);
      slots.tracks.sort((a, b) => a.index - b.index);
    }
    if (t.packs.some((p) => p.id === plugId)) return;
    const used = new Set(t.packs.map((p) => p.slot));
    for (let s = 1; s <= SLOTS_PER_TRACK; s++) {
      if (!used.has(s)) {
        t.packs.push({ id: plugId, slot: s });
        t.packs.sort((a, b) => a.slot - b.slot);
        return;
      }
    }
    this.log.push("No free slots to assign plug to");
  }

  private removePlug(plugId: number): void {
    const plugs = this.plugs();
    const index = plugs.plugs.findIndex((x) => x.id === plugId);
    if (index < 0) return;
    const [pl] = plugs.plugs.splice(index, 1);
    this.presets.delete(plugId);
    if (pl.samples) this.files.delete(pl.samples);
    this.log.push(`remove user plug ${plugId}`);
    this.save(plugs, this.slotMap());
  }

  /** Put a user sample on the device as content mode does (flag 2, id = crc32 of its path). */
  addUserSample(name: string, data: Uint8Array, track: number, slot: number | null): DevicePlug {
    const path = `samplepacks/user/${name}`;
    const plugs = this.plugs();
    const slots = this.slotMap();
    const id = crc32(utf8(path));
    const plug: DevicePlug = {
      id,
      engine: track < 4 ? "engines/sampleplayergain.engine" : "engines/synthsampler.engine",
      samples: path,
      flags: 2,
      version: 1,
    };
    plugs.plugs = plugs.plugs.filter((p) => p.id !== id);
    plugs.plugs.push(plug);
    this.files.set(path, data.slice());
    if (slot !== null) {
      let t = slots.tracks.find((x) => x.index === track);
      if (t === undefined) {
        t = { index: track, packs: [] };
        slots.tracks.push(t);
        slots.tracks.sort((a, b) => a.index - b.index);
      }
      t.packs = t.packs.filter((p) => p.slot !== slot);
      t.packs.push({ id, slot });
      t.packs.sort((a, b) => a.slot - b.slot);
    }
    this.save(plugs, slots);
    return plug;
  }
}
