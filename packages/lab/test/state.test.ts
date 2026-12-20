import { type EngineManifest, type TweakDef, validateManifest } from "@zoon/core";
import { TRACK } from "@zoon/core/play/params.ts";
import { describe, expect, it } from "vitest";
import type { EngineInfo } from "../src/model/engines.ts";
import {
  bakePattern,
  bakeTweaks,
  changedTweaks,
  clampTweak,
  defaultSnapshotName,
  defaultTweaks,
  formatTweak,
  manifestJson,
  mergeTweaks,
  normaliseSnapshots,
  snapshotName,
  tweakTable,
} from "../src/model/tweaks.ts";
import {
  defaultChain,
  defaultOutput,
  defaultSections,
  initialState,
  LEGACY_TAPE_STEPS,
  loadSaved,
  loadSnapshots,
  migrateStorage,
  parseSaved,
  save,
  saveSnapshots,
  startTapeSteps,
} from "../src/state.ts";

const defs: TweakDef[] = [
  { name: "voices", default: 7, min: 1, max: 9, unit: "saws" },
  { name: "spread", default: 100, min: 0, max: 400, step: 10, unit: "cents" },
  { name: "phase", default: 0, min: 0, max: 1, labels: ["free", "reset"] },
];

const manifest: EngineManifest = {
  name: "saw",
  kind: "synth",
  summary: "A saw.",
  memoryslot: 58,
  engine_version: 1,
  plug: { id: 62901, version: 1, name: "saw", trackmask: 0xf0, flags: 0, parameter_names: ["detune", "mix"] },
  presets: "presets.json",
  tweaks: defs,
};

const values = (n: number) => new Array(18).fill(n);

