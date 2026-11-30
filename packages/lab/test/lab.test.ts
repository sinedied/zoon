import type { EngineManifest } from "@zoon/core";
import { keyNote } from "@zoon/core/play/keys.ts";
import { P, TRACK } from "@zoon/core/play/params.ts";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToWorklet } from "../src/audio/messages.ts";
import { lab } from "../src/lab.ts";
import { type BuildResult, type BuildTarget, buildTarget, type EngineInfo } from "../src/model/engines.ts";
import { server } from "../src/services/server.ts";
import { initialState, store } from "../src/state.ts";

/** The smallest WebAssembly module: it compiles (the page compiles every build before the worklet gets it). */
const WASM = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
const wasmBytes = () => WASM.slice().buffer;

function engine(id: string, kind: EngineInfo["kind"]): EngineInfo {
  const name = id.split("/")[1]!;
  const manifest = { name, kind, summary: "", plug: { id: 62000, flags: 0 }, tweaks: [] } as unknown as EngineManifest;
  return { id, dir: id, name, kind, manifest, presets: [] };
}

const SYNTH = engine("engines/saw", "synth");
const OTHER = engine("engines/bass", "synth");
const FX = engine("engines/echo", "fx");
const ok = (id: string, version = 1, source?: string): BuildResult => ({
  engine: id,
  ...(source ? { source } : {}),
  ok: true,
  version,
  log: "",
  ms: 1,
});

let sent: ToWorklet[] = [];
/** The worklet's port, as far as the page uses it. */
function audioOn(post: (m: ToWorklet) => void = (m) => sent.push(m)): void {
  lab.audio.node = { port: { postMessage: post } } as unknown as AudioWorkletNode;
}
const loads = () => sent.filter((m) => m.type === "load");

const build = vi.spyOn(server, "build");
const wasm = vi.spyOn(server, "wasm");

beforeEach(() => {
  sent = [];
  build.mockReset().mockImplementation(async (t: BuildTarget) => ({
    ...ok(t.engine, 1, t.source ?? undefined),
    ...(t.fx1 ? { fx1: t.fx1 } : {}),
    ...(t.fx2 ? { fx2: t.fx2 } : {}),
  }));
  wasm.mockReset().mockImplementation(async () => wasmBytes());
  store.set({ ...initialState(), engines: [SYNTH, OTHER, FX] });
  audioOn();
});

afterAll(() => {
  lab.audio.node = null;
  vi.restoreAllMocks();
});

