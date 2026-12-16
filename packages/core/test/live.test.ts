import { describe, expect, it } from "vitest";
import { Opz } from "../src/device.ts";
import { demoState } from "../src/fake/demo.ts";
import { LiveDemo, liveDemoState } from "../src/fake/live-demo.ts";
import { FakeOpz, fakePicture } from "../src/fake/opz.ts";
import { PATTERN_LAYOUT, PATTERN_SIZE, patternSound } from "../src/formats/pattern.ts";
import { BANK_SIZE, projectPath } from "../src/formats/project.ts";
import {
  bankAckFrame,
  decodeChain,
  decodeDeltas,
  decodeModule,
  decodePlay,
  decodeSampler,
  decodeSamplerUi,
  decodeUi,
  encodeChain,
  encodeDelta,
  encodeModule,
  encodeSampler,
  encodeSamplerUi,
  encodeUi,
  type LiveUi,
} from "../src/live/messages.ts";
import type { LiveUpdate } from "../src/live/model.ts";
import { LiveSession } from "../src/live/session.ts";
import { splitStateSync } from "../src/live/split.ts";
import { decodeFrame } from "../src/sysex.ts";
import { VirtualClock } from "../src/transport.ts";

function live(fake: FakeOpz, clock: VirtualClock) {
  const updates: LiveUpdate[] = [];
  const sent: number[] = [];
  const session = new LiveSession(fake.transport(), {
    clock,
    onUpdate: (u) => updates.push(u),
    onFrame: (direction, raw) => {
      if (direction === "out") sent.push(raw[5]!);
    },
  });
  return { session, updates, sent };
}

function setup() {
  const clock = new VirtualClock();
  const fake = new FakeOpz(demoState(), { clock, latencyMs: 0 });
  return { clock, fake, ...live(fake, clock) };
}

function bankOf(fake: FakeOpz, project = 1): Uint8Array {
  return fake.files.get(projectPath(project))!.subarray(572, 572 + BANK_SIZE);
}

describe("live messages", () => {
  it("decodes UiState bits as TE's applyUiState reads them", () => {
    const ui: LiveUi = {
      page: 2,
      heldStep: 5,
      selectedStep: null,
      clearProgress: 0,
      shift: true,
      tempo: false,
      mixer: true,
      screen: false,
      stop: false,
      record: false,
      track: true,
      project: false,
    };
    const bytes = encodeUi(ui);
    // page bits 6–7, held step bits 8–12, shift 13, mixer 15, selected step 16–20 (31: none), track 24
    expect(Array.from(bytes)).toEqual([0x80, 0xa5, 0x1f, 0x01]);
    expect(decodeUi(bytes)).toEqual(ui);
  });

  it("decodes PlayState: the track, playing and a signed octave", () => {
    expect(decodePlay(Uint8Array.of(0xfe, 0x15))).toEqual({ track: 5, playing: true, octave: -2 });
  });

  it("decodes the module, the sampler and its UI state", () => {
    const module = { caps: 5, status: 1 << 20, name: "line", connected: true };
    expect(decodeModule(encodeModule(module))).toEqual(module);
    expect(encodeModule(module)[20]).toBe(1);
    const sampler = {
      start: 1000,
      end: 50_000,
      loopIn: 2000,
      loopOut: 40_000,
      pitch: -250,
      gain: -3,
      reverse: true,
      playMode: 2,
    };
    expect(decodeSampler(encodeSampler(sampler))).toEqual(sampler);
    const ui = { slice: null, create: 0, record: 9, page: 1, open: true, testTone: true };
    expect(decodeSamplerUi(encodeSamplerUi(ui))).toEqual(ui);
    expect(decodeSamplerUi(Uint8Array.of(7, 0, 0, 0, 1))).toMatchObject({ slice: 7, open: true, testTone: false });
  });

  it("packs a chain two patterns a byte, low nibble first", () => {
    const chain = { project: 3, pattern: 2, chain: [1, 2, 16], pending: 2 };
    const bytes = encodeChain(chain);
    expect(Array.from(bytes.subarray(0, 2))).toEqual([0x10, 0x0f]);
    expect(bytes[17]).toBe(0x21);
    expect(decodeChain(bytes)).toEqual(chain);
  });

  it("splits a $02 into its records", () => {
    const a = { timestamp: 7, address: 0x12, type: 0, offset: 21_056, data: Uint8Array.of(1, 2, 3) };
    const b = { timestamp: 8, address: 0x12, type: 5, offset: 0, data: Uint8Array.of(4, 3, 0) };
    const records = decodeDeltas(Uint8Array.from([...encodeDelta(a), ...encodeDelta(b)]));
    expect(records).toEqual([a, b]);
    expect(decodeDeltas(encodeDelta(a).subarray(0, 8))).toBeNull();
  });

  it("acks a bank part with 09 00 00 00, the transfer and the part", () => {
    const f = decodeFrame(bankAckFrame(0x1234, 3));
    expect(f.id).toBe(0x0b);
    expect(Array.from(f.payload)).toEqual([9, 0, 0, 0, 0x34, 0x12, 3, 0]);
  });
});

