/**
 * The screen's one source of truth: the link (USB, Bluetooth or the scripted demo), the live StateSync session over
 * it, the OP-Z's plug list read once it is live (the file service shares the link), zoon's engines for names, and
 * what changed when (for the flashes). Views listen to "change" (once per animation frame at most).
 */

import engines from "virtual:zoon-engines";
import { openBluetooth, requestOpz } from "@zoon/app/services/bluetooth.ts";
import type { DeviceLink } from "@zoon/app/services/link.ts";
import { listPorts, openPort, requestMidi } from "@zoon/app/services/midi.ts";
import {
  type ChordFields,
  chordFields,
  DEMO_SCENES,
  type DevicePlug,
  FakeOpz,
  LightsPlayer,
  LiveDemo,
  LiveModel,
  LiveSession,
  type LiveStatus,
  liveDemoState,
  Opz,
  pickDemoEngines,
  splitStateSync,
  type Transport,
} from "@zoon/core";
import { describePlug, type NamingContext, type PlugInfo, type TrackView } from "@zoon/core/play/naming.ts";

import { PUNCH_IN_CHANNEL } from "@zoon/core/play/punchin.ts";

export type LinkKind = "usb" | "bluetooth" | "demo";
export type ScreenStatus = "idle" | "opening" | LiveStatus | "error";

export interface FrameLogEntry {
  at: number;
  dir: "in" | "out";
  id: number;
  size: number;
}

const LOG_MAX = 120;
/** TE's app counts shift as long held 0.25 s after the press (`ShiftButtonLongHeld`). */
const LONG_HOLD_MS = 250;

export class LiveStore extends EventTarget {
  status: ScreenStatus = "idle";
  error: string | null = null;
  link: { kind: LinkKind; name: string } | null = null;
  model = new LiveModel();
  plugs: DevicePlug[] | null = null;
  readonly engines = engines;
  readonly log: FrameLogEntry[] = [];
  /** When each `track:index` byte last changed (performance.now()). */
  readonly changedAt = new Map<string, number>();
  /** The perform track's keys held (MIDI notes on channel 13), in the order they were pressed. */
  readonly punchNotes: number[] = [];
  /** When shift was pressed (performance.now()), null while it is up. */
  private shiftAt: number | null = null;
  private session: LiveSession | null = null;
  private close: (() => void) | null = null;
  private frame = 0;
  /** zoon's copy of the OP-Z's lights engine, playing the synced pattern. */
  private lightsPlayer = new LightsPlayer();
  private lightsTimer: ReturnType<typeof setInterval> | null = null;

  get naming(): NamingContext {
    return { plugs: this.plugs ?? undefined, engines: this.engines.map((e) => e.manifest) };
  }

  /** Seconds, the session's clock. */
  now(): number {
    return performance.now() / 1000;
  }

