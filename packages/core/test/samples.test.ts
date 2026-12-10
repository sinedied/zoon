import { describe, expect, it } from "vitest";
import { demoState, userSamplePlugId } from "../src/fake/demo.ts";
import { FakeDisk } from "../src/fake/disk.ts";
import { FakeOpz } from "../src/fake/opz.ts";
import { decodeAiff, encodeOpzAiff, isAiff, toInt16 } from "../src/samples/aiff.ts";
import {
  diskSampleName,
  planDiskSample,
  planDiskSamples,
  readDiskSlots,
  writeDiskSample,
  writeDiskSamples,
} from "../src/samples/disk.ts";
import {
  assignKey,
  clearKey,
  copyKey,
  KitError,
  keyName,
  kitFrames,
  layoutKit,
  moveKey,
  newKit,
  newSource,
  packKit,
  splitAcrossKeys,
  swapKeys,
  unpackKit,
  updateKey,
} from "../src/samples/kit.ts";
import {
  DRUM_KEY_COUNT,
  DRUM_MAX_FRAMES,
  DRUM_META_MAX,
  drumRegion,
  drumRegionFrames,
  isReversed,
  Op1MetaError,
  parseOp1Meta,
  playModeOf,
  SYNTH_MAX_FRAMES,
  synthCoarseFrame,
  synthCoarseKnob,
  synthLoopFrame,
  synthLoopKnobs,
  volumeDb,
  volumeFromDb,
} from "../src/samples/op1.ts";
import {
  moveItem,
  newSynthSample,
  packSynth,
  setSynthLoop,
  synthLoops,
  unpackSynth,
  updateSynth,
} from "../src/samples/synth.ts";

/** A 16-bit (or AIFC sowt) stereo AIFF of `frames` frames at `rate`. */
function aiff(rate: number, samples: number[][], opts: { sowt?: boolean; bits?: number } = {}): Uint8Array {
  const bits = opts.bits ?? 16;
  const width = bits / 8;
  const ch = samples.length;
  const n = samples[0]!.length;
  const comm = opts.sowt ? 18 + 4 + 2 : 18;
  const data = n * ch * width;
  const size = 4 + 8 + comm + 8 + 8 + data;
  const b = new Uint8Array(8 + size);
  const v = new DataView(b.buffer);
  const tag = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) b[at + i] = s.charCodeAt(i);
  };
  tag(0, "FORM");
  v.setUint32(4, size);
  tag(8, opts.sowt ? "AIFC" : "AIFF");
  tag(12, "COMM");
  v.setUint32(16, comm);
  v.setUint16(20, ch);
  v.setUint32(22, n);
  v.setUint16(26, bits);
  // 80-bit extended sample rate
  const e = Math.floor(Math.log2(rate));
  v.setUint16(28, 16383 + e);
  v.setUint32(30, Math.round(rate * 2 ** (31 - e)));
  v.setUint32(34, 0);
  if (opts.sowt) tag(38, "sowt");
  let at = 20 + comm;
  tag(at, "SSND");
  v.setUint32(at + 4, data + 8);
  at += 16;
  for (let f = 0; f < n; f++) {
    for (let c = 0; c < ch; c++) {
      const x = samples[c]![f]!;
      if (width === 2) v.setInt16(at, Math.round(x * 32767), !!opts.sowt);
      else {
        const s = Math.round(x * 8388607);
        b[at] = (s >> 16) & 255;
        b[at + 1] = (s >> 8) & 255;
        b[at + 2] = s & 255;
      }
      at += width;
    }
  }
  return b;
}

describe("a dropped AIFF", () => {
  it("is decoded here: AIFF, AIFC sowt, 16 and 24 bits", () => {
    const l = [0, 0.5, -0.5, 1];
    const r = [0.25, -0.25, 0, -1];
    for (const opts of [{}, { sowt: true }, { bits: 24 }]) {
      const bytes = aiff(48000, [l, r], opts);
      expect(isAiff(bytes)).toBe(true);
      const d = decodeAiff(bytes);
      expect(d.sampleRate).toBe(48000);
      expect(d.channels).toHaveLength(2);
      expect([...d.channels[0]!].map((x) => Math.round(x * 100) / 100)).toEqual(l);
      expect([...d.channels[1]!].map((x) => Math.round(x * 100) / 100)).toEqual(r);
    }
    expect(isAiff(new TextEncoder().encode("RIFF....WAVEfmt "))).toBe(false);
    expect(() => decodeAiff(new TextEncoder().encode("RIFF....WAVEfmt "))).toThrow();
  });
});