describe("live session", () => {
  it("gets the burst and the whole bank, acking each part", async () => {
    const { clock, fake, session, sent } = setup();
    fake.liveTrack(5);
    await session.run(3);
    const m = session.model;
    expect(session.status).toBe("live");
    expect(m.identity).toEqual({ serial: "F0000001", firmware: "1.2.45" });
    expect(m.chain).toMatchObject({ project: 1, pattern: 1 });
    expect(m.play).toEqual({ track: 5, playing: false, octave: 0 });
    expect(m.synth?.battery).toBe(87);
    expect(m.global?.block.tempo).toBeGreaterThanOrEqual(80);
    expect(m.bank).toEqual(bankOf(fake));
    expect(sent.filter((id) => id === 0x0b).length).toBeGreaterThan(1);
    expect(sent).not.toContain(0x08);
    // once the bank is in, one request for the sampler's picture, each of its parts acked
    expect(new Set(sent)).toEqual(new Set([0x00, 0x0b, 0x15, 0x17]));
    expect(sent.filter((id) => id === 0x15)).toHaveLength(1);
    expect(m.viz).toEqual(fakePicture(5));
    expect(m.module).toMatchObject({ connected: false, name: "" });
    expect(clock.now()).toBeGreaterThanOrEqual(3);
  });

  it("follows the sampler and asks for a new picture when a sampling ends", async () => {
    const { fake, session, sent } = setup();
    fake.liveTrack(1);
    await session.run(3);
    fake.liveSampler({ open: true, slice: 2, record: 5 });
    await session.run(0.2);
    const m = session.model;
    expect(m.samplerUi).toMatchObject({ open: true, slice: 2, record: 5 });
    expect(m.sampler!.end).toBeGreaterThan(m.sampler!.start);
    fake.liveSampler({ record: 0 });
    await session.run(0.5);
    // the OP-Z pushes the new picture by itself, and zoon asks once more
    expect(sent.filter((id) => id === 0x15)).toHaveLength(2);
    expect(m.viz).toEqual(fakePicture(1));
  });

  it("follows knobs ($0E), pattern edits ($02), the track, page and held step", async () => {
    const { fake, session, updates } = setup();
    await session.run(3);
    updates.length = 0;

    fake.liveParam(4, 0, 222);
    await session.run(0.2);
    expect(session.model.sound(4)!.bytes[0]).toBe(222);
    expect(updates.flatMap((u) => u.params)).toContainEqual(expect.objectContaining({ track: 4, index: 0, to: 222 }));

    // a note on bass step 3: slot 0 of track 4 in step 3
    const note = PATTERN_LAYOUT.notes + (3 * 55 + 8) * 8;
    fake.liveEdit(1, note, Uint8Array.of(0x18, 0x18, 0, 0, 40, 100, 0, 0));
    await session.run(0.2);
    expect(session.model.trigs(4)![3]).toBe(true);
    expect(session.model.notes(4, 3)).toEqual([{ note: 40, velocity: 100, duration: 0x1818, micro: 0 }]);
    expect(updates.flatMap((u) => u.topics)).toContain("steps");

    // a lock on bass step 3: P2 = 9, held
    const step = PATTERN_LAYOUT.steps + (4 * 16 + 3) * PATTERN_LAYOUT.stepRecord;
    fake.liveEdit(1, step + 18 + 1, Uint8Array.of(9));
    fake.liveEdit(1, step + 36 + 1, Uint8Array.of(0xff));
    fake.liveTrack(4);
    fake.liveUi({ page: 1, heldStep: 3 });
    fake.liveHold("shift", true);
    await session.run(0.2);
    const m = session.model;
    expect(m.activeTrack).toBe(4);
    expect(m.ui).toMatchObject({ page: 1, heldStep: 3, shift: true });
    expect(m.sound(4)).toMatchObject({ bytes: expect.arrayContaining([9]), locked: expect.arrayContaining([true]) });
    expect(m.sound(4)!.bytes[1]).toBe(9);
    expect(m.sound(4)!.locked[1]).toBe(true);
    expect(m.bank).toEqual(bankOf(fake));
    expect(session.status).toBe("live");
  });

  it("asks for the bank again after a lost delta, then catches up", async () => {
    const { fake, session, sent } = setup();
    await session.run(3);
    // a delta the client never sees: the next one is out of order
    const t = fake.transport();
    fake.liveEdit(1, 21_056, Uint8Array.of(77));
    expect(decodeFrame((await t.receive(10))!).id).toBe(0x02);
    fake.liveEdit(1, 21_057, Uint8Array.of(88));
    await session.run(3);
    expect(sent).toContain(0x08);
    expect(session.model.resyncs).toBe(1);
    expect(session.status).toBe("live");
    expect(patternSound(session.model.activePattern()!, 0).slice(0, 2)).toEqual([77, 88]);
  });

  it("applies deltas that come while the bank is on its way", async () => {
    const clock = new VirtualClock();
    const fake = new FakeOpz(demoState(), { clock, latencyMs: 2 });
    const { session } = live(fake, clock);
    await session.run(0.01);
    expect(session.model.transferParts).toBeGreaterThan(0);
    fake.liveEdit(1, 21_056 + 18 * 5, Uint8Array.of(123));
    await session.run(5);
    expect(session.model.resyncs).toBe(0);
    expect(session.status).toBe("live");
    expect(session.model.sound(5)!.bytes[0]).toBe(123);
  });

  it("loads the new bank when another project opens", async () => {
    const { fake, session } = setup();
    await session.run(3);
    fake.liveProject(2);
    await session.run(3);
    expect(session.model.bankProject).toBe(2);
    expect(session.model.bank).toEqual(bankOf(fake, 2));
    expect(session.status).toBe("live");
  });

  it("waits for an earlier session to end before saying hello again", async () => {
    const { clock, fake, session } = setup();
    await session.run(2);
    session.close();
    const again = live(fake, clock);
    await again.session.run(1.8);
    expect(again.session.status).toBe("waiting");
    await again.session.run(12);
    expect(again.session.status).toBe("live");
    expect(again.session.model.bank).toEqual(bankOf(fake));
  });

  it("shares the link with file reads", async () => {
    const clock = new VirtualClock();
    const fake = new FakeOpz(demoState(), { clock, latencyMs: 0 });
    const split = splitStateSync(fake.transport());
    const session = new LiveSession(split.live, { clock });
    const opz = new Opz(split.files, { clock });
    const [, settings] = await Promise.all([session.run(15), opz.readSettings()]);
    expect(settings.plugsFile.plugs.length).toBeGreaterThan(10);
    expect(session.status).toBe("live");
    expect(session.model.bank?.length).toBe(16 * PATTERN_SIZE);
  });
});

