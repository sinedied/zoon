import { FakeOpz, LiveSession, liveDemoState, pickDemoEngines, VirtualClock } from "@zoon/core";
import { describe, expect, it } from "vitest";
import { overviewOf, stepLengthText } from "../src/components/parts/overview.ts";
import { LiveStore } from "../src/state/live.ts";

async function setup() {
  const store = new LiveStore();
  const clock = new VirtualClock();
  const fake = new FakeOpz(liveDemoState(pickDemoEngines(store.engines)), { clock, latencyMs: 0 });
  const session = new LiveSession(fake.transport(), { clock });
  await session.run(3);
  store.model = session.model;
  store.plugs = fake.plugs().plugs;
  const show = async (track: number, ui: Parameters<FakeOpz["liveUi"]>[0] = {}) => {
    fake.liveTrack(track);
    fake.liveUi(ui);
    await session.run(0.2);
    return overviewOf(store)!;
  };
  return { store, fake, session, show };
}

const keys = (o: ReturnType<typeof overviewOf>) => Object.keys(o!.sections);

describe("the active track's overview", () => {
  it("shows every page of an instrument at once, the dials' page lit, in the engine's names", async () => {
    const { show } = await setup();
    const o = await show(5, { page: 1 });
    expect(keys(o)).toEqual(["sound", "envelope", "lfo", "mix", "track"]);
    expect(
      Object.values(o.sections)
        .filter((s) => s!.lit)
        .map((s) => s!.key),
    ).toEqual(["envelope"]);
    expect(o.sections.sound!.knobs[0]!.label).toBe("detune");
    expect(o.sends).toBeNull();
  });

  it("gives the arp track its arpeggiator and a drum its start, attack, hold, decay", async () => {
    const { show } = await setup();
    expect(keys(await show(6))).toContain("arp");
    const kick = await show(1);
    expect(kick.kind).toBe("drum");
    expect(kick.sections.envelope!.knobs.map((k) => k.label)).toEqual(["start", "attack", "hold", "decay"]);
  });

  it("shows FX1 its sound, LFO, track and the sends into it from every instrument and the tape", async () => {
    const { store, show } = await setup();
    const o = await show(8, { page: 1 });
    expect(keys(o)).toEqual(["sound", "lfo", "track"]);
    expect(o.lit).toBe("lfo");
    expect(o.sends!.map((m) => m.label)).toEqual([
      "kick",
      "snare",
      "perc",
      "sample",
      "bass",
      "lead",
      "arp",
      "chord",
      "tape",
    ]);
    expect(o.sends![5]!.value).toBe(store.model.sound(5)!.bytes[6]);
  });

  it("shows the tape's two pages, its dry level and the tracks marked into it", async () => {
    const { store, show } = await setup();
    const o = await show(10);
    expect(keys(o)).toEqual(["sound", "mix", "track"]);
    expect(o.sections.track!.knobs.map((k) => k.label)).toContain("dry level");
    const mask = store.model.sends()!.tape;
    expect(o.marked!.map((m) => m.on)).toEqual(o.marked!.map((m) => ((mask >> m.track) & 1) === 1));
  });

  it("shows master's one page and the tracks its notes transpose", async () => {
    const { show } = await setup();
    const o = await show(11, { page: 1 });
    expect(keys(o)).toEqual(["sound", "track"]);
    expect(o.lit).toBe("sound");
    expect(o.marked).toHaveLength(8);
  });

  it("lights the track page while track is held, and reads a held step's note and locks", async () => {
    const { fake, session, show } = await setup();
    fake.liveHold("track", true);
    expect((await show(5)).lit).toBe("track");
    fake.liveHold("shift", true);
    expect((await show(5)).lit).toBe("sequencer");
    fake.liveHold("shift", false);
    fake.liveHold("track", false);
    await session.run(0.2);
    const o = await show(5, { heldStep: 3 });
    expect(o.held).toEqual({ step: 3, length: "1", timing: "0", notes: [63], locks: 2 });
    expect(o.seq.held).toBe(3);
  });
});

describe("TE's step length", () => {
  it("reads 9 as 16 and 10 as a step on each trig", () => {
    expect([stepLengthText(1), stepLengthText(9), stepLengthText(10)]).toEqual(["1", "16", "1 (step on trig)"]);
  });
});