  private changed(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.dispatchEvent(new Event("change"));
    });
  }

  private fail(e: unknown): void {
    this.error = e instanceof Error ? e.message : String(e);
    this.status = "error";
    this.changed();
  }

  async connectUsb(): Promise<void> {
    await this.open("usb", async () => {
      const access = await requestMidi();
      const pair = listPorts(access).find((p) => p.isOpz);
      if (!pair) throw new Error("No OP-Z on USB MIDI. Plug it in (normal mode), then try again.");
      return openPort(access, pair);
    });
  }

  async connectBluetooth(): Promise<void> {
    await this.open("bluetooth", async () => {
      const device = await requestOpz();
      if (!device) return null;
      return openBluetooth(device);
    });
  }

  /** The fake OP-Z playing its script, with zoon's released engines on some tracks. */
  async connectDemo(): Promise<void> {
    await this.open("demo", async () => {
      const fake = new FakeOpz(liveDemoState(pickDemoEngines(this.engines)), { latencyMs: 2 });
      let midi: ((m: Uint8Array) => void) | null = null;
      const demo = new LiveDemo(fake, DEMO_SCENES, (m) => midi?.(m));
      const start = performance.now();
      const timer = setInterval(() => demo.update((performance.now() - start) / 1000), 50);
      return {
        transport: fake.transport(),
        name: "demo OP-Z",
        close: () => clearInterval(timer),
        onLost: () => {},
        onMidi: (listener) => {
          midi = listener;
        },
      };
    });
  }

  disconnect(): void {
    this.session?.close();
    this.session = null;
    this.close?.();
    this.close = null;
    if (this.lightsTimer !== null) clearInterval(this.lightsTimer);
    this.lightsTimer = null;
    this.lightsPlayer = new LightsPlayer();
    this.link = null;
    this.plugs = null;
    this.punchNotes.length = 0;
    this.status = "idle";
    this.changed();
  }

  private async open(kind: LinkKind, opener: () => Promise<DeviceLink | null>): Promise<void> {
    this.disconnect();
    this.error = null;
    this.status = "opening";
    this.changed();
    let link: DeviceLink | null;
    try {
      link = await opener();
    } catch (e) {
      this.fail(e);
      return;
    }
    if (!link) {
      this.status = "idle";
      this.changed();
      return;
    }
    this.link = { kind, name: link.name };
    const current = link;
    this.close = () => current.close();
    current.onMidi?.((m) => this.onMidi(m));
    link.onLost(() => {
      if (this.link?.name !== current.name) return;
      this.disconnect();
      this.fail(new Error(`${current.name} went away.`));
    });
    this.start(link.transport);
  }

  private start(transport: Transport): void {
    const split = splitStateSync(transport);
    const session = new LiveSession(split.live, {
      onStatus: (status) => {
        this.status = status;
        if (status === "live" && this.plugs === null) void this.readPlugs(split.files);
        this.changed();
      },
      onUpdate: (u) => {
        const t = performance.now();
        for (const c of u.params) this.changedAt.set(`${c.track}:${c.index}`, t);
        if (u.topics.some((x) => x === "bank" || x === "steps" || x === "tracks" || x === "chain")) {
          this.lightsPlayer.invalidate();
        }
        if (u.topics.includes("ui")) {
          const shift = this.model.ui?.shift ?? false;
          if (!shift) this.shiftAt = null;
          else if (this.shiftAt === null) this.shiftAt = t;
        }
        this.changed();
      },
      onFrame: (dir, raw) => {
        this.log.push({ at: performance.now(), dir, id: raw[5]!, size: raw.length });
        if (this.log.length > LOG_MAX) this.log.splice(0, this.log.length - LOG_MAX);
      },
    });
    this.session = session;
    this.model = session.model;
    // the lights engine counts ticks from the play start: it runs while the lights track isn't shown too
    this.lightsTimer = setInterval(() => this.lightsPlayer.advance(session.model, this.now()), 100);
    this.status = session.status;
    session.run().catch((e) => {
      if (this.session === session) this.fail(e);
    });
  }

  /** Channel messages from the link: the perform track's notes (channel 13) for the punch-in screen. */
  onMidi(m: Uint8Array): void {
    const kind = m[0]! & 0xf0;
    if ((m[0]! & 0x0f) !== PUNCH_IN_CHANNEL || (kind !== 0x80 && kind !== 0x90)) return;
    const note = m[1] ?? 0;
    const at = this.punchNotes.indexOf(note);
    if (at >= 0) this.punchNotes.splice(at, 1);
    if (kind === 0x90 && (m[2] ?? 0) > 0) this.punchNotes.push(note);
    this.changed();
  }

  private async readPlugs(files: Transport): Promise<void> {
    const opz = new Opz(files);
    try {
      this.plugs = (await opz.readSettings()).plugsFile.plugs;
    } catch {
      this.plugs = [];
    } finally {
      await opz.close().catch(() => {});
    }
    this.changed();
  }

  plug(track: number): PlugInfo {
    return describePlug(this.model.track(track)?.plugId ?? 0, this.naming);
  }

  /** A track as the naming functions take it, null before the bank. */
  view(track: number): TrackView | null {
    const sound = this.model.sound(track);
    const record = this.model.track(track);
    if (!sound || !record) return null;
    return {
      track,
      plug: this.plug(track),
      bytes: sound.bytes,
      locked: sound.locked,
      record,
      fx: [this.plug(8).name, this.plug(9).name],
    };
  }

  /** The module fitted on the OP-Z (its ModuleInfo, `$14`), null before it says. */
  module(): { connected: boolean; name: string } | null {
    return this.model.module;
  }

  /** The master chord at the master track's step now (dev/docs/host.md § Master), null before the bank. */
  chord(): ChordFields | null {
    const m = this.model;
    const pattern = m.activePattern();
    if (pattern === null) return null;
    const playing = m.play?.playing ?? false;
    const step = playing ? (m.playhead(this.now())?.[11] ?? null) : null;
    return chordFields(pattern, {
      step,
      style: m.sound(11)?.bytes[17] ?? 0,
      muted: m.mutes()?.[11] === 2,
    });
  }

  /** The 16 light units' RGB (48 bytes), from zoon's port of the OP-Z's lights engine; null until it runs. */
  lights(): Uint8Array | null {
    return this.model.bank === null ? null : this.lightsPlayer.advance(this.model, this.now());
  }

  /** The OP-Z is in sampling mode (its sampler's UI state). */
  sampling(): boolean {
    return this.model.samplerUi?.open ?? false;
  }

  /** Shift held past TE's long-hold time. */
  shiftLong(): boolean {
    return this.shiftAt !== null && performance.now() - this.shiftAt >= LONG_HOLD_MS;
  }

  private readonly componentOrders = new Map<string, number[]>();

  /**
   * The order a step's components were set in, as TE's app keeps it: bits newly set go last, cleared ones leave. The
   * last is the one its panel names.
   */
  componentOrder(track: number, step: number, mask: number): number[] {
    const key = `${track}:${step}`;
    const order = (this.componentOrders.get(key) ?? []).filter((b) => ((mask >> b) & 1) === 1);
    for (let b = 0; b < 16; b++) if (((mask >> b) & 1) === 1 && !order.includes(b)) order.push(b);
    this.componentOrders.set(key, order);
    return order;
  }

  /** How long ago byte `index` of `track` changed, in ms (Infinity if never). */
  age(track: number, index: number): number {
    const t = this.changedAt.get(`${track}:${index}`);
    return t === undefined ? Number.POSITIVE_INFINITY : performance.now() - t;
  }
}

export const store = new LiveStore();