describe("the controller", () => {
  it("fetches, compiles and loads a build once, though its reply and its event both come", async () => {
    const selecting = lab.selectEngine(SYNTH.id);
    // the dev server's build event, while the build request's reply is on its way
    await lab.onBuild(ok(SYNTH.id));
    await selecting;
    expect(wasm).toHaveBeenCalledTimes(1);
    expect(loads()).toHaveLength(1);
    // the audio thread only instantiates: it gets the compiled module
    expect(loads()[0]!.module).toBeInstanceOf(WebAssembly.Module);
    await lab.onBuild(ok(SYNTH.id));
    expect(wasm).toHaveBeenCalledTimes(1);
    expect(loads()).toHaveLength(1);
  });

  it("drops a module fetched for an engine the page left meanwhile", async () => {
    let release: (b: ArrayBuffer) => void = () => {};
    wasm.mockImplementationOnce(() => new Promise((r) => (release = r)));
    const first = lab.selectEngine(SYNTH.id);
    await vi.waitFor(() => expect(wasm).toHaveBeenCalledTimes(1));
    await lab.selectEngine(OTHER.id);
    expect(loads()).toHaveLength(1);
    release(wasmBytes());
    await first;
    expect(loads()).toHaveLength(1);
    expect(store.value.engineId).toBe(OTHER.id);
  });

  it("routes MIDI to the lead when an effect is under test: its source synth plays, FX1/FX2's knobs still move", async () => {
    store.set({ source: { kind: "engine", engineId: SYNTH.id, loopGain: 0, loop: null } });
    await lab.selectEngine(FX.id);
    expect(store.value.track).toBe(TRACK.fx1);
    expect(build).toHaveBeenLastCalledWith(buildTarget(FX.id, { source: SYNTH.id }));
    sent = [];
    lab.onMidi({ type: "note", channel: TRACK.lead, note: 60, velocity: 100 });
    expect(store.value.held).toEqual([60]);
    expect(sent).toContainEqual({ type: "note", note: 60, velocity: 100 });
    lab.onMidi({ type: "cc", channel: TRACK.lead, cc: 1, value: 64 });
    expect(sent).toContainEqual({ type: "param", track: TRACK.lead, index: P.p1, value: 128 });
    expect(store.value.bytes[TRACK.lead]![P.p1]).toBe(128);
    lab.onMidi({ type: "cc", channel: TRACK.fx1, cc: 2, value: 127 });
    expect(sent).toContainEqual({ type: "param", track: TRACK.fx1, index: P.p2, value: 255 });
    // the effect's own channel plays nothing (the keys play the lead)
    lab.onMidi({ type: "note", channel: TRACK.fx1, note: 62, velocity: 100 });
    expect(store.value.held).toEqual([60]);
  });

  it("changes nothing for a MIDI message that routes nowhere", async () => {
    await lab.selectEngine(SYNTH.id);
    const changes = vi.fn();
    const off = store.subscribe(changes);
    lab.onMidi({ type: "note", channel: 2, note: 60, velocity: 100 });
    lab.onMidi({ type: "cc", channel: 3, cc: 1, value: 10 });
    lab.onMidi({ type: "cc", channel: TRACK.lead, cc: 100, value: 10 });
    lab.onMidi({ type: "bend", channel: 0, value: 4000 });
    off();
    expect(changes).not.toHaveBeenCalled();
  });

  it("releases only the computer keyboard's notes when the page loses the focus", async () => {
    await lab.selectEngine(SYNTH.id);
    lab.keyDown(0);
    lab.onMidi({ type: "note", channel: TRACK.lead, note: 72, velocity: 90 });
    const key = keyNote(0, store.value.octave);
    expect(store.value.held).toEqual([key, 72]);
    sent = [];
    lab.releaseKeys();
    expect(store.value.held).toEqual([72]);
    expect(sent).toEqual([{ type: "note", note: key, velocity: 0 }]);
    lab.keyUp(0);
    expect(sent).toHaveLength(1);
  });

  it("links a zoon effect picked on FX1/FX2 into the build, with its first preset and its plug flags", async () => {
    const values = [130, 170, 0, 0, 255, 0, 0, 0, 128, 0, 128, 200, 255, 128, 100, 255, 0, 0];
    const PP: EngineInfo = {
      ...engine("engines/rebound", "fx"),
      presets: [{ slot: 0, index: 0, name: "rebound", default_octave: 0, values }],
    };
    PP.manifest = { ...PP.manifest, plug: { id: 62902, flags: 0x20, trackmask: 0x300 } } as EngineManifest;
    const TAPE = engine("engines/gater", "fx");
    TAPE.manifest = { ...TAPE.manifest, plug: { id: 62906, flags: 0, trackmask: 0x400 } } as EngineManifest;
    store.set({ engines: [SYNTH, FX, PP, TAPE] });
    await lab.selectEngine(SYNTH.id);
    // FX's trackmask names no track: both; gater is tape-only: neither
    expect(lab.fxEnginesFor(TRACK.fx1).map((e) => e.id)).toEqual([FX.id, PP.id]);
    expect(lab.fxEnginesFor(TRACK.fx2).map((e) => e.id)).toEqual([FX.id, PP.id]);
    sent = [];
    lab.setFxModel(TRACK.fx2, PP.id);
    expect(store.value.chain.fxModels).toEqual([34, PP.id]);
    expect(store.value.bytes[TRACK.fx2]).toEqual(values);
    await vi.waitFor(() => expect(loads()).toHaveLength(1));
    expect(build).toHaveBeenLastCalledWith(buildTarget(SYNTH.id, { fx2: PP.id }));
    const load = loads()[0]!;
    expect(load.chain.fxEngines).toEqual([null, 0x20]);
    expect(load.chain.fxModels).toEqual([34, 43]);
    expect(load.tracks[TRACK.fx2]).toEqual(values);
    // TE's effect back: at once, then the build without the zoon one
    sent = [];
    lab.setFxModel(TRACK.fx2, 35);
    expect(sent[0]).toEqual({ type: "fxModel", track: TRACK.fx2, plug: 35 });
    await vi.waitFor(() => expect(loads()).toHaveLength(1));
    expect(build).toHaveBeenLastCalledWith(buildTarget(SYNTH.id));
    expect(loads()[0]!.chain.fxEngines).toEqual([null, null]);
    lab.setFxModel(TRACK.fx1, TAPE.id); // not offered: nothing changes
    expect(store.value.chain.fxModels).toEqual([34, 35]);
  });

  it("never offers the engine under test on the other FX track, and moves the build with it", async () => {
    const PP = engine("engines/rebound", "fx");
    store.set({ engines: [SYNTH, FX, PP], source: { kind: "engine", engineId: SYNTH.id, loopGain: 0, loop: null } });
    await lab.selectEngine(FX.id);
    expect(store.value.track).toBe(TRACK.fx1);
    expect(lab.fxEnginesFor(TRACK.fx2).map((e) => e.id)).toEqual([PP.id]);
    lab.setFxModel(TRACK.fx2, FX.id); // the engine under test: nothing changes
    expect(store.value.chain.fxModels).toEqual([34, 43]);
    lab.setFxModel(TRACK.fx2, PP.id);
    await vi.waitFor(() =>
      expect(build).toHaveBeenLastCalledWith(buildTarget(FX.id, { source: SYNTH.id, fx2: PP.id })),
    );
    // the engine moves to FX2: rebound no longer plays there, FX1 gets its delay back
    lab.setTrack(TRACK.fx2);
    await vi.waitFor(() => expect(build).toHaveBeenLastCalledWith(buildTarget(FX.id, { source: SYNTH.id })));
    expect(lab.fxEngineOn(TRACK.fx2)).toBeUndefined();
    lab.setTrack(TRACK.fx1);
    await vi.waitFor(() =>
      expect(build).toHaveBeenLastCalledWith(buildTarget(FX.id, { source: SYNTH.id, fx2: PP.id })),
    );
  });

  it("keeps a loop file chosen before the audio started, and sends it once it starts", async () => {
    lab.audio.node = null;
    lab.setLoopSound("drums.wav", new Float32Array([0.5]), new Float32Array([0.25]));
    expect(store.value.loop.file).toBe("drums.wav");
    const start = vi.spyOn(lab.audio, "start").mockImplementation(async () => audioOn());
    await lab.startAudio();
    start.mockRestore();
    expect(sent).toContainEqual({ type: "loopFile", left: new Float32Array([0.5]), right: new Float32Array([0.25]) });
    lab.clearLoopFile();
    expect(store.value.loop.file).toBeNull();
    expect(sent.at(-1)).toEqual({ type: "loopGroove" });
  });

  it("loops the folder's first file at first, then the one picked, the groove, or the file dropped until another is picked", async () => {
    /* the browser's decoder, as far as the page uses it: every file one 44.1 kHz frame, its first byte / 8 */
    vi.stubGlobal(
      "OfflineAudioContext",
      class {
        async decodeAudioData(data: ArrayBuffer) {
          const v = new Uint8Array(data)[0]! / 8;
          return { sampleRate: 44100, length: 1, numberOfChannels: 1, getChannelData: () => new Float32Array([v]) };
        }
      },
    );
    const files: Record<string, number> = { "a.wav": 1, "b.wav": 2, "drop.wav": 3 };
    const fetchLoop = vi
      .spyOn(server, "loop")
      .mockImplementation(async (name) => new Uint8Array([files[name]!]).buffer);
    const frames = () => sent.filter((m) => m.type === "loopFile").map((m) => m.type === "loopFile" && m.left[0]);
    try {
      store.set({ loops: ["a.wav", "b.wav"], source: { kind: "loop", engineId: null, loopGain: 0, loop: null } });
      await lab.selectEngine(FX.id);
      await vi.waitFor(() => expect(store.value.loop.file).toBe("a.wav"));
      expect(frames()).toEqual([0.125]);

      lab.pickLoop("b.wav");
      await vi.waitFor(() => expect(store.value.loop.file).toBe("b.wav"));
      expect(store.value.source.loop).toBe("b.wav");
      // saved again: loaded again; another file saved: nothing to load
      lab.onLoops({ names: ["a.wav", "b.wav"], changed: "b.wav" });
      await vi.waitFor(() => expect(frames()).toEqual([0.125, 0.25, 0.25]));
      lab.onLoops({ names: ["a.wav", "b.wav"], changed: "a.wav" });

      lab.pickLoop("groove");
      expect(store.value.loop.file).toBeNull();
      expect(sent.at(-1)).toEqual({ type: "loopGroove" });

      await lab.setLoopFile(new File([new Uint8Array([files["drop.wav"]!])], "drop.wav"));
      expect(store.value.loop).toMatchObject({ file: "drop.wav", dropped: "drop.wav", playsDropped: true });
      // the dropped file plays on while the folder changes
      lab.onLoops({ names: ["b.wav"] });
      lab.pickLoop("b.wav");
      await vi.waitFor(() => expect(store.value.loop.file).toBe("b.wav"));
      expect(store.value.loop.playsDropped).toBe(false);
      lab.pickLoop("dropped");
      expect(store.value.loop.file).toBe("drop.wav");
      // a pick gone from the folder: its first file
      lab.pickLoop("a.wav");
      await vi.waitFor(() => expect(store.value.loop.file).toBe("b.wav"));
      expect(frames()).toEqual([0.125, 0.25, 0.25, 0.375, 0.25, 0.375, 0.25]);
      expect(fetchLoop.mock.calls.map((c) => c[0])).toEqual(["a.wav", "b.wav", "b.wav", "b.wav", "b.wav"]);
    } finally {
      fetchLoop.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("trims the loop's gain within −24…+6 dB, keeps it with the source and sends it again when the audio starts", async () => {
    lab.setLoopGain(-30);
    expect(store.value.source.loopGain).toBe(-24);
    expect(sent.at(-1)).toEqual({ type: "loopGain", gain: 10 ** (-24 / 20) });
    lab.setSource("loop");
    expect(store.value.source.loopGain).toBe(-24);
    lab.audio.node = null;
    const start = vi.spyOn(lab.audio, "start").mockImplementation(async () => audioOn());
    await lab.startAudio();
    start.mockRestore();
    expect(sent).toContainEqual({ type: "loopGain", gain: 10 ** (-24 / 20) });
    lab.setLoopGain(0);
    lab.setSource("engine");
  });

  it("moves the tweaks and cells nobody edited with plug.json, keeps the edited ones, and saves each section alone", async () => {
    const kit = (gate: number, level: number, sounds: number[]): EngineInfo => {
      const e = engine("engines/kit", "drum");
      const manifest = {
        ...e.manifest,
        tweaks: [
          { name: "gate", default: gate, min: 10, max: 5000 },
          { name: "level", default: level, min: 10, max: 100 },
        ],
        tables: [
          {
            name: "kit",
            rows: ["a", "b"],
            columns: [{ name: "sound", min: 0, max: 13 }],
            values: sounds.map((x) => [x]),
          },
        ],
      } as unknown as EngineManifest;
      return { ...e, manifest };
    };
    store.set({ engines: [kit(10, 80, [11, 12])] });
    await lab.selectEngine("engines/kit");
    lab.setTweak("level", 60);
    lab.setCell("kit", 1, 0, 5);
    // plug.json changed on disk (a commit, an edit): the dev server sends the new list
    lab.onEngines([kit(15, 90, [12, 13])]);
    expect(store.value.tweaks).toEqual({ gate: 15, level: 60 });
    expect(store.value.tables).toEqual({ kit: [[12], [5]] });
    const bake = vi.spyOn(server, "bake").mockResolvedValue({ ok: true, manifest: kit(15, 90, [12, 13]).manifest });
    await lab.bake("tweaks");
    expect(bake).toHaveBeenLastCalledWith("engines/kit", { gate: 15, level: 60 }, {});
    await lab.bake("tables");
    expect(bake).toHaveBeenLastCalledWith("engines/kit", {}, { kit: [[12], [5]] });
    // the tape's grid alone, as plug.json's pattern
    await lab.bake("pattern");
    expect(bake).toHaveBeenLastCalledWith("engines/kit", {}, {}, store.value.tapeSteps);
    bake.mockRestore();
  });

  // last: once the worklet can't take a compiled module, this page sends bytes from then on
  it("sends the bytes to a worklet that can't receive a compiled module", async () => {
    audioOn((m) => {
      if (m.type === "load" && m.module instanceof WebAssembly.Module) {
        throw new DOMException("could not be cloned", "DataCloneError");
      }
      sent.push(m);
    });
    await lab.selectEngine(SYNTH.id);
    expect(loads()).toHaveLength(1);
    expect(loads()[0]!.module).toBeInstanceOf(ArrayBuffer);
  });
});
