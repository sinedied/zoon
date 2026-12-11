import {
  assignKey,
  decodeAiff,
  keyName,
  newKit,
  newSource,
  newSynthSample,
  packKit,
  packSynth,
  setSynthLoop,
  updateKey,
} from "@zoon/core";
import { unzipSync, zipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import { drumRate, sampleGain, synthRate } from "../src/audio/sample-audition.ts";
import { type DecodedSample, mixDown, stemOf } from "../src/audio/sample-decode.ts";
import { peakColumns, peakOf } from "../src/components/samples/wave.ts";
import { memorySamplesStorage } from "../src/services/samples-db.ts";
import { KIT_LIBRARY_MAX, SamplesController } from "../src/state/samples.ts";

const downloads = vi.hoisted(() => [] as { name: string; data: Uint8Array }[]);
vi.mock("../src/services/files.ts", () => ({
  download: (data: Uint8Array, name: string) => downloads.push({ name, data }),
  pickFiles: async () => [],
}));

const tone = (frames: number, from = 1) => Int16Array.from({ length: frames }, (_, i) => ((from + i) % 1000) + 1);

/** A decoder that knows its files by name: a plain sound, or an OP-Z pack read back as the OP-Z would. */
function decoder(files: Record<string, Int16Array<ArrayBuffer> | Uint8Array>) {
  return async (file: File): Promise<DecodedSample> => {
    const data = files[file.name];
    if (!data) throw new Error(`${file.name} isn't a sound this browser can read`);
    if (data instanceof Int16Array) return { name: stemOf(file.name), pcm: data, pack: null, cut: false };
    const pack = decodeAiff(data);
    return { name: stemOf(file.name), pcm: new Int16Array(0), pack, cut: false };
  };
}

const file = (name: string) => new File([new Uint8Array(1)], name);

/** A zip of files (their bytes don't matter: the decoder knows them by name). */
const zipOf = (name: string, entries: string[]) =>
  new File([zipSync(Object.fromEntries(entries.map((e) => [e, new Uint8Array(1)])))], name);

describe("the samples page", () => {
  it("puts dropped sounds on the keys from the one they land on, as far as the keys go", async () => {
    const sounds = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`s${i}.wav`, tone(500 + i)]));
    const c = new SamplesController(memorySamplesStorage(), decoder(sounds), 0);
    await c.init();
    await c.dropOnKey(21, Object.keys(sounds).map(file));
    const keys = c.state.kit.keys;
    expect(keys.slice(21).map((k) => c.sourceOf(k)?.name)).toEqual(["s0", "s1", "s2"]);
    expect(keys.filter(Boolean)).toHaveLength(3);
    expect(c.state.key).toBe(21);
    expect(c.state.message).toEqual({ tone: "warn", text: "Only 3 of the 5 sounds fit, from key 22." });
  });

  it("opens a drum kit in drum mode and synth samples into the synth list, wherever it is", async () => {
    let kit = assignKey(newKit("bongos"), 3, newSource("b", tone(800)));
    kit = updateKey(kit, 3, { pitch: 512, playmode: "gate" });
    const synth = setSynthLoop(newSynthSample("pad", tone(4000)), true);
    const c = new SamplesController(
      memorySamplesStorage(),
      decoder({ "kit.aif": packKit(kit), "pad.aif": packSynth(synth), "hit.wav": tone(300) }),
      0,
    );
    await c.init();
    c.setMode("synth");
    await c.open([file("kit.aif")]);
    expect(c.state.mode).toBe("drum");
    expect(c.state.kit.name).toBe("bongos");
    expect(c.state.key).toBe(3);
    expect(c.selectedKey).toMatchObject({ start: 0, end: 800, pitch: 512, playmode: "gate" });
    await c.open([file("pad.aif"), file("hit.wav")]);
    // the synth pack joins the synth list (the page follows it), the plain sound goes where the page was: on the
    // kit's first empty key
    expect(c.state.mode).toBe("synth");
    expect(c.state.synths.map((s) => s.name)).toEqual(["pad"]);
    expect(c.selectedSynth?.loopIn).toBe(synth.loopIn);
    expect(c.sourceOf(c.state.kit.keys[0]!)?.name).toBe("hit");
  });

  it("keeps every kit: an opened pack joins them and opens, the kit before stays as it was", async () => {
    const pack = packKit(assignKey(newKit("factory"), 0, newSource("x", tone(500))));
    const c = new SamplesController(memorySamplesStorage(), decoder({ "a.wav": tone(300), "kit.aif": pack }), 0);
    await c.init();
    await c.dropOnKey(0, [file("a.wav")]);
    await c.renameKit("mine");
    const mine = c.state.kitId;
    await c.dropOnKey(5, [file("kit.aif")]);
    expect(c.state.kit.name).toBe("factory");
    expect(c.state.kits.map((e) => [e.name, e.keys])).toEqual([
      ["mine", 1],
      ["factory", 1],
    ]);
    await c.openKit(mine);
    expect(c.state.kit.name).toBe("mine");
    expect(c.sourceOf(c.state.kit.keys[0]!)?.pcm).toEqual(tone(300));
  });

  it("makes, copies and deletes kits, undo putting one back; an empty kit goes once another opens", async () => {
    const c = new SamplesController(memorySamplesStorage(), decoder({ "a.wav": tone(300) }), 0);
    await c.init();
    const first = c.state.kitId;
    await c.newKit();
    expect(c.state.kitId).toBe(first);
    await c.dropOnKey(0, [file("a.wav")]);
    await c.newKit();
    expect(c.state.kits.map((e) => e.name)).toEqual(["kit", "kit 2"]);
    await c.openKit(first);
    // the empty "kit 2" is gone
    expect(c.state.kits.map((e) => e.name)).toEqual(["kit"]);
    await c.duplicateKit();
    expect(c.state.kit.name).toBe("kit copy");
    expect([c.state.kit.keys[0] !== null, c.state.kits.length]).toEqual([true, 2]);
    await c.deleteKit(c.state.kitId);
    expect(c.state.kitId).toBe(first);
    expect(c.state.message).toMatchObject({ text: 'Deleted the kit "kit copy".', undo: "delete" });
    await c.undoDelete();
    expect(c.state.kit.name).toBe("kit copy");
    expect(c.state.kits).toHaveLength(2);
  });

  it("keeps 20 kits at most", async () => {
    const pack = packKit(assignKey(newKit("k"), 0, newSource("x", tone(500))));
    const c = new SamplesController(memorySamplesStorage(), decoder({ "k.aif": pack }), 0);
    await c.init();
    await c.open(Array.from({ length: KIT_LIBRARY_MAX + 2 }, () => file("k.aif")));
    // the empty kit it started with made room for one
    expect(c.state.kits).toHaveLength(KIT_LIBRARY_MAX);
    expect(c.state.message?.text).toMatch(/keeps 20 kits: 2 of the 22 were left out/);
    await c.newKit();
    expect(c.state.kits).toHaveLength(KIT_LIBRARY_MAX);
    expect(c.state.message?.text).toMatch(/delete one to make room/);
  });

  it("opens a zip: its kits and synth samples join theirs, its sounds make a kit in name order", async () => {
    const kit = packKit(assignKey(newKit("909"), 0, newSource("x", tone(500))));
    const pad = packSynth(newSynthSample("pad", tone(4000)));
    const sounds = { "kick 10.wav": tone(110), "kick 2.wav": tone(120), "snare.wav": tone(130) };
    const c = new SamplesController(memorySamplesStorage(), decoder({ ...sounds, "909.aif": kit, "pad.aif": pad }), 0);
    await c.init();
    await c.open([
      zipOf("drums.zip", [
        "drums/kick 10.wav",
        "drums/snare.wav",
        "__MACOSX/._snare.wav",
        "drums/kick 2.wav",
        "readme.txt",
      ]),
    ]);
    expect(c.state.kit.name).toBe("drums");
    expect(c.state.kit.keys.slice(0, 4).map((k) => k && keyName(c.state.kit, k))).toEqual([
      "kick 2",
      "kick 10",
      "snare",
      null,
    ]);
    await c.open([zipOf("packs.zip", ["909.aif", "pad.aif"])]);
    expect(c.state.kits.map((e) => e.name)).toEqual(["drums", "909"]);
    expect(c.state.synths.map((s) => s.name)).toEqual(["pad"]);
    c.setMode("synth");
    await c.open([zipOf("one shots.zip", Object.keys(sounds))]);
    expect(c.state.synths.map((s) => s.name)).toEqual(["pad", "kick 2", "kick 10", "snare"]);
  });

  it("saves one key as it plays, one synth sample as its pack, and every kit in a zip", async () => {
    const render = vi.fn(async (_pcm: Int16Array, key: { start: number; end: number }) =>
      Int16Array.from([key.start, key.end]),
    );
    const c = new SamplesController(memorySamplesStorage(), decoder({ "a.wav": tone(700) }), 0, render);
    await c.init();
    await c.dropOnKey(0, [file("a.wav")]);
    c.updateKey(0, { start: 100, end: 300, name: "kick: big" });
    await c.exportOne();
    expect(render).toHaveBeenCalledWith(expect.any(Int16Array), expect.objectContaining({ start: 100, end: 300 }));
    const one = decodeAiff(downloads.at(-1)!.data);
    expect([downloads.at(-1)!.name, one.op1, one.channels[0]!.length]).toEqual(["kick- big.aif", null, 2]);
    await c.newKit();
    await c.dropOnKey(0, [file("a.wav")]);
    await c.renameKit("second");
    await c.exportKits();
    const zip = unzipSync(downloads.at(-1)!.data);
    expect(downloads.at(-1)!.name).toBe("kits (2).zip");
    expect(c.state.message).toEqual({ tone: "info", text: "Saved kits (2).zip." });
    expect(
      Object.keys(zip)
        .map((n) => n.replace(/-[0-9a-f]{6}\.aif$/, ""))
        .sort(),
    ).toEqual(["kit", "second"]);
    c.setMode("synth");
    await c.addSynths([file("a.wav")]);
    await c.exportOne();
    expect(downloads.at(-1)!.name).toMatch(/^a-[0-9a-f]{6}\.aif$/);
  });

  it("says which file it can't read and keeps the others", async () => {
    const c = new SamplesController(memorySamplesStorage(), decoder({ "ok.wav": tone(100) }), 0);
    await c.init();
    await c.addSynths([file("ok.wav"), file("broken.mp3")]);
    expect(c.state.synths.map((s) => s.name)).toEqual(["ok"]);
    expect(c.state.message?.tone).toBe("error");
    expect(c.state.message?.text).toMatch(/broken\.mp3/);
    expect(c.state.busy).toBeNull();
  });

  it("autosaves its work and finds it again", async () => {
    const storage = memorySamplesStorage();
    const c = new SamplesController(storage, decoder({ "a.wav": tone(700) }), 0);
    await c.init();
    await c.dropOnKey(0, [file("a.wav")]);
    c.renameKit("mine");
    await c.flush();
    const again = new SamplesController(storage, decoder({}), 0);
    await again.init();
    expect(again.state.loaded).toBe(true);
    expect(again.state.kit.name).toBe("mine");
    expect(again.sourceOf(again.state.kit.keys[0]!)?.pcm).toEqual(tone(700));
  });

  it("never saves before the saved work was read back, and takes an older save's one kit into the library", async () => {
    let finish: () => void = () => undefined;
    const saved = { mode: "synth" as const, kit: newKit("saved"), key: 0, synths: [], synth: null };
    const storage = memorySamplesStorage(saved);
    const slow = {
      load: () => new Promise<typeof saved>((resolve) => (finish = () => resolve(saved))),
      save: storage.save.bind(storage),
      loadKit: storage.loadKit.bind(storage),
      saveKit: storage.saveKit.bind(storage),
      deleteKit: storage.deleteKit.bind(storage),
    };
    const c = new SamplesController(slow, decoder({}), 0);
    const init = c.init();
    c.setMode("drum");
    await c.flush();
    expect(storage.work?.kit?.name).toBe("saved");
    finish();
    await init;
    expect(c.state.kit.name).toBe("saved");
    expect(c.state.kits.map((e) => e.name)).toEqual(["saved"]);
    await c.flush();
    const again = new SamplesController(storage, decoder({}), 0);
    await again.init();
    expect([again.state.kitId, again.state.kit.name]).toEqual([c.state.kitId, "saved"]);
  });

  it("names a pack after it with its checksum, and refuses an empty one in words", async () => {
    const c = new SamplesController(memorySamplesStorage(), decoder({ "a.wav": tone(700) }), 0);
    await c.init();
    expect(c.pack()).toBeNull();
    expect(c.state.message?.text).toBe("Can't make the pack: the kit has no sample yet.");
    await c.dropOnKey(0, [file("a.wav")]);
    c.renameKit("my kit");
    const pack = c.pack()!;
    expect(pack.kind).toBe("drum");
    expect(pack.file).toMatch(/^my kit-[0-9a-f]{6}\.aif$/);
  });

  it("moves rows, the ones between shifting, and names keys on their own", async () => {
    const sounds = Object.fromEntries(["a", "b", "c"].map((n, i) => [`${n}.wav`, tone(300, i * 7)]));
    const c = new SamplesController(memorySamplesStorage(), decoder(sounds), 0);
    await c.init();
    await c.dropOnKey(0, Object.keys(sounds).map(file));
    c.moveKey(0, 2);
    const name = (i: number) => {
      const k = c.state.kit.keys[i];
      return k ? keyName(c.state.kit, k) : null;
    };
    expect([0, 1, 2].map(name)).toEqual(["b", "c", "a"]);
    c.updateKey(2, { name: "kick" });
    expect(name(2)).toBe("kick");
    c.setMode("synth");
    await c.addSynths(Object.keys(sounds).map(file));
    c.moveSynth(2, 0);
    expect(c.state.synths.map((x) => x.name)).toEqual(["c", "a", "b"]);
  });

  it("holds 40 synth samples at most", async () => {
    const c = new SamplesController(memorySamplesStorage(), decoder({ "x.wav": tone(100) }), 0);
    await c.init();
    await c.addSynths(Array.from({ length: 42 }, () => file("x.wav")));
    expect(c.state.synths).toHaveLength(40);
    expect(c.state.message?.text).toMatch(/40 synth samples: 2 were left out/);
  });

  it("steps the editor sheet through the keys with a sound, stopping at either end", async () => {
    const c = new SamplesController(memorySamplesStorage(), decoder({ "a.wav": tone(100) }), 0);
    await c.init();
    await c.dropOnKey(2, [file("a.wav")]);
    await c.dropOnKey(7, [file("a.wav")]);
    c.openSheet(2);
    expect(c.state.sheet).toBe(true);
    expect([c.canStep(-1), c.canStep(1)]).toEqual([false, true]);
    c.stepSheet(1);
    expect(c.state.key).toBe(7);
    expect([c.canStep(-1), c.canStep(1)]).toEqual([true, false]);
    c.stepSheet(1);
    expect(c.state.key).toBe(7);
    c.stepSheet(-1);
    expect(c.state.key).toBe(2);
    c.clearKey(2);
    expect(c.state.sheet).toBe(false);
  });

  it("picks the next synth sample when the selected one is removed", async () => {
    const c = new SamplesController(
      memorySamplesStorage(),
      decoder({ "a.wav": tone(100), "b.wav": tone(100), "c.wav": tone(100) }),
      0,
    );
    await c.init();
    await c.addSynths(["a.wav", "b.wav", "c.wav"].map(file));
    c.selectSynth(c.state.synths[1]!.id);
    c.removeSynth();
    expect(c.selectedSynth?.name).toBe("c");
    c.removeSynth();
    expect(c.selectedSynth?.name).toBe("a");
  });

  it("slices a key's sound onto the keys from one, and undoes it", async () => {
    const c = new SamplesController(memorySamplesStorage(), decoder({ "a.wav": tone(900), "b.wav": tone(700) }), 0);
    await c.init();
    await c.dropOnKey(0, [file("a.wav"), file("b.wav")]);
    const before = c.state.kit;
    c.slice(c.sourceOf(c.state.kit.keys[0]!)!, 1, [0, 300, 600]);
    const { kit } = c.state;
    expect(kit.keys.slice(1, 5).map((k) => k && [keyName(kit, k), k.start, k.end])).toEqual([
      ["a 1", 0, 300],
      ["a 2", 300, 600],
      ["a 3", 600, 900],
      null,
    ]);
    expect(c.state.key).toBe(1);
    expect(c.state.message).toMatchObject({ undo: "slice" });
    c.undoSlice();
    expect(c.state.kit).toBe(before);
    expect(c.state.key).toBe(0);
  });

  it("trims the editor's key to its sound and finds the pitch it plays", async () => {
    const pcm = new Int16Array(3 * 44100);
    for (let i = 44100; i < 2 * 44100; i++) pcm[i] = Math.round(12000 * Math.sin((2 * Math.PI * 220 * i) / 44100));
    const c = new SamplesController(memorySamplesStorage(), decoder({ "a.wav": pcm }), 0);
    await c.init();
    await c.dropOnKey(0, [file("a.wav")]);
    c.trimSilence();
    const key = c.state.kit.keys[0]!;
    // the tone sounds from 44,101 (its first sample is 0) to 88,200, with 2 ms kept either side
    expect([key.start, key.end]).toEqual([44101 - 88, 88200 + 88]);
    expect(12 * Math.log2(c.detectKey()! / 220)).toBeCloseTo(0, 1);
  });
});

