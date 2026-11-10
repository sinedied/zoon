import { describe, expect, it } from "vitest";
import { CC_PARAM, ccByte, checkBytes, encode } from "../../src/ab/midi.ts";
import { segmentLevels } from "../../src/ab/report.ts";
import {
  type AbSequence,
  cues,
  SEQUENCES,
  STRESS_REST,
  segmentLine,
  sequence,
  TRACK,
  toScenario,
} from "../../src/ab/sequences.ts";

describe("opz ab sequences", () => {
  it.each(SEQUENCES.map((make) => [make().id, make] as const))(
    "%s builds, in order and within the allowlist",
    (_, make) => {
      const seq = make();
      for (const [i, e] of seq.events.entries()) {
        expect(checkBytes(encode(e.msg)), JSON.stringify(e)).toBeNull();
        if (i > 0) expect(e.t).toBeGreaterThanOrEqual(seq.events[i - 1]!.t);
      }
      expect(seq.events.at(-1)!.t).toBeLessThanOrEqual(seq.seconds);
      for (const [i, s] of seq.segments.entries()) {
        expect(s.to, s.name).toBeGreaterThan(s.from);
        if (i > 0) expect(s.from, s.name).toBeGreaterThanOrEqual(seq.segments[i - 1]!.to);
      }
      expect(toScenario(seq)).toMatch(/^# opz ab /);
    },
  );

  it("cues put each segment's start before the messages at its time", () => {
    const seq = sequence("stress");
    const c = cues(seq);
    expect(c).toHaveLength(seq.events.length + seq.segments.length);
    for (const [i, s] of seq.segments.entries()) {
      const at = c.findIndex((x) => "segment" in x && x.segment === i);
      expect(c.slice(0, at).every((x) => x.t <= s.from)).toBe(true);
      expect(c.slice(at + 1).every((x) => x.t >= s.from)).toBe(true);
    }
    expect(segmentLine(seq, 0)).toBe("── segment 1/47 (1.50–2.10 s): range: note 24 · note 24");
  });
});

describe("opz ab stress", () => {
  const seq: AbSequence = sequence("stress");
  const lead = TRACK.lead + 1;

  it("plays the lead track only and asks for no comparison", () => {
    expect(seq.tracks).toEqual([TRACK.lead]);
    expect(seq.analysis).toBe("timeline");
    expect(new Set(seq.events.map((e) => e.msg.channel))).toEqual(new Set([lead]));
    expect(seq.seconds).toBeLessThan(150);
  });

  it("walks every risky dimension in uniquely named segments", () => {
    const names = seq.segments.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
    const groups = new Set(seq.segments.map((s) => s.meta.group));
    for (const g of ["range", "poly", "retrigger", "p1/p2", "adsr", "lfo", "bend", "mix", "end"])
      expect(groups, g).toContain(g);
    const range = seq.segments.filter((s) => s.meta.group === "range").map((s) => s.meta.note);
    expect(range[0]).toBe(24);
    expect(range.at(-1)).toBe(127);
    const bends = seq.events.flatMap((e) => (e.msg.type === "bend" ? [e.msg.value] : []));
    expect(bends).toContain(-8192);
    expect(bends).toContain(8191);
  });

  it("aims the LFO at pitch, then P1, then P2", () => {
    const targets = seq.segments.filter((s) => s.meta.group === "lfo").map((s) => Number(s.meta.target));
    const where = (b: number) => (b >= 160 && b <= 191 ? "pitch" : b <= 31 ? "p1" : b >= 32 && b <= 63 ? "p2" : "?");
    expect([...new Set(targets.map(where))]).toEqual(["pitch", "p1", "p2"]);
  });

  it("never strikes a note that is still held (the simulator pairs notes by number)", () => {
    const held = new Set<number>();
    for (const { msg } of seq.events) {
      if (msg.type === "noteOn") {
        expect(held.has(msg.note), `note ${msg.note}`).toBe(false);
        held.add(msg.note);
      } else if (msg.type === "noteOff") held.delete(msg.note);
    }
    expect(held.size).toBe(0);
  });

  it("ends with all notes off, bend 0 and every CC it touched back to a playable value", () => {
    const end = seq.segments.at(-1)!;
    const tail = seq.events.filter((e) => e.t >= end.from);
    expect(tail.some((e) => e.msg.type === "allNotesOff")).toBe(true);
    expect(seq.events.at(-1)!.msg.type).toBe("allNotesOff");
    const last = new Map<number, number>();
    let bend = 0;
    for (const { msg } of seq.events) {
      if (msg.type === "cc") last.set(CC_PARAM[msg.cc]!, ccByte(msg.value));
      if (msg.type === "bend") bend = msg.value;
    }
    expect(bend).toBe(0);
    expect(last.size).toBe(16);
    for (const [param, byte] of last) expect(byte, `parameter ${param}`).toBe(STRESS_REST[param]);
    expect([STRESS_REST[0], STRESS_REST[1], STRESS_REST[13]]).toEqual([128, 128, 128]);
  });
});

describe("opz ab timeline report", () => {
  const RATE = 44100;
  const seq: AbSequence = {
    id: "t",
    title: "t",
    settles: "",
    analysis: "timeline",
    seconds: 4,
    tracks: [TRACK.lead],
    events: [],
    segments: [
      { name: "a", from: 0.5, to: 1, meta: {} },
      { name: "b", from: 1.5, to: 2, meta: {} },
      { name: "c", from: 3, to: 3.5, meta: {} },
    ],
  };
  const tone = (x: Float64Array, from: number, to: number) => {
    for (let i = Math.round(from * RATE); i < Math.round(to * RATE); i++) x[i] = 0.5 * Math.sin(i / 10);
  };

  it("measures each segment and flags a silent OP-Z, a stuck note and what was not recorded", () => {
    const sim = new Float64Array(4 * RATE);
    tone(sim, 0.5, 1);
    tone(sim, 1.5, 2);
    tone(sim, 3, 3.5);
    const dev = new Float64Array(4 * RATE);
    tone(dev, 1.5, 2.8); /* nothing in a, b sounds on through the silence after it */
    const [a, b, c] = segmentLevels(seq, dev, sim, 2.8);
    expect(a!.flag).toBe("silent on the OP-Z");
    expect(b!.flag).toBe("sounds after its end");
    expect(b!.device.rms).toBeCloseTo(b!.sim.rms, 1);
    expect(b!.after!.device).toBeGreaterThan(-20);
    expect(c!.recorded).toBe(false);
    expect(c!.flag).toBe("not recorded");
    const alone = segmentLevels(seq, dev, null, 2.8);
    expect(alone.map((l) => l.flag)).toEqual(["", "", "not recorded"]);
    expect(alone[1]!.sim.rms).toBeNaN();
  });
});
