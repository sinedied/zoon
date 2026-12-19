import { describe, expect, it } from "vitest";
import { SAMPLE_PLUG_IDS } from "../src/engine/index.ts";
import {
  buildEngineSamplesPatch,
  type EngineSample,
  engineSamplePath,
  engineSamplesProblems,
  samplePackProblems,
} from "../src/enginesamples.ts";
import { OpzRefusedError } from "../src/errors.ts";
import { deviceInstallProblems } from "../src/formats/patch.ts";
import { isZoonSamplePlug, setCell, slotMapProblems } from "../src/formats/settings.ts";
import { encodeOpzAiff } from "../src/samples/aiff.ts";
import { newSynthSample, packSynth } from "../src/samples/synth.ts";
import { bundle, rejection, rig } from "./helpers.ts";

const engine = bundle("voxy");

function pcm(frames = 4410): Int16Array<ArrayBuffer> {
  return Int16Array.from({ length: frames }, (_, i) => Math.round(Math.sin(i / 10) * 8000));
}

function sample(plugId: number = SAMPLE_PLUG_IDS.first, file = `voxy-${plugId}.aif`): EngineSample {
  return {
    plugId,
    name: `voice ${plugId}`,
    path: engineSamplePath(file),
    data: packSynth(newSynthSample("hey", pcm())),
  };
}

async function installed() {
  const r = rig();
  await r.opz.install([engine]);
  return r;
}

describe("engine samples", () => {
  it("checks the pack is one the OP-Z plays", () => {
    expect(samplePackProblems(sample().data)).toEqual([]);
    expect(samplePackProblems(encodeOpzAiff(pcm()))).toEqual(["no OP-Z pack metadata (op-1, sampler or drum)"]);
    expect(samplePackProblems(new Uint8Array(40))[0]).toMatch(/not an AIFF file/);
    const s = { ...sample(), path: "samplepacks/user/x.aif" };
    expect(engineSamplesProblems(engine, [s]).join()).toMatch(/is not samplepacks\/<file>\.aif/);
    expect(engineSamplesProblems(engine, [sample(62001)]).join()).toMatch(/not a sample plug's/);
    expect(engineSamplesProblems(engine, [sample(), sample()]).join()).toMatch(/listed twice/);
    expect(engineSamplesProblems(bundle("bad", {}, { id: SAMPLE_PLUG_IDS.first }), []).join()).toMatch(/sample plug.s/);
  });

  it("writes one top-level plug per sample on the engine's file", () => {
    const doc = JSON.parse(new TextDecoder().decode(buildEngineSamplesPatch(engine, [sample()], { nonce: 7 })));
    expect(doc.nonce).toBe(7);
    expect(doc.engines).toBeUndefined();
    expect(doc.plugs).toHaveLength(1);
    expect(doc.plugs[0]).toMatchObject({
      id: SAMPLE_PLUG_IDS.first,
      version: 1,
      name: `voice ${SAMPLE_PLUG_IDS.first}`,
      engine: "engines/voxy.engine",
      samples: "samplepacks/voxy-62950.aif",
      trackmask: 0xf0,
      flags: 0,
    });
    expect(doc.plugs[0].presets).toHaveLength(1);
  });

  it("adds a sample plug and its pack, skips it once there, and removes both", async () => {
    const { fake, opz } = await installed();
    const s = sample();
    expect(await opz.installEngineSamples(engine, [s])).toEqual({ installed: [s.plugId], skipped: [] });
    expect(fake.files.get(s.path)).toEqual(s.data);
    const plug = (await opz.readSettings()).plugsFile.plugs.find((p) => p.id === s.plugId);
    expect(plug).toEqual({ id: s.plugId, engine: "engines/voxy.engine", samples: s.path, flags: 0, version: 1 });
    expect(isZoonSamplePlug(plug)).toBe(true);

    const syncs = fake.syncCount;
    expect(await opz.installEngineSamples(engine, [s])).toEqual({ installed: [], skipped: [s.plugId] });
    expect(fake.syncCount).toBe(syncs);

    expect(await opz.removeEngineSamples([s.plugId])).toEqual([s.plugId]);
    expect(fake.files.has(s.path)).toBe(false);
    expect((await opz.readSettings()).plugsFile.plugs.some((p) => p.id === s.plugId)).toBe(false);
    expect(await opz.removeEngineSamples([s.plugId])).toEqual([]);
  });

  it("refuses an engine that isn't installed, a taken plug or path, without a sync", async () => {
    const bare = rig();
    const e = await rejection(bare.opz.installEngineSamples(engine, [sample()]));
    expect(e).toBeInstanceOf(OpzRefusedError);
    expect(e.message).toMatch(/voxy is not installed on your OP-Z/);
    expect(bare.fake.syncCount).toBe(0);

    const { fake, opz } = await installed();
    await opz.installEngineSamples(engine, [sample()]);
    const syncs = fake.syncCount;
    const other = sample(SAMPLE_PLUG_IDS.first, "other.aif");
    expect((await rejection(opz.installEngineSamples(engine, [other]))).message).toMatch(/remove it before adding/);
    const same = sample(SAMPLE_PLUG_IDS.first + 1, `voxy-${SAMPLE_PLUG_IDS.first}.aif`);
    expect((await rejection(opz.installEngineSamples(engine, [same]))).message).toMatch(/is plug 62950's/);
    expect(fake.syncCount).toBe(syncs);
  });

  it("keeps the engine reinstallable and its slots placeable with sample plugs on it", async () => {
    const { opz } = await installed();
    await opz.installEngineSamples(engine, [sample()]);
    const s = await opz.readSettings();
    expect(deviceInstallProblems(engine, s.plugsFile)).toEqual([]);
    const next = setCell(s.slotMap, 4, 10, SAMPLE_PLUG_IDS.first);
    expect(slotMapProblems(next, s.plugsFile, s.slotMap)).toEqual([]);
    await opz.writeSlotMap(next, s.slotConfiguration);

    const e = await rejection(opz.removeEngineSamples([SAMPLE_PLUG_IDS.first]));
    expect(e.message).toMatch(/is in a slot \(.* 10\): take it out first/);
    expect((await rejection(opz.removeEngineSamples([engine.manifest.plug.id]))).message).toMatch(/not a sample plug/);
    const v2 = bundle("voxy", { engine_version: 2 }, { version: 2 });
    expect((await opz.install([v2])).installed).toEqual(["voxy"]);
  });
});