/** 16-bit audio counting up from `from`, so every frame tells where it came from. */
function ramp(frames: number, from = 1): Int16Array<ArrayBuffer> {
  return Int16Array.from({ length: frames }, (_, i) => ((from + i) % 30000) + 1);
}

const fourccs = (b: Uint8Array) => {
  const v = new DataView(b.buffer, b.byteOffset);
  const ids: string[] = [];
  for (let at = 12; at + 8 <= b.length; ) {
    const size = v.getUint32(at + 4);
    ids.push(String.fromCharCode(...b.subarray(at, at + 4)));
    at += 8 + size + (size & 1);
  }
  return ids;
};

describe("AIFF files", () => {
  it("decodes AIFF and AIFC sowt, 16 and 24 bits", () => {
    const l = [0, 0.5, -0.5, 1];
    const r = [0.25, -0.25, 0, -1];
    for (const opts of [{}, { sowt: true }, { bits: 24 }]) {
      const bytes = aiff(48000, [l, r], opts);
      expect(isAiff(bytes)).toBe(true);
      const d = decodeAiff(bytes);
      expect(d.sampleRate).toBe(48000);
      expect(d.channels).toHaveLength(2);
      expect(d.op1).toBeNull();
      expect([...d.channels[0]!].map((x) => Math.round(x * 100) / 100)).toEqual(l);
      expect([...d.channels[1]!].map((x) => Math.round(x * 100) / 100)).toEqual(r);
    }
    expect(isAiff(new TextEncoder().encode("RIFF....WAVEfmt "))).toBe(false);
    expect(() => decodeAiff(new TextEncoder().encode("RIFF....WAVEfmt "))).toThrow();
  });

  it("writes a pack as the OP-Z does: AIFF, COMM, APPL op-1, SSND, read back as written", () => {
    const pcm = Int16Array.of(0, 1, -1, 32767, -32768);
    const json = '{"type":"drum","x":1}'; // odd length: padded
    const bytes = encodeOpzAiff(pcm, json);
    expect(String.fromCharCode(...bytes.subarray(0, 4), ...bytes.subarray(8, 12))).toBe("FORMAIFF");
    expect(new DataView(bytes.buffer).getUint32(4)).toBe(bytes.length - 8);
    expect(fourccs(bytes)).toEqual(["COMM", "APPL", "SSND"]);
    const d = decodeAiff(bytes);
    expect(d.sampleRate).toBe(44100);
    expect(d.channels).toHaveLength(1);
    expect(d.op1).toBe(json);
    expect([...d.channels[0]!].map((x) => Math.round(x * 32768))).toEqual([...pcm]);
  });
});

