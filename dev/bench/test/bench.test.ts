import type { EngineManifest } from "@op-zoo/core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToWorklet } from "../src/audio/messages.ts";
import { bench } from "../src/bench.ts";
import type { BuildResult, EngineInfo } from "../src/model/engines.ts";
import { keyNote } from "../src/model/keys.ts";
import { P, TRACK } from "../src/model/params.ts";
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
  bench.audio.node = { port: { postMessage: post } } as unknown as AudioWorkletNode;
}
const loads = () => sent.filter((m) => m.type === "load");

const build = vi.spyOn(server, "build");
const wasm = vi.spyOn(server, "wasm");

beforeEach(() => {
  sent = [];
  build.mockReset().mockImplementation(async (id, source) => ok(id, 1, source ?? undefined));
  wasm.mockReset().mockImplementation(async () => wasmBytes());
  store.set({ ...initialState(), engines: [SYNTH, OTHER, FX] });
  audioOn();
});

afterAll(() => {
  bench.audio.node = null;
  vi.restoreAllMocks();
});

describe("the controller", () => {
  it("fetches, compiles and loads a build once, though its reply and its event both come", async () => {
    const selecting = bench.selectEngine(SYNTH.id);
    // the dev server's build event, while the build request's reply is on its way
    await bench.onBuild(ok(SYNTH.id));
    await selecting;
    expect(wasm).toHaveBeenCalledTimes(1);
    expect(loads()).toHaveLength(1);
    // the audio thread only instantiates: it gets the compiled module
    expect(loads()[0]!.module).toBeInstanceOf(WebAssembly.Module);
    await bench.onBuild(ok(SYNTH.id));
    expect(wasm).toHaveBeenCalledTimes(1);
    expect(loads()).toHaveLength(1);
  });

  it("drops a module fetched for an engine the page left meanwhile", async () => {
    let release: (b: ArrayBuffer) => void = () => {};
    wasm.mockImplementationOnce(() => new Promise((r) => (release = r)));
    const first = bench.selectEngine(SYNTH.id);
    await vi.waitFor(() => expect(wasm).toHaveBeenCalledTimes(1));
    await bench.selectEngine(OTHER.id);
    expect(loads()).toHaveLength(1);
    release(wasmBytes());
    await first;
    expect(loads()).toHaveLength(1);
    expect(store.value.engineId).toBe(OTHER.id);
  });

  it("routes MIDI to the lead when an effect is under test: its source synth plays, FX1/FX2's knobs still move", async () => {
    store.set({ source: { kind: "engine", engineId: SYNTH.id } });
    await bench.selectEngine(FX.id);
    expect(store.value.track).toBe(TRACK.fx1);
    expect(build).toHaveBeenLastCalledWith(FX.id, SYNTH.id);
    sent = [];
    bench.onMidi({ type: "note", channel: TRACK.lead, note: 60, velocity: 100 });
    expect(store.value.held).toEqual([60]);
    expect(sent).toContainEqual({ type: "note", note: 60, velocity: 100 });
    bench.onMidi({ type: "cc", channel: TRACK.lead, cc: 1, value: 64 });
    expect(sent).toContainEqual({ type: "param", track: TRACK.lead, index: P.p1, value: 128 });
    expect(store.value.bytes[TRACK.lead]![P.p1]).toBe(128);
    bench.onMidi({ type: "cc", channel: TRACK.fx1, cc: 2, value: 127 });
    expect(sent).toContainEqual({ type: "param", track: TRACK.fx1, index: P.p2, value: 255 });
    // the effect's own channel plays nothing (the keys play the lead)
    bench.onMidi({ type: "note", channel: TRACK.fx1, note: 62, velocity: 100 });
    expect(store.value.held).toEqual([60]);
  });

  it("changes nothing for a MIDI message that routes nowhere", async () => {
    await bench.selectEngine(SYNTH.id);
    const changes = vi.fn();
    const off = store.subscribe(changes);
    bench.onMidi({ type: "note", channel: 2, note: 60, velocity: 100 });
    bench.onMidi({ type: "cc", channel: 3, cc: 1, value: 10 });
    bench.onMidi({ type: "cc", channel: TRACK.lead, cc: 100, value: 10 });
    bench.onMidi({ type: "bend", channel: 0, value: 4000 });
    off();
    expect(changes).not.toHaveBeenCalled();
  });

  it("releases only the computer keyboard's notes when the page loses the focus", async () => {
    await bench.selectEngine(SYNTH.id);
    bench.keyDown(0);
    bench.onMidi({ type: "note", channel: TRACK.lead, note: 72, velocity: 90 });
    const key = keyNote(0, store.value.octave);
    expect(store.value.held).toEqual([key, 72]);
    sent = [];
    bench.releaseKeys();
    expect(store.value.held).toEqual([72]);
    expect(sent).toEqual([{ type: "note", note: key, velocity: 0 }]);
    bench.keyUp(0);
    expect(sent).toHaveLength(1);
  });

  it("keeps a loop file chosen before the audio started, and sends it once it starts", async () => {
    bench.audio.node = null;
    bench.setLoopSound("drums.wav", new Float32Array([0.5]), new Float32Array([0.25]));
    expect(store.value.loop.file).toBe("drums.wav");
    const start = vi.spyOn(bench.audio, "start").mockImplementation(async () => audioOn());
    await bench.startAudio();
    start.mockRestore();
    expect(sent).toContainEqual({ type: "loopFile", left: new Float32Array([0.5]), right: new Float32Array([0.25]) });
    bench.clearLoopFile();
    expect(store.value.loop.file).toBeNull();
    expect(sent.at(-1)).toEqual({ type: "loopGroove" });
  });

  // last: once the worklet can't take a compiled module, this page sends bytes from then on
  it("sends the bytes to a worklet that can't receive a compiled module", async () => {
    audioOn((m) => {
      if (m.type === "load" && m.module instanceof WebAssembly.Module) {
        throw new DOMException("could not be cloned", "DataCloneError");
      }
      sent.push(m);
    });
    await bench.selectEngine(SYNTH.id);
    expect(loads()).toHaveLength(1);
    expect(loads()[0]!.module).toBeInstanceOf(ArrayBuffer);
  });
});
