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
import { describe, expect, it } from "vitest";
import { drumRate, sampleGain, synthRate } from "../src/audio/sample-audition.ts";
import { type DecodedSample, mixDown, stemOf } from "../src/audio/sample-decode.ts";
import { memorySamplesStorage } from "../src/services/samples-db.ts";
import { SamplesController } from "../src/state/samples.ts";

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

  it("asks before a drum pack replaces a kit with sounds on it", async () => {
    const pack = packKit(assignKey(newKit("factory"), 0, newSource("x", tone(500))));
    const c = new SamplesController(memorySamplesStorage(), decoder({ "a.wav": tone(300), "kit.aif": pack }), 0);
    await c.init();
    await c.dropOnKey(0, [file("a.wav")]);
    c.renameKit("mine");
    await c.dropOnKey(5, [file("kit.aif")]);
    expect(c.state.kit.name).toBe("mine");
    expect(c.state.pendingKit?.name).toBe("factory");
    c.dismissPendingKit();
    expect(c.state.kit.name).toBe("mine");
    await c.open([file("kit.aif")]);
    c.acceptPendingKit();
    expect(c.state.kit.name).toBe("factory");
    expect(c.state.pendingKit).toBeNull();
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

  it("never saves before the saved work was read back", async () => {
    let finish: () => void = () => undefined;
    const saved = { mode: "synth" as const, kit: newKit("saved"), key: 0, synths: [], synth: null };
    const storage = memorySamplesStorage(saved);
    const slow = {
      load: () => new Promise<typeof saved>((resolve) => (finish = () => resolve(saved))),
      save: storage.save.bind(storage),
    };
    const c = new SamplesController(slow, decoder({}), 0);
    const init = c.init();
    c.setMode("drum");
    await c.flush();
    expect(storage.work?.kit.name).toBe("saved");
    finish();
    await init;
    expect(c.state.kit.name).toBe("saved");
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

  it("steps the editor sheet through the keys with a sound, wrapping around", async () => {
    const c = new SamplesController(memorySamplesStorage(), decoder({ "a.wav": tone(100) }), 0);
    await c.init();
    await c.dropOnKey(2, [file("a.wav")]);
    await c.dropOnKey(7, [file("a.wav")]);
    c.openSheet(2);
    expect(c.state.sheet).toBe(true);
    c.stepSheet(1);
    expect(c.state.key).toBe(7);
    c.stepSheet(1);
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