class MemoryStorage implements Storage {
  #m = new Map<string, string>();
  get length() {
    return this.#m.size;
  }
  clear() {
    this.#m.clear();
  }
  getItem(k: string) {
    return this.#m.get(k) ?? null;
  }
  key(i: number) {
    return [...this.#m.keys()][i] ?? null;
  }
  removeItem(k: string) {
    this.#m.delete(k);
  }
  setItem(k: string, v: string) {
    this.#m.set(k, v);
  }
}

describe("tweaks", () => {
  it("clamps and snaps to the step", () => {
    expect(clampTweak(defs[0]!, 12)).toBe(9);
    expect(clampTweak(defs[0]!, -3)).toBe(1);
    expect(clampTweak(defs[1]!, 104)).toBe(100);
    expect(clampTweak(defs[1]!, 106)).toBe(110);
    expect(clampTweak(defs[0]!, Number.NaN)).toBe(7);
  });

  it("keeps saved values for the tweaks that still exist", () => {
    expect(defaultTweaks(defs)).toEqual({ voices: 7, spread: 100, phase: 0 });
    expect(mergeTweaks(defs, { voices: 3, gone: 5, spread: 9999 })).toEqual({ voices: 3, spread: 400, phase: 0 });
    expect(tweakTable(defs, { phase: 1 })).toEqual([7, 100, 1]);
  });

  it("moves the tweaks still at their base (never moved) with plug.json's defaults, and keeps the moved ones", () => {
    const now = defs.map((d) =>
      d.name === "voices" ? { ...d, default: 5 } : d.name === "spread" ? { ...d, default: 200 } : d,
    );
    const saved = { voices: 7, spread: 300, phase: 0 };
    expect(mergeTweaks(now, saved, { voices: 7, spread: 100, phase: 0 })).toEqual({ voices: 5, spread: 300, phase: 0 });
    expect(mergeTweaks(now, saved)).toEqual({ voices: 7, spread: 300, phase: 0 });
  });

  it("shows labels and units", () => {
    expect(formatTweak(defs[0]!, 5)).toBe("5 saws");
    expect(formatTweak(defs[2]!, 1)).toBe("reset");
  });

  it("bakes the values into plug.json as defaults", () => {
    const now = { voices: 5, spread: 100, phase: 1 };
    expect(changedTweaks(defs, now)).toEqual([
      { name: "voices", from: 7, to: 5 },
      { name: "phase", from: 0, to: 1 },
    ]);
    const baked = bakeTweaks(manifest, now);
    expect(baked.tweaks?.map((t) => t.default)).toEqual([5, 100, 1]);
    expect(validateManifest(baked).errors).toEqual([]);
    expect(manifestJson(baked)).toMatch(/^\{\n {2}"name": "saw",[\s\S]*\n\}\n$/);
    expect(bakeTweaks({ ...manifest, tweaks: undefined }, now).tweaks).toBeUndefined();
  });
});

describe("state", () => {
  it("remembers each engine's track, bytes, tweaks and octave", () => {
    const storage = new MemoryStorage();
    const s = {
      ...initialState(),
      engineId: "engines/saw",
      track: TRACK.chord,
      octave: 2,
      tweaks: { voices: 3 },
      bytes: { [TRACK.chord]: values(9) },
    };
    save(s, storage);
    const saved = loadSaved(storage);
    expect(saved.engineId).toBe("engines/saw");
    expect(saved.engines["engines/saw"]).toEqual({
      track: TRACK.chord,
      bytes: { [TRACK.chord]: values(9) },
      tweaks: { voices: 3 },
      octave: 2,
    });
  });

  it("remembers an engine's tables, and only when it has some", () => {
    const storage = new MemoryStorage();
    save({ ...initialState(), engineId: "engines/kit", tables: { kit: [[1, 2]] } }, storage);
    expect(loadSaved(storage).engines["engines/kit"]?.tables).toEqual({ kit: [[1, 2]] });
    save({ ...initialState(), engineId: "engines/saw" }, storage);
    expect(loadSaved(storage).engines["engines/saw"]).not.toHaveProperty("tables");
    const bad = parseSaved(JSON.stringify({ engines: { x: { track: 6, tables: { kit: [[1, "x"]], ok: [[3]] } } } }));
    expect(bad.engines.x?.tables).toEqual({ ok: [[3]] });
  });

  it("remembers plug.json's values the tweaks and tables were set against, from the engine's manifest", () => {
    const storage = new MemoryStorage();
    const kit = {
      id: "engines/kit",
      dir: "engines/kit",
      name: "kit",
      kind: "drum",
      presets: [],
      manifest: {
        ...manifest,
        tables: [{ name: "kit", rows: ["a"], columns: [{ name: "sound", min: 0, max: 13 }], values: [[11]] }],
      },
    } as unknown as EngineInfo;
    save(
      { ...initialState(), engines: [kit], engineId: kit.id, tweaks: { voices: 3 }, tables: { kit: [[4]] } },
      storage,
    );
    expect(loadSaved(storage).engines[kit.id]).toMatchObject({
      tweakBase: { voices: 7, spread: 100, phase: 0 },
      tableBase: { kit: [[11]] },
    });
    const bad = parseSaved(
      JSON.stringify({ engines: { x: { track: 6, tweakBase: { a: "1", b: 2 }, tableBase: [1] } } }),
    );
    expect(bad.engines.x?.tweakBase).toEqual({ b: 2 });
    expect(bad.engines.x).not.toHaveProperty("tableBase");
  });

  it("drops what is malformed", () => {
    expect(parseSaved("{")).toEqual(parseSaved(null));
    const p = parseSaved(
      JSON.stringify({
        velocity: 500,
        source: { kind: "laser", engineId: "dev/x", loopGain: 40 },
        engines: { x: { track: 6, bytes: { 6: [1, 2] }, octave: 9 } },
      }),
    );
    expect(p.velocity).toBe(127);
    expect(p.source).toEqual({ kind: "engine", engineId: null, loopGain: 0, loop: null });
    expect(p.engines.x).toEqual({ track: 6, bytes: {}, tweaks: {}, octave: 4 });
  });

  it("starts the tape grid empty: an engine's plug.json pattern fills it", () => {
    expect(initialState().tapeSteps).toEqual(Array(16).fill(-1));
  });

  it("opens an engine on the grid kept for it, but an old built-in trance gate gives way to its pattern", () => {
    const pattern = [3, ...Array(15).fill(-1)];
    const mine = [5, 5, ...Array(14).fill(-1)];
    expect(startTapeSteps(undefined, pattern)).toEqual(pattern);
    expect(startTapeSteps(mine, pattern)).toEqual(mine);
    expect(startTapeSteps([...LEGACY_TAPE_STEPS], Array(16).fill(-1))).toEqual(Array(16).fill(-1));
  });

  it("writes the grid into plug.json as its pattern, after tape, the trailing empty steps left out", () => {
    const tape = { ...manifest, kind: "fx" as const, tape: true, pattern: [1] };
    const baked = bakePattern(tape, [12, -1, 0, ...Array(13).fill(-1)]);
    expect(baked.pattern).toEqual([12, null, 0]);
    expect(Object.keys(baked).indexOf("pattern")).toBe(Object.keys(baked).indexOf("tape") + 1);
    expect(bakePattern(tape, Array(16).fill(-1))).not.toHaveProperty("pattern");
    expect(validateManifest({ ...baked, plug: { ...tape.plug, trackmask: 0x400 } }).errors).toEqual([]);
  });

  it("remembers the tape grid of an effect on the tape track, and drops a malformed one", () => {
    const storage = new MemoryStorage();
    const tapeSteps = [6, -1, 1, -1, 6, -1, 23, -1, 6, -1, 1, -1, 6, -1, 0, -1];
    save({ ...initialState(), engineId: "engines/x", track: TRACK.tape, tapeSteps, tapeKey: 1 }, storage);
    expect(loadSaved(storage).engines["engines/x"]).toMatchObject({ tapeSteps, tapeKey: 1 });
    save({ ...initialState(), engineId: "engines/y", track: TRACK.lead }, storage);
    expect(loadSaved(storage).engines["engines/y"]).not.toHaveProperty("tapeSteps");
    const bad = parseSaved(
      JSON.stringify({ engines: { z: { track: 10, bytes: {}, tapeSteps: [1, 2], tapeKey: 30 } } }),
    );
    expect(bad.engines.z).not.toHaveProperty("tapeSteps");
    expect(bad.engines.z).not.toHaveProperty("tapeKey");
  });

  it("remembers the OS chain, within its ranges", () => {
    const storage = new MemoryStorage();
    const chain = {
      tempo: 96,
      fxTiming: [2, 11] as [number, number],
      fxModels: [99, 13] as [number, number],
      mixer: [100, 90, 48, 200],
      playing: false,
    };
    save({ ...initialState(), chain }, storage);
    expect(loadSaved(storage).chain).toEqual(chain);
    expect(parseSaved(null).chain).toEqual(defaultChain());
    // the chain is always on: an old "on: false" is dropped
    expect(parseSaved(JSON.stringify({ chain: { on: false, tempo: 100 } })).chain).not.toHaveProperty("on");
    const bad = parseSaved(JSON.stringify({ chain: { tempo: 9000, fxTiming: [30, 3], mixer: [-1, 300, 7] } }));
    expect(bad.chain).toEqual({ ...defaultChain(), fxTiming: [5, 3], mixer: [128, 128, 7, 128] });
    // FX2 is the fdn reverb: an old saved model is dropped
    expect(parseSaved(JSON.stringify({ chain: { fx2: "reverb" } })).chain).not.toHaveProperty("fx2");
    // an effect a track doesn't offer (FX2 has no delay) or doesn't exist: the track's default
    expect(parseSaved(JSON.stringify({ chain: { fxModels: [7, 34] } })).chain.fxModels).toEqual([34, 43]);
    expect(parseSaved(JSON.stringify({ chain: { fxModels: [109, 35] } })).chain.fxModels).toEqual([109, 35]);
    // a zoon effect by its id (whether it still exists is checked when it plays); anything else: the default
    const ids = { chain: { fxModels: ["engines/rebound", "../etc/passwd"] } };
    expect(parseSaved(JSON.stringify(ids)).chain.fxModels).toEqual(["engines/rebound", 43]);
  });

  it("carries what the bench kept over to the lab once, when the lab has kept nothing yet", () => {
    const storage = new MemoryStorage();
    const kept = JSON.stringify({ engineId: "engines/saw", velocity: 90 });
    storage.setItem("zoon-bench:v2", kept);
    storage.setItem("zoon-bench:snapshots:engines/saw", '[{"name":"wide","tweaks":{}}]');
    storage.setItem("other", "x");
    migrateStorage(storage);
    expect(loadSaved(storage).velocity).toBe(90);
    expect(loadSnapshots("engines/saw", storage).map((s) => s.name)).toEqual(["wide"]);
    expect(storage.getItem("zoon-bench:v2")).toBe(kept);
    expect(storage.getItem("zoon-lab:other")).toBeNull();
    // the lab's own state wins from then on
    save({ ...initialState(), velocity: 64 }, storage);
    migrateStorage(storage);
    expect(loadSaved(storage).velocity).toBe(64);
  });

  it("remembers an effect's source and the loop picked: the groove or a file of the loops folder", () => {
    const storage = new MemoryStorage();
    const source = { kind: "loop", engineId: "engines/saw", loopGain: -12, loop: "drums 2.aif" } as const;
    save({ ...initialState(), source }, storage);
    expect(loadSaved(storage).source).toEqual(source);
    expect(parseSaved(null).source).toEqual({ kind: "engine", engineId: null, loopGain: 0, loop: null });
    const loop = (x: unknown) => parseSaved(JSON.stringify({ source: { loop: x } })).source.loop;
    expect(loop("groove")).toBe("groove");
    for (const bad of ["../secret.wav", "notes.txt", ".hidden.wav", 3]) expect(loop(bad)).toBeNull();
  });

  it("remembers the output docked or not and its viewers, the envelopes off at first", () => {
    const storage = new MemoryStorage();
    expect(parseSaved(null).output).toEqual(defaultOutput());
    expect(defaultOutput().viewers).toEqual({ scope: true, spectrum: true, envelopes: false, meters: true });
    const output = { docked: true, viewers: { scope: false, spectrum: true, envelopes: true, meters: true } };
    save({ ...initialState(), output }, storage);
    expect(loadSaved(storage).output).toEqual(output);
    const bad = parseSaved(JSON.stringify({ output: { docked: "yes", viewers: { scope: 0, meters: false } } }));
    expect(bad.output).toEqual({ docked: false, viewers: { ...defaultOutput().viewers, meters: false } });
  });

  it("remembers the folding sections", () => {
    const storage = new MemoryStorage();
    expect(parseSaved(null).sections).toEqual({
      tweaks: true,
      tables: true,
      sample: true,
      genome: true,
      presets: false,
      fx: false,
      synth: true,
      global: false,
      output: true,
    });
    const open = {
      tweaks: false,
      tables: false,
      sample: false,
      genome: false,
      presets: true,
      fx: true,
      synth: false,
      global: true,
      output: false,
    };
    save({ ...initialState(), sections: open }, storage);
    expect(loadSaved(storage).sections).toEqual(open);
    const bad = parseSaved(JSON.stringify({ sections: { presets: "yes", global: true } }));
    expect(bad.sections).toEqual({ ...defaultSections(), global: true });
  });

  it("names a new snapshot after the first free number", () => {
    const snap = (name: string) => ({ name, at: 1, tweaks: {} });
    expect(defaultSnapshotName([])).toBe("snapshot 1");
    expect(defaultSnapshotName([snap("wide")])).toBe("snapshot 2");
    expect(defaultSnapshotName([snap("snapshot 2"), snap("x")])).toBe("snapshot 3");
  });

  it("keeps snapshots per engine", () => {
    const storage = new MemoryStorage();
    saveSnapshots("engines/saw", [{ name: "wide", at: 1, tweaks: { voices: 9 } }], storage);
    expect(loadSnapshots("engines/saw", storage)).toHaveLength(1);
    expect(loadSnapshots("engines/other", storage)).toEqual([]);
  });

  it("names snapshots in lowercase, older capitalised ones too", () => {
    expect(snapshotName("  Wide   Pad ")).toBe("wide pad");
    expect(snapshotName("   ")).toBe("");
    const storage = new MemoryStorage();
    const kept = [
      { name: "Gentler", at: 3, tweaks: { voices: 5 } },
      { name: "gentler", at: 2, tweaks: { voices: 6 } },
      { name: "wide", at: 1, tweaks: { voices: 9 } },
    ];
    saveSnapshots("engines/saw", kept, storage);
    const loaded = loadSnapshots("engines/saw", storage);
    expect(loaded.map((x) => [x.name, x.tweaks.voices])).toEqual([
      ["gentler", 5],
      ["wide", 9],
    ]);
    expect(loaded[1]).toBe(normaliseSnapshots(loaded)[1]);
  });

  it("keeps a snapshot's tables", () => {
    const storage = new MemoryStorage();
    saveSnapshots("engines/kit", [{ name: "deep", at: 1, tweaks: {}, tables: { kit: [[1]] } }], storage);
    expect(loadSnapshots("engines/kit", storage)).toEqual([
      { name: "deep", at: 1, tweaks: {}, tables: { kit: [[1]] } },
    ]);
  });

  it("keeps tweaks only: an older snapshot's sound bytes are dropped", () => {
    const storage = new MemoryStorage();
    storage.setItem(
      "zoon-lab:snapshots:engines/saw",
      JSON.stringify([{ name: "old", at: 1, tweaks: { voices: 3 }, params: new Array(18).fill(9) }]),
    );
    expect(loadSnapshots("engines/saw", storage)).toEqual([{ name: "old", at: 1, tweaks: { voices: 3 } }]);
  });
});
