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
  DEMO_SCENES,
  type DevicePlug,
  FakeOpz,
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

export type LinkKind = "usb" | "bluetooth" | "demo";
export type ScreenStatus = "idle" | "opening" | LiveStatus | "error";

export interface FrameLogEntry {
  at: number;
  dir: "in" | "out";
  id: number;
  size: number;
}

const LOG_MAX = 120;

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
  private session: LiveSession | null = null;
  private close: (() => void) | null = null;
  private frame = 0;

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
      const demo = new LiveDemo(fake, DEMO_SCENES);
      const start = performance.now();
      const timer = setInterval(() => demo.update((performance.now() - start) / 1000), 50);
      return {
        transport: fake.transport(),
        name: "demo OP-Z",
        close: () => clearInterval(timer),
        onLost: () => {},
      };
    });
  }

  disconnect(): void {
    this.session?.close();
    this.session = null;
    this.close?.();
    this.close = null;
    this.link = null;
    this.plugs = null;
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
        this.changed();
      },
      onFrame: (dir, raw) => {
        this.log.push({ at: performance.now(), dir, id: raw[5]!, size: raw.length });
        if (this.log.length > LOG_MAX) this.log.splice(0, this.log.length - LOG_MAX);
      },
    });
    this.session = session;
    this.model = session.model;
    this.status = session.status;
    session.run().catch((e) => {
      if (this.session === session) this.fail(e);
    });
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

  /** How long ago byte `index` of `track` changed, in ms (Infinity if never). */
  age(track: number, index: number): number {
    const t = this.changedAt.get(`${track}:${index}`);
    return t === undefined ? Number.POSITIVE_INFINITY : performance.now() - t;
  }
}

export const store = new LiveStore();