describe("live demo", () => {
  it("plays its script on the fake: tracks, pages, holds, a locked step, a knob", async () => {
    const clock = new VirtualClock();
    const manifest = {
      name: "demo_synth",
      kind: "synth" as const,
      summary: "",
      memoryslot: 50,
      engine_version: 1,
      presets: "presets.json",
      plug: {
        id: 62998,
        version: 1,
        name: "demo_synth",
        trackmask: 0xf0,
        flags: 0,
        parameter_names: ["a", "b"] as [string, string],
      },
    };
    const sound = Array.from({ length: 18 }, (_, i) => i);
    const fake = new FakeOpz(liveDemoState([{ track: 5, manifest, sound }]), { clock, latencyMs: 0 });
    expect(fake.plugs().plugs.find((p) => p.id === 62998)?.engine).toBe("engines/demo_synth.engine");
    const demo = new LiveDemo(fake);
    const session = new LiveSession(fake.transport(), { clock });
    const seen = new Set<string>();
    for (let t = 0; t < demo.length; t += 0.1) {
      demo.update(t);
      await session.run(0.1);
      const m = session.model;
      if (m.ui?.tempo) seen.add("tempo");
      if (m.ui?.mixer) seen.add("mixer");
      if (m.ui?.heldStep === 3 && m.sound(5)?.locked[0]) seen.add(`locked ${m.sound(5)!.bytes[0]}`);
      if (m.activeTrack !== null) seen.add(`track ${m.activeTrack}`);
      if (m.ui) seen.add(`page ${m.ui.page}`);
    }
    expect(session.model.track(5)?.plugId).toBe(62998);
    expect([...seen]).toEqual(
      expect.arrayContaining(["tempo", "mixer", "locked 40", "track 5", "track 10", "track 11", "page 3"]),
    );
    expect(session.model.play?.playing).toBe(true);
    expect(session.status).toBe("live");
  });
});