describe("op-1 encodings", () => {
  it("drum regions come back frame-exact", () => {
    for (const start of [0, 1, 2, 63, 4057, 100_000, 264_600, 529_000]) {
      for (const length of [1, 64, 777, 4096, 100_001]) {
        if (start + length >= DRUM_MAX_FRAMES) continue;
        const r = drumRegion(start, start + length);
        expect(drumRegionFrames(r.start, r.end)).toEqual({ start, end: start + length });
      }
    }
    expect(drumRegion(0, DRUM_MAX_FRAMES).end).toBe(2 ** 31 - 1);
  });

  it("synth loop points come back frame-exact, start and end within one knob step", () => {
    for (let f = 0; f < 264_600; f += 997) {
      const k = synthLoopKnobs(f);
      expect(k.coarse).toBeLessThanOrEqual(32767);
      expect(synthLoopFrame(k.coarse, k.fine)).toBe(f);
      const c = synthCoarseFrame(synthCoarseKnob(f));
      expect(c - f).toBeGreaterThanOrEqual(0);
      expect(c - f).toBeLessThan(9);
    }
    expect(synthCoarseKnob(SYNTH_MAX_FRAMES)).toBe(32767);
  });

  it("reads play modes, directions and gains on the OP-Z's thresholds", () => {
    expect([0, 11_007, 11_008, 21_887, 21_888, 32_767].map(playModeOf)).toEqual([
      "gate",
      "gate",
      "trigger",
      "trigger",
      "loop",
      "loop",
    ]);
    expect([8192, 16_383, 16_384, 24_576, 32_768 + 8192].map(isReversed)).toEqual([false, false, true, true, false]);
    expect(volumeDb(8192)).toBe(0);
    expect(volumeDb(16_384)).toBeCloseTo(12.04, 2);
    expect(volumeFromDb(0)).toBe(8192);
    expect(volumeFromDb(99)).toBe(32_767);
    expect(volumeFromDb(-Infinity)).toBe(0);
  });

  it("parses a drum pack as the OP-Z: fewer regions repeat the last, old versions drop the cents", () => {
    const meta = parseOp1Meta(
      JSON.stringify({
        type: "drum",
        start: [0, drumRegion(100, 200).start],
        end: [drumRegion(0, 100).end, drumRegion(100, 200).end],
        pitch: [-100, 700],
        playmode: [8192],
        reverse: [24576, 1.5],
      }),
      1000,
    );
    if (meta.type !== "drum") throw new Error("not a drum pack");
    expect(meta.regions).toHaveLength(DRUM_KEY_COUNT);
    expect(meta.regions[0]).toEqual({ start: 0, end: 100, pitch: -512, volume: 8192, playmode: "gate", reverse: true });
    expect(meta.regions[1]).toEqual({
      start: 100,
      end: 200,
      pitch: 512,
      volume: 8192,
      playmode: "trigger",
      reverse: false,
    });
    expect(meta.regions[23]).toEqual(meta.regions[1]);
    const v3 = parseOp1Meta(
      JSON.stringify({ type: "drum", drum_version: 3, start: [0], end: [40_000], pitch: [-100] }),
      100,
    );
    expect(v3.type === "drum" && v3.regions[0]!.pitch).toBe(-100);
    expect(v3.type === "drum" && v3.regions[0]!.end).toBe(9); // clamped into the audio: 40,000 → frame 9
  });

  it("keeps a malformed drum region inside the audio: negative or past int32 starts read as the OP-Z's default", () => {
    const meta = parseOp1Meta(
      JSON.stringify({ type: "drum", start: [-4058 * 10, 2 ** 40], end: [4058 * 5, 2 ** 40] }),
      100,
    );
    if (meta.type !== "drum") throw new Error("not a drum pack");
    // frames −11 to 4: the start clamped to 0, the end kept where it was
    expect(meta.regions[0]).toMatchObject({ start: 0, end: 4 });
    // 2⁴⁰ isn't an int32: jsoncpp's isInt says no and the OP-Z takes 0
    expect(meta.regions[1]).toMatchObject({ start: 0, end: 0 });
  });

  it("refuses what the OP-Z refuses", () => {
    expect(() => parseOp1Meta("{", 10)).toThrow(Op1MetaError);
    expect(() => parseOp1Meta(JSON.stringify({ name: "x" }), 10)).toThrow(/no type/);
    expect(() => parseOp1Meta(JSON.stringify({ type: "dbox" }), 10)).toThrow(/synth patch/);
    expect(() => parseOp1Meta(JSON.stringify({ type: "sampler", knobs: [0, 0] }), 10)).toThrow(/8 knobs/);
    expect(() => parseOp1Meta(JSON.stringify({ type: "drum", start: [] }), 10)).toThrow(/no samples/);
  });
});

