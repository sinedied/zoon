import { describe, expect, it } from "vitest";
import { bytesEqual, concat, fromUtf8, readU16le, readU32le, u16le, u32le, utf8 } from "../src/bytes.ts";
import { crc32 } from "../src/crc32.ts";
import { OpzProtocolError, OpzRefusedError, OpzTimeoutError } from "../src/errors.ts";
import { demoState } from "../src/fake/demo.ts";
import { FakeOpz } from "../src/fake/opz.ts";
import { PROJECT_SIZE } from "../src/formats/project.ts";
import {
  checkUploadPath,
  downloadFileId,
  FileSession,
  fileId,
  PLUGS_PATH,
  SLOT_CONFIGURATION_PATH,
  UploadState,
} from "../src/session.ts";
import { decodeFrame, frame } from "../src/sysex.ts";
import { type Transport, VirtualClock } from "../src/transport.ts";
import { rejection } from "./helpers.ts";

function setup(options: { keepPatch?: boolean } = {}) {
  const clock = new VirtualClock();
  const fake = new FakeOpz(demoState(), { clock, ...options });
  const session = new FileSession(fake.transport(), { clock });
  return { clock, fake, session };
}

describe("file ids and paths", () => {
  it("maps the served ids", () => {
    expect(downloadFileId("settings/slotConfiguration.json")).toBe(0);
    expect(downloadFileId("settings/plugs.json")).toBe(1);
    expect(downloadFileId("syncjob.json")).toBe(2);
    expect(downloadFileId("projects/project01.opz")).toBe(3);
    expect(downloadFileId("projects/project10.opz")).toBe(12);
    expect(downloadFileId("Engines/X.engine")).toBe(crc32(utf8("engines/x.engine")));
    expect(fileId("settings/slotConfiguration.json")).toBe(crc32(utf8("settings/slotconfiguration.json")));
  });

  it("refuses paths the file service would drop or misplace", () => {
    for (const p of ["a/b/c.aif", "samplepacks/user/x.aif", "/x", "a//b", "../x", "a\\b", "projects/project11.opz"]) {
      expect(() => checkUploadPath(p)).toThrow(OpzRefusedError);
    }
    for (const p of ["settings/patch.json", "engines/x.engine", "projects/project07.opz", "top.json"]) {
      expect(() => checkUploadPath(p)).not.toThrow();
    }
  });

  it("builds the sync job with sorted keys, compact and ASCII", () => {
    const s = new UploadState([{ path: "engines/é.engine", data: Uint8Array.of(1) }], [62001]);
    const text = fromUtf8(s.syncJob);
    expect(text).toMatch(/^\{"files":\[\{"crc":\d+,"fileId":\d+,"path":"engines\/\\u00e9.engine","size":1\},/);
    expect(text.endsWith('{"operation":"remove","plugId":62001}]}')).toBe(true);
    expect(() => new UploadState([{ path: "a.json", data: new Uint8Array() }])).toThrow(OpzRefusedError);
    expect(
      () =>
        new UploadState([
          { path: "a.json", data: Uint8Array.of(1) },
          { path: "A.json", data: Uint8Array.of(2) },
        ]),
    ).toThrow(OpzRefusedError);
  });

  it("counts parts in flight per file, as the OP-Z reports them", () => {
    const engine = { path: "engines/a.engine", data: new Uint8Array(200 * 70).fill(1) };
    const patch = { path: "settings/patch.json", data: new Uint8Array(200 * 20).fill(2) };
    const u = new UploadState([engine, patch]);
    const ask = (path: string, part: number) => concat(u16le(1), u32le(fileId(path)), u16le(part));
    let t = 0;
    const drain = () => {
      let n = 0;
      while (u.nextFrame(1, (t += 0.02)) !== null) n++;
      return n;
    };
    expect(u.acceptRequest(ask(engine.path, 0))).toBe(true);
    expect(drain()).toBe(64);
    expect(u.observeExpectedPart(64, t)).toBe(true);
    expect(drain()).toBe(6);
    // the next file starts with nothing in flight: the OP-Z counts its parts from 0 again
    expect(u.acceptRequest(ask(patch.path, 0))).toBe(true);
    expect(u.inFlightParts).toBe(0);
    expect(u.observeExpectedPart(0, t)).toBe(false);
    expect(drain()).toBe(20);
    expect(u.sentAllFiles).toBe(true);
    // a lost part: asked for again (it got the ones before), then again without progress
    expect(u.acceptRequest(ask(patch.path, 12))).toBe(true);
    expect(u.acceptRequest(ask(patch.path, 12))).toBe(false);
    expect(drain()).toBe(8);
  });

  it("paces the parts by how far behind the OP-Z reports it is, as TE's app does", () => {
    const engine = { path: "engines/a.engine", data: new Uint8Array(200 * 200).fill(1) };
    const u = new UploadState([engine]);
    const lines: string[] = [];
    u.onPacing = (l) => lines.push(l);
    u.acceptRequest(concat(u16le(1), u32le(fileId(engine.path)), u16le(0)));
    let t = 0;
    // keeping up: 1 ms less per report, down to 5 ms
    for (let i = 0; i < 8; i++) {
      expect(u.nextFrame(1, (t += 0.05))).not.toBeNull();
      u.observeExpectedPart(u.nextPart, t);
    }
    expect(u.delayMs).toBe(UploadState.minimumDelayMs);
    // 30 parts behind: 10 ms more
    u.nextPart = 60;
    u.observeExpectedPart(30, t);
    expect(u.delayMs).toBe(15);
    // over 50 behind: back to the part it expects, after a 1 s pause
    u.nextPart = 100;
    u.observeExpectedPart(40, t);
    expect(u.delayMs).toBe(25);
    expect(u.nextPart).toBe(40);
    expect(u.nextFrame(1, t + 0.5)).toBeNull();
    expect(u.nextFrame(1, t + 1.01)).not.toBeNull();
    expect(lines.at(-1)).toMatch(/60 parts behind, back to part 40/);
    // no report for 2 s: nothing more until one comes
    expect(u.nextFrame(1, t + 2.5)).toBeNull();
    expect(lines.at(-1)).toMatch(/nothing from the OP-Z for 2 s/);
    u.observeExpectedPart(41, t + 2.6);
    expect(u.nextFrame(1, t + 2.6)).not.toBeNull();
  });
});

describe("FileSession against the fake OP-Z", () => {
  it("opens, pulls both settings files and closes", async () => {
    const { fake, session } = setup();
    await session.open();
    expect(session.clientId).toBe(21899);
    expect(session.stateCrc).toBe(fake.stateCrc());
    const plugs = await session.pull(PLUGS_PATH);
    const slots = await session.pull(SLOT_CONFIGURATION_PATH);
    expect(bytesEqual(plugs, fake.files.get(PLUGS_PATH)!)).toBe(true);
    expect(bytesEqual(slots, fake.files.get(SLOT_CONFIGURATION_PATH)!)).toBe(true);
    expect(session.chainState).not.toBeNull();
    await session.close();
  });

  it("asks again when a part is lost, and when the first advert goes unanswered", async () => {
    const { fake, session } = setup();
    fake.inject({ kind: "ignore-advert" });
    fake.inject({ kind: "drop-part", path: PLUGS_PATH, part: 1 });
    await session.open();
    const plugs = await session.pull(PLUGS_PATH);
    expect(bytesEqual(plugs, fake.files.get(PLUGS_PATH)!)).toBe(true);
    expect(fake.log).toContain("advert ignored");
    expect(fake.log).toContain(`dropped part 1 of ${PLUGS_PATH}`);
  });

  it("pulls a 343 KB project with progress", async () => {
    const { fake, session } = setup();
    await session.open();
    const seen: number[] = [];
    const data = await session.pull("projects/project02.opz", {
      expectedSize: PROJECT_SIZE,
      onProgress: (p) => seen.push(p.done),
    });
    expect(bytesEqual(data, fake.project(2))).toBe(true);
    expect(seen.at(-1)).toBe(PROJECT_SIZE);
    expect(seen.length).toBeGreaterThan(100);
  });

  it("says when a file is not served", async () => {
    const { session } = setup();
    await session.open();
    const e = await rejection(session.pull("engines/crush.engine"));
    expect(e).toBeInstanceOf(OpzProtocolError);
    expect(e.message).toMatch(/does not share/);
  });

  it("times out on a silent OP-Z with a plain message", async () => {
    const { fake, session } = setup();
    fake.inject({ kind: "silent" });
    const e = await rejection(session.open(3));
    expect(e).toBeInstanceOf(OpzTimeoutError);
    expect(e.message).toMatch(/did not answer.*Nothing was changed/s);
  });

  it("reopens at once while the OP-Z is still bound to this host, and waits out a binding it does not know", async () => {
    const { clock, fake, session } = setup();
    await session.open();
    await session.pull(PLUGS_PATH);
    await session.close();
    const lines: string[] = [];
    const again = new FileSession(fake.transport(), { clock, log: (l) => lines.push(l) });
    let start = clock.now();
    await again.open(10, { clientId: 21899 });
    expect(clock.now() - start).toBeLessThanOrEqual(1.1);
    expect(again.stateCrc).toBe(fake.stateCrc());
    expect(lines.at(-1)).toMatch(/still bound/);
    expect(bytesEqual(await again.pull(PLUGS_PATH), fake.files.get(PLUGS_PATH)!)).toBe(true);
    await again.close();
    // a host that does not know the binding (a page reloaded) waits for it to time out, 6 s after the last $52
    const reloaded = new FileSession(fake.transport(), { clock });
    start = clock.now();
    await reloaded.open();
    expect(clock.now() - start).toBeGreaterThan(5);
    expect(fake.log.some((l) => /advert from \d+ ignored: bound/.test(l))).toBe(true);
    await reloaded.close();
    // a stale client id (the OP-Z restarted meanwhile): the advert is answered, the one $52 is harmless
    fake.restart();
    const restarted = new FileSession(fake.transport(), { clock });
    start = clock.now();
    await restarted.open(10, { clientId: 1 });
    expect(clock.now() - start).toBeLessThan(0.1);
  });

  it("pushes a sync job, skips unchanged files by CRC, and re-sends a lost part", async () => {
    const { fake, session } = setup();
    const big = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7) & 0xff);
    fake.inject({ kind: "drop-upload-part", path: "engines/test.engine", part: 10 });
    await session.open();
    const progress: number[] = [];
    const slots = fake.files.get(SLOT_CONFIGURATION_PATH)!;
    const result = await session.push(
      [
        { path: "engines/test.engine", data: big },
        { path: SLOT_CONFIGURATION_PATH, data: slots },
      ],
      { onProgress: (p) => progress.push(p.done) },
    );
    expect(result).toEqual({ requested: ["engines/test.engine"], skipped: [SLOT_CONFIGURATION_PATH] });
    expect(bytesEqual(fake.files.get("engines/test.engine")!, big)).toBe(true);
    expect(fake.log.some((l) => l.startsWith("lost upload part 10"))).toBe(true);
    expect(fake.log.some((l) => l.startsWith("asking again"))).toBe(true);
    expect(progress.at(-1)).toBe(5000 + slots.length);
    expect(fake.syncCount).toBe(1);
  });

  it("refuses a deep path before sending anything", async () => {
    const { fake, session } = setup();
    await session.open();
    await expect(session.push([{ path: "samplepacks/user/x.aif", data: Uint8Array.of(1) }])).rejects.toThrow(
      OpzRefusedError,
    );
    expect(fake.syncCount).toBe(0);
  });

  it("removes plugs in the same sync job", async () => {
    const { fake, session } = setup();
    const before = fake.plugs().plugs.length;
    await session.open();
    await session.push([], { remove: [31] });
    expect(fake.plugs().plugs.length).toBe(before - 1);
    expect(fake.plugs().plugs.some((p) => p.id === 31)).toBe(false);
  });

  it("gives up on an OP-Z that keeps asking for the same part without taking it, after three tries", async () => {
    const clock = new VirtualClock();
    const lines: string[] = [];
    const session = new FileSession(stalledOpz(clock), { clock, log: (l) => lines.push(l) });
    await session.open();
    const start = clock.now();
    const e = await rejection(session.push([{ path: "engines/x.engine", data: Uint8Array.of(1, 2, 3) }]));
    expect(e).toBeInstanceOf(OpzTimeoutError);
    expect(e.message).toMatch(/stopped taking files for 15 seconds \(3 tries\).*restart it/s);
    expect(lines.filter((l) => l.startsWith("push stalled"))).toHaveLength(2);
    expect(clock.now() - start).toBeLessThan(52);
  });

  it("finishes a push whose link loses parts just before the end (the OP-Z reports 127 by then)", async () => {
    const { fake, clock } = setup();
    const lines: string[] = [];
    const link = lossyFrom(fake.transport(), clock, 995, 3);
    const session = new FileSession(link, { clock, log: (l) => lines.push(l) });
    const big = Uint8Array.from({ length: 200 * 1000 }, (_, i) => (i * 7 + (i >> 9)) & 0xff);
    await session.open();
    const start = clock.now();
    const result = await session.push([{ path: "engines/big.engine", data: big }]);
    expect(result.requested).toEqual(["engines/big.engine"]);
    expect(bytesEqual(fake.files.get("engines/big.engine")!, big)).toBe(true);
    expect(clock.now() - start).toBeLessThan(25);
    expect(lines.filter((l) => l === "OP-Z reports sync complete")).toHaveLength(1);
  });

  it("starts a stalled push again", async () => {
    const { fake, clock } = setup();
    const lines: string[] = [];
    const session = new FileSession(fake.transport(), { clock, log: (l) => lines.push(l) });
    const engine = Uint8Array.from({ length: 5000 }, (_, i) => (i * 11) & 0xff);
    // lost every time the first sync asks for it again (once a second, for good), and once more in the second
    fake.inject({ kind: "drop-upload-part", path: "engines/test.engine", part: 10, times: 17 });
    await session.open();
    const result = await session.push([{ path: "engines/test.engine", data: engine }]);
    expect(result.requested).toEqual(["engines/test.engine"]);
    expect(bytesEqual(fake.files.get("engines/test.engine")!, engine)).toBe(true);
    expect(fake.log).toContain("sync aborted: the host set sync-active 0");
    expect(lines.some((l) => l.includes("starting it again (try 2 of 3)"))).toBe(true);
    expect(fake.syncCount).toBe(1);
  });

  it("keeps the keep-alives flowing over a slow link (Bluetooth)", async () => {
    const clock = new VirtualClock();
    const fake = new FakeOpz(demoState(), { clock });
    const link = slowLink(fake.transport(), clock, 2000);
    const session = new FileSession(link.transport, { clock });
    await session.open();
    const engine = Uint8Array.from({ length: 20_000 }, (_, i) => (i * 7 + (i >> 8)) & 0xff);
    const start = link.hellos.length;
    await session.push([{ path: "engines/test.engine", data: engine }]);
    expect(bytesEqual(fake.files.get("engines/test.engine")!, engine)).toBe(true);
    const hellos = link.hellos.slice(start);
    const gaps = hellos.slice(1).map((t, i) => t - hellos[i]);
    expect(Math.max(...gaps)).toBeLessThan(1.5);
    expect(fake.log.some((l) => l.startsWith("asking again"))).toBe(false);
  });
});

