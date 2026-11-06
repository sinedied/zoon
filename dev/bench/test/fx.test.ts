import { describe, expect, it } from "vitest";
import { bench } from "../src/bench.ts";
import {
  DEFAULT_FX_MODELS,
  FX_MODELS,
  fxModel,
  fxModelsFor,
  MODEL_BYTES,
  TRACK,
  validFxModel,
} from "../src/model/params.ts";
import { store } from "../src/state.ts";

describe("FX1 and FX2's effects", () => {
  it("follow the OP-Z's lists: FX1 offers all six, FX2 all but delay", () => {
    expect(fxModelsFor(TRACK.fx1).map((m) => m.plug)).toEqual([34, 35, 99, 109, 43, 13]);
    expect(fxModelsFor(TRACK.fx2).map((m) => m.plug)).toEqual([35, 99, 109, 43, 13]);
    expect(DEFAULT_FX_MODELS).toEqual([34, 43]);
    // a new project's FX tracks are the default effects' bytes
    expect(fxModel(34)!.bytes).toEqual(MODEL_BYTES[TRACK.fx1]);
    expect(fxModel(43)!.bytes).toEqual(MODEL_BYTES[TRACK.fx2]);
    expect(validFxModel(TRACK.fx2, 34)).toBe(43);
    expect(validFxModel(TRACK.fx1, 99)).toBe(99);
    expect(validFxModel(TRACK.fx1, "delay")).toBe(34);
    for (const m of FX_MODELS) {
      expect(m.bytes, m.name).toHaveLength(18);
      expect(m.labels, m.name).toHaveLength(2);
    }
    expect(fxModel(99)!.labels).toEqual(["amount", "cutoff"]);
    expect(fxModel(13)!.labels).toEqual(["speed", "depth"]);
  });

  it("are picked with their bytes, and reset gives FX1 its delay and FX2 its fdn reverb", () => {
    bench.setFxModel(TRACK.fx1, 99);
    bench.setFxModel(TRACK.fx2, 13);
    expect(store.value.chain.fxModels).toEqual([99, 13]);
    expect(store.value.bytes[TRACK.fx1]).toEqual([...fxModel(99)!.bytes]);
    expect(store.value.bytes[TRACK.fx2]).toEqual([...fxModel(13)!.bytes]);
    bench.setFxModel(TRACK.fx2, 34); // FX2 offers no delay: nothing changes
    expect(store.value.chain.fxModels).toEqual([99, 13]);
    bench.resetFx();
    expect(store.value.chain.fxModels).toEqual([34, 43]);
    expect(store.value.bytes[TRACK.fx1]).toEqual(MODEL_BYTES[TRACK.fx1]);
    expect(store.value.bytes[TRACK.fx2]).toEqual(MODEL_BYTES[TRACK.fx2]);
  });
});