describe("hearing a sample", () => {
  it("plays pitch, notes and gain as the OP-Z", () => {
    expect(drumRate(512 * 12)).toBeCloseTo(2, 10);
    expect(drumRate(-512 * 12)).toBeCloseTo(0.5, 10);
    expect(synthRate(72, 261.62558)).toBeCloseTo(2, 5);
    expect(synthRate(60, 130.81279)).toBeCloseTo(2, 5);
    expect(sampleGain(8192)).toBe(1);
    expect(sampleGain(16384)).toBe(4);
  });

  it("mixes channels down as the OP-Z: L/2 + R/2", () => {
    expect([...mixDown([Float32Array.of(1, 0.5), Float32Array.of(0, -0.5)])]).toEqual([0.5, 0]);
    expect(stemOf("kick 01.wav")).toBe("kick 01");
  });
});

describe("drawing a sound", () => {
  it("counts every sample in a stretch's peaks", () => {
    const pcm = Int16Array.from({ length: 5000 }, (_, i) => ((i * 7919 + 13) % 65_536) - 32_768);
    for (const [a, b] of [
      [0, 5000],
      [5, 37],
      [31, 33],
      [100, 4097],
      [4990, 6000],
    ] as const) {
      const slice = [...pcm.subarray(a, Math.min(b, pcm.length))];
      expect(peakOf(pcm, a, b)).toEqual([Math.min(...slice), Math.max(...slice)]);
    }
    expect(peakOf(pcm, 6000, 7000)).toBeNull();
  });

  it("joins each column to the next, so a steep wave draws no gap", () => {
    const ramp = Int16Array.from({ length: 2000 }, (_, i) => i * 30 - 30_000);
    const { lo, hi } = peakColumns(ramp, 0, 2000, 400);
    for (let i = 0; i + 1 < 400; i++) expect(hi[i]!).toBeGreaterThanOrEqual(lo[i + 1]!);
    const past = peakColumns(ramp, 1000, 3000, 10);
    expect([Number.isNaN(past.hi[4]!), Number.isNaN(past.hi[5]!)]).toEqual([false, true]);
  });
});