/**
 * A link that carries `rate` bytes per second, on the virtual clock, and says how much it holds (`pendingBytes`).
 * `hellos`: when each `$00` reached the OP-Z.
 */
function slowLink(device: Transport, clock: VirtualClock, rate: number) {
  const queue: Uint8Array[] = [];
  const hellos: number[] = [];
  let queued = 0;
  let budget = 0;
  let last = clock.now();
  const flush = () => {
    const now = clock.now();
    budget += (now - last) * rate;
    last = now;
    while (queue.length > 0 && budget >= queue[0].length) {
      const m = queue.shift()!;
      budget -= m.length;
      queued -= m.length;
      if (m[5] === 0x00) hellos.push(now);
      device.send(m);
    }
    if (queue.length === 0) budget = 0;
  };
  const transport: Transport = {
    clock,
    get pendingBytes() {
      return queued;
    },
    send(m) {
      flush();
      queue.push(m);
      queued += m.length;
    },
    async receive(timeoutMs) {
      const end = clock.now() + timeoutMs / 1000;
      for (;;) {
        flush();
        const m = await device.receive(Math.max(0, Math.min(end - clock.now(), 0.005) * 1000));
        if (m !== null) return m;
        if (clock.now() >= end - 1e-9) return null;
      }
    },
  };
  return { transport, hellos };
}