describe("a drum kit", () => {
  it("packs its keys into one pack and opens it back the same", () => {
    const kick = newSource("kick", ramp(3000));
    const snare = newSource("snare", ramp(2000, 5000));
    let kit = assignKey(newKit("my kit"), 0, kick);
    kit = assignKey(kit, 2, snare);
    kit = updateKey(kit, 2, { start: 500, end: 1500, pitch: 1024, volume: 4096, playmode: "loop", reverse: true });
    const bytes = packKit(kit);
    const file = decodeAiff(bytes);
    // 3000 + 1000 frames, then the empty keys' 64 frames of silence
    expect(file.channels[0]).toHaveLength(4064);
    const back = unpackKit(file, "x.aif");
    expect(back.name).toBe("my kit");
    expect(back.keys[1]).toBeNull();
    expect(back.keys.filter(Boolean)).toHaveLength(2);
    // its sounds again, the snare as much of it as the kit used
    expect(back.sources.map((s) => [s.name, s.pcm.length])).toEqual([
      ["kick", 3000],
      ["snare", 1000],
    ]);
    const k0 = back.keys[0]!;
    const k2 = back.keys[2]!;
    expect([k0.start, k0.end, k0.playmode, k0.reverse, k0.name]).toEqual([0, 3000, "trigger", false, undefined]);
    expect([k2.start, k2.end, k2.pitch, k2.volume, k2.playmode, k2.reverse]).toEqual([
      0,
      1000,
      1024,
      4096,
      "loop",
      true,
    ]);
    const pcm = back.sources.find((s) => s.id === k2.source)!.pcm;
    expect(pcm[k2.start]).toBe(snare.pcm[500]);
    expect(pcm[k2.end - 1]).toBe(snare.pcm[1499]);
  });

  it("names its sounds and keys in the pack, in keys the OP-Z doesn't read", () => {
    let kit = splitAcrossKeys(newKit(), newSource("break", ramp(16_000)));
    kit = assignKey(kit, 3, newSource("kick", ramp(500)));
    kit = updateKey(kit, 5, { name: "ghost snare" });
    const file = decodeAiff(packKit(kit));
    const json = JSON.parse(file.op1!);
    expect(json.zoon_sounds).toEqual(["break", "kick"]);
    expect(json.zoon_bounds).toEqual([0, 16_000, 16_500]);
    expect(json.zoon_names.slice(0, 6)).toEqual(["break 1", "break 2", "break 3", "", "break 5", "ghost snare"]);
    const back = unpackKit(file, "x");
    expect(back.sources.map((s) => s.name)).toEqual(["break", "kick"]);
    expect(back.keys.slice(2, 6).map((k) => k && keyName(back, k))).toEqual([
      "break 3",
      "kick",
      "break 5",
      "ghost snare",
    ]);
    expect([back.keys[16]!.start, back.keys[16]!.end]).toEqual([0, 2000]);
  });

  it("opens a pack without zoon's keys, or with keys its regions don't fit, as one sound", () => {
    const kit = assignKey(assignKey(newKit("k"), 0, newSource("a", ramp(1000))), 1, newSource("b", ramp(1000, 5)));
    const file = decodeAiff(packKit(kit));
    const json = JSON.parse(file.op1!);
    const reopen = (j: Record<string, unknown>) =>
      unpackKit(decodeAiff(encodeOpzAiff(toInt16(file.channels[0]!), JSON.stringify(j))), "x");
    const { zoon_sounds, zoon_bounds, zoon_names, ...plain } = json;
    for (const back of [
      reopen(plain),
      reopen({ ...json, zoon_bounds: [0, 500, 2000] }),
      reopen({ ...json, zoon_bounds: [5, 1000, 2000] }),
    ]) {
      expect(back.sources.map((s) => [s.name, s.pcm.length])).toEqual([["x", 2064]]);
      expect(back.keys.slice(0, 2).map((k) => [k!.start, k!.name])).toEqual([
        [0, "x 1"],
        [1000, "x 2"],
      ]);
    }
  });

  it("keeps the JSON under 2 KB: names shortened, then key names left out", () => {
    const long = "a really very long sound name indeed";
    let kit = newKit("a kit with a long name too");
    for (let i = 0; i < DRUM_KEY_COUNT; i++) {
      kit = assignKey(kit, i, newSource(`${long} ${i}`, ramp(20_000 + i)));
      kit = updateKey(kit, i, { name: `key ${long} ${i}`, pitch: -1536 + i * 133, volume: 8192 + i * 301 });
    }
    const json = decodeAiff(packKit(kit)).op1!;
    expect(json.length).toBeLessThanOrEqual(DRUM_META_MAX);
    const back = unpackKit(decodeAiff(packKit(kit)), "x");
    expect(back.sources).toHaveLength(DRUM_KEY_COUNT);
    expect(back.sources[0]!.name.length).toBeLessThan(long.length);
    expect(back.sources[0]!.name).toBe(long.slice(0, back.sources[0]!.name.length).trim());
  });

  it("keeps overlapping regions of one source in one stretch and drops what no key plays", () => {
    const src = newSource("loop", ramp(10_000));
    let kit = assignKey(newKit(), 0, src);
    kit = copyKey(kit, 0, 1);
    kit = updateKey(kit, 0, { start: 1000, end: 4000 });
    kit = updateKey(kit, 1, { start: 3000, end: 5000 });
    kit = copyKey(kit, 1, 2);
    kit = updateKey(kit, 2, { start: 8000, end: 9000 });
    for (let i = 3; i < DRUM_KEY_COUNT; i++) kit = copyKey(kit, 0, i);
    const layout = layoutKit(kit);
    expect(layout.segments.map((s) => [s.start, s.end, s.at])).toEqual([
      [1000, 5000, 0],
      [8000, 9000, 4000],
    ]);
    expect(layout.silence).toBe(0);
    expect(kitFrames(kit)).toBe(5000);
    expect(layout.regions.slice(0, 3).map((r) => [r.start, r.end])).toEqual([
      [0, 3000],
      [2000, 4000],
      [4000, 5000],
    ]);
    const back = unpackKit(decodeAiff(packKit(kit)), "x");
    expect(back.keys.slice(0, 3).map((k) => [k!.start, k!.end])).toEqual([
      [0, 3000],
      [2000, 4000],
      [4000, 5000],
    ]);
  });

  it("refuses an empty kit and one over 12 s", () => {
    expect(() => packKit(newKit())).toThrow(KitError);
    let kit = newKit();
    for (let i = 0; i < 3; i++) kit = assignKey(kit, i, newSource(`long ${i}`, new Int16Array(200_000).fill(1)));
    expect(kitFrames(kit)).toBe(600_064);
    expect(() => packKit(kit)).toThrow(/12 s at most/);
  });

  it("splits a sample over the keys as the OP-Z: 16 sixteenths, then 8 eighths", () => {
    const kit = splitAcrossKeys(newKit(), newSource("break", ramp(16_000)));
    expect(kit.keys.map((k) => [k!.start, k!.end]).slice(0, 2)).toEqual([
      [0, 1000],
      [1000, 2000],
    ]);
    expect([kit.keys[15]!.start, kit.keys[16]!.start, kit.keys[16]!.end, kit.keys[23]!.end]).toEqual([
      15_000, 0, 2000, 16_000,
    ]);
    expect(kitFrames(kit)).toBe(16_000);
  });

  it("moves a key, shifting the keys between", () => {
    let kit = newKit();
    for (const i of [0, 1, 2, 3]) kit = assignKey(kit, i, newSource(`k${i}`, ramp(100)));
    const names = (k: typeof kit) =>
      k.keys.slice(0, 5).map((x) => (x ? k.sources.find((s) => s.id === x.source)!.name : null));
    expect(names(moveKey(kit, 0, 2))).toEqual(["k1", "k2", "k0", "k3", null]);
    expect(names(moveKey(kit, 3, 0))).toEqual(["k3", "k0", "k1", "k2", null]);
    expect(names(moveKey(kit, 1, 4))).toEqual(["k0", "k2", "k3", null, "k1"]);
    expect(moveItem(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    expect(moveItem(["a", "b"], 0, 5)).toEqual(["a", "b"]);
  });

  it("drops a source once no key uses it", () => {
    const a = newSource("a", ramp(100));
    const b = newSource("b", ramp(100));
    let kit = assignKey(assignKey(newKit(), 0, a), 1, b);
    expect(kit.sources).toHaveLength(2);
    kit = swapKeys(kit, 0, 5);
    expect(kit.keys[0]).toBeNull();
    expect(kit.keys[5]!.source).toBe(a.id);
    kit = clearKey(kit, 5);
    expect(kit.sources.map((s) => s.name)).toEqual(["b"]);
    kit = assignKey(kit, 1, a);
    expect(kit.sources.map((s) => s.name)).toEqual(["a"]);
  });

  it("keeps a key's region inside its source and at least 64 frames long", () => {
    const kit = assignKey(newKit(), 0, newSource("a", ramp(1000)));
    const k = updateKey(kit, 0, { start: 990, end: 20_000, pitch: 99_999, volume: -5 }).keys[0]!;
    expect([k.start, k.end, k.pitch, k.volume]).toEqual([936, 1000, 24_576, 0]);
  });
});

describe("a synth sample", () => {
  it("starts as the OP-Z's sampler makes one: up to 6 s, no loop", () => {
    const s = newSynthSample("pad", ramp(400_000));
    expect([s.start, s.end, s.loopIn, s.loopOut, s.volume, s.reverse]).toEqual([
      0,
      SYNTH_MAX_FRAMES,
      0,
      SYNTH_MAX_FRAMES,
      8192,
      false,
    ]);
    expect(synthLoops(s)).toBe(false);
    expect(synthLoops(setSynthLoop(s, true))).toBe(true);
    expect(setSynthLoop(setSynthLoop(s, true), false).loopOut).toBe(s.end);
  });

  it("packs start to end only, its points rebased, and opens back the same", () => {
    let s = newSynthSample("pad", ramp(100_000));
    s = updateSynth(s, {
      start: 10_000,
      end: 60_000,
      loopIn: 20_000,
      loopOut: 50_000,
      volume: 12_000,
      reverse: true,
      baseFreq: 440,
    });
    const file = decodeAiff(packSynth(s));
    expect(file.channels[0]).toHaveLength(50_000);
    const back = unpackSynth(file, "x");
    expect([back.start, back.end, back.loopIn, back.loopOut, back.volume, back.reverse]).toEqual([
      0,
      50_000,
      10_000,
      40_000,
      12_000,
      true,
    ]);
    expect(back.baseFreq).toBe(440);
    expect(back.name).toBe("pad");
    expect(back.pcm[0]).toBe(s.pcm[10_000]);
    expect(() => unpackKit(file, "x")).toThrow(/synth sample/);
  });

  it("doesn't start looping when its end moves back out", () => {
    let s = newSynthSample("a", ramp(440_000));
    s = updateSynth(updateSynth(s, { start: 44_100 }), { end: 308_700 });
    expect(synthLoops(s)).toBe(false);
    expect(s.loopOut).toBe(s.end);
    // a loop that is on stays on when the end moves and leaves it room
    const looping = updateSynth(updateSynth(setSynthLoop(s, true), { loopOut: s.end - 1000 }), { end: s.end - 10 });
    expect(synthLoops(looping)).toBe(true);
  });

  it("keeps its points in order and within 6 s of the start", () => {
    const s = updateSynth(newSynthSample("a", ramp(400_000)), {
      start: 100_000,
      end: 399_000,
      loopIn: 50_000,
      loopOut: 999_999,
    });
    expect([s.start, s.end, s.loopIn, s.loopOut]).toEqual([
      100_000,
      100_000 + SYNTH_MAX_FRAMES,
      100_000,
      100_000 + SYNTH_MAX_FRAMES,
    ]);
  });
});

describe("a pack on the content-mode disk", () => {
  function demo() {
    const fake = new FakeOpz(demoState());
    const plugs = fake.plugs();
    return { disk: new FakeDisk(fake), plugs };
  }
  const pack = {
    name: "My kit!",
    data: packKit(assignKey(newKit(), 0, newSource("a", ramp(500)))),
    kind: "drum" as const,
  };

  it("goes in a free slot and becomes your sample there when the disk is ejected", async () => {
    const { disk, plugs } = demo();
    const slots = await readDiskSlots(disk, "drum", plugs);
    expect(slots).toHaveLength(40);
    const free = slots.find((s) => s.track === 0 && s.file === null)!;
    const plan = await planDiskSample(disk, free, pack, plugs);
    expect(plan.blocked).toEqual([]);
    expect(plan.path).toBe(
      `samplepacks/1-kick/${String(free.slot).padStart(2, "0")}/${diskSampleName(pack.name, pack.data)}`,
    );
    expect(plan.path).toMatch(/\/My kit-[0-9a-f]{6}\.aif$/);
    disk.files.set(
      `${plan.path.slice(0, plan.path.lastIndexOf("/"))}/._${plan.path.slice(plan.path.lastIndexOf("/") + 1)}`,
      new Uint8Array(4),
    );
    const result = await writeDiskSample(disk, plan);
    expect(result.written).toEqual([plan.path]);
    expect(result.removed).toHaveLength(1);
    expect((await planDiskSample(disk, free, pack, plugs)).unchanged).toEqual([plan.path]);
    const report = disk.eject();
    const name = plan.path.slice(plan.path.lastIndexOf("/") + 1);
    expect(report.newSamples).toEqual([{ id: userSamplePlugId(name), path: `samplepacks/user/${name}` }]);
  });

  it("writes several synth samples in one go, each in its slot, and refuses two in one slot", async () => {
    const { disk, plugs } = demo();
    const a = { name: "pad", data: packSynth(newSynthSample("pad", ramp(400))), kind: "synth" as const };
    const b = { name: "pluck", data: packSynth(newSynthSample("pluck", ramp(300, 7))), kind: "synth" as const };
    const twice = await planDiskSamples(
      disk,
      [
        { track: 4, slot: 3, pack: a },
        { track: 4, slot: 3, pack: b },
      ],
      plugs,
    );
    expect(twice.blocked[0]).toMatch(/Two samples go in bass slot 3/);
    const plan = await planDiskSamples(
      disk,
      [
        { track: 4, slot: 3, pack: a },
        { track: 7, slot: 9, pack: b },
      ],
      plugs,
    );
    expect(plan.blocked).toEqual([]);
    expect(plan.paths.map((p) => p.split("/").slice(1, 3).join("/"))).toEqual(["5-bass/03", "8-chord/09"]);
    const result = await writeDiskSamples(disk, plan);
    expect(result.written).toEqual(plan.paths);
    expect(disk.eject().newSamples).toHaveLength(2);
  });

  it("doesn't count a copy under another name as keeping your sample", async () => {
    const { disk, plugs } = demo();
    // my-sample.aif sits in lead slot 10 only; its bytes written elsewhere go under a new name
    const mine = {
      name: "my-sample",
      data: disk.files.get("samplepacks/6-lead/10/my-sample.aif")!,
      kind: "synth" as const,
    };
    const other = { name: "x", data: packSynth(newSynthSample("x", ramp(200))), kind: "synth" as const };
    const plan = await planDiskSamples(
      disk,
      [
        { track: 5, slot: 10, pack: other },
        { track: 5, slot: 4, pack: { ...mine, name: "my-sample" } },
      ],
      plugs,
    );
    // the copy written is named after its checksum, not "my-sample.aif": the old file is still the only copy
    expect(plan.blocked[0]).toMatch(/lead slot 10 holds your sample "my-sample"/);
  });

  it("replaces a TE kit with a warning, refuses to push out your only copy of a sample", async () => {
    const { disk, plugs } = demo();
    const te = await planDiskSample(disk, { track: 0, slot: 1 }, pack, plugs);
    expect(te.blocked).toEqual([]);
    expect(te.warnings[0]).toMatch(/kick slot 1: ".+" there is replaced/);
    expect(te.writes[0]!.replaces).toHaveLength(1);
    const mine = await planDiskSample(disk, { track: 3, slot: 4 }, pack, plugs);
    expect(mine.blocked[0]).toMatch(/sample slot 4 holds your sample "my-kit"/);
    const unknown = await planDiskSample(disk, { track: 3, slot: 4 }, pack, null);
    expect(unknown.blocked[0]).toMatch(/a sample zoon doesn't know/);
    const synth = await planDiskSample(disk, { track: 4, slot: 5 }, pack, plugs);
    expect(synth.blocked[0]).toMatch(/drum kit goes on kick/);
  });
});