/**
 * An OP-Z stuck in a sync: it takes no part, asks for part 0 of syncjob.json again every second and reports the same
 * progress every 200 ms, as the firmware does while a part is missing.
 */
function stalledOpz(clock: VirtualClock): Transport {
  const client = 7;
  const out: Uint8Array[] = [];
  let syncAt: number | null = null;
  let asks = 0;
  let reports = 0;
  return {
    clock,
    send(message) {
      const f = decodeFrame(message);
      if (f.id === 0x51) out.push(frame(0x34, concat(u16le(client), u32le(0))));
      if (f.id === 0x52 && f.payload[2] === 1) syncAt ??= clock.now();
    },
    async receive(timeoutMs) {
      const until = clock.now() + timeoutMs / 1000;
      for (;;) {
        if (clock.now() > 120) throw new Error("still waiting after 120 s");
        if (syncAt !== null) {
          const t = clock.now() - syncAt + 1e-9;
          for (; asks <= t; asks++) out.push(frame(0x35, concat(u16le(client), u32le(2), u16le(0))));
          for (; reports * 0.2 <= t; reports++)
            out.push(frame(0x33, concat(u16le(client), Uint8Array.of(1), u32le(0))));
        }
        const next = out.shift();
        if (next !== undefined) return next;
        if (clock.now() >= until) return null;
        await clock.sleep(Math.min(until - clock.now(), 0.05) * 1000);
      }
    },
  };
}

/** A link that loses every `$53` part from `fromPart` on (not syncjob.json's) for `seconds` after the first one. */
function lossyFrom(device: Transport, clock: VirtualClock, fromPart: number, seconds: number): Transport {
  let until: number | null = null;
  return {
    clock,
    send(m) {
      if (m[5] === 0x53) {
        const p = decodeFrame(m).payload;
        if (readU32le(p, 2) !== 2 && readU16le(p, 6) >= fromPart) {
          until ??= clock.now() + seconds;
          if (clock.now() < until) return;
        }
      }
      device.send(m);
    },
    receive: (ms) => device.receive(ms),
  };
}
