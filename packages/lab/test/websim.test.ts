import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GrooveLoop } from "@zoon/app/audio/loop.ts";
import {
  BLOCK_FRAMES,
  decodeUtf8,
  fxModelBytes,
  inputBlock,
  instantiate,
  loopInput,
  readCString,
  renderBlock,
  type Ws,
} from "@zoon/app/audio/websim.ts";
import { enumParam, FX_MODELS, fxModelsFor, P, TRACK } from "@zoon/core/play/params.ts";
import { afterAll, describe, expect, it } from "vitest";
import { loadEngine } from "../../cli/src/engine/engine-dir.ts";
import { buildEngineForSim, runScenario } from "../../cli/src/engine/sim.ts";
import { paths } from "../../cli/src/engine/util.ts";
import { buildWasm } from "../../cli/src/engine/wasm.ts";

const hasWasm = spawnSync("make", ["-s", "-C", paths().sim, "wasm-check"]).status === 0;
const CLI = join(import.meta.dirname, "../../cli/src/cli.ts");
const work = mkdtempSync(join(tmpdir(), "zoon-lab-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const PRESET = [200, 120, 8, 90, 200, 50, 0, 0, 128, 0, 128, 200, 0, 0, 64, 0, 0, 0];
/** At 120 BPM a step is 5512.5 frames; events land on the first block boundary at or after their frame. */
const STEP = 5512.5;
const at = (step: number) => Math.ceil(Math.round(step * STEP) / BLOCK_FRAMES);
const SCENARIO = `tempo 120
steps 8
tail 3
track chord
preset ${PRESET.join(" ")}
note 0 C4 4 100
note 2 G4 4 90
param p1 30 3
param release 40 5
`;
type Ev = [block: number, f: (ws: ReturnType<typeof instantiate>) => void];
const EVENTS: Ev[] = [
  [at(0), (ws) => ws.ws_note(60, 100)],
  [at(2), (ws) => ws.ws_note(67, 90)],
  [at(3), (ws) => ws.ws_param(0, 30)],
  [at(4), (ws) => ws.ws_note(60, 0)],
  [at(5), (ws) => ws.ws_param(5, 40)],
  [at(6), (ws) => ws.ws_note(67, 0)],
];

/** The largest absolute value. */
function peak(a: Int32Array): number {
  let m = 0;
  for (const v of a) m = Math.max(m, Math.abs(v));
  return m;
}

/** The interleaved 32-bit samples of a WAV opzsim wrote. */
function wavData(path: string): Int32Array {
  const b = readFileSync(path);
  let o = 12;
  while (o < b.length - 8) {
    const id = b.toString("ascii", o, o + 4);
    const size = b.readUInt32LE(o + 4);
    if (id === "data") return new Int32Array(b.buffer.slice(b.byteOffset + o + 8, b.byteOffset + o + 8 + size));
    o += 8 + size + (size & 1);
  }
  throw new Error(`${path}: no data chunk`);
}

describe("the module's text", () => {
  it("decodes UTF-8 without TextDecoder, which an AudioWorklet lacks", () => {
    const text = "init: ok · 2 MB → FX2 ✓ 𝄞";
    const bytes = new TextEncoder().encode(text);
    const saved = globalThis.TextDecoder;
    // @ts-expect-error: the worklet's global scope
    delete globalThis.TextDecoder;
    try {
      expect(decodeUtf8(bytes)).toBe(text);
      expect(decodeUtf8(new Uint8Array([0x41, 0xc3]))).toBe("A\ufffd");
      expect(decodeUtf8(new Uint8Array([0x80, 0x42]))).toBe("\ufffdB");
    } finally {
      globalThis.TextDecoder = saved;
    }
  });
});

describe.skipIf(!hasWasm)("the WebAssembly build", () => {
  it("plays the same bits as opzsim", () => {
    const e = loadEngine(join(paths().templates, "synth"));
    const scn = join(work, "bits.scn");
    writeFileSync(scn, SCENARIO);
    const sim = runScenario(e, buildEngineForSim(e), scn, { out: join(work, "bits.wav") });
    expect(sim.exit, sim.log).toBe(0);
    const want = wavData(sim.wav);

    const wasm = buildWasm(e, join(work, "engine.wasm"));
    expect(wasm.ok, wasm.log).toBe(true);
    const ws = instantiate(readFileSync(wasm.wasm), { track: TRACK.chord, params: PRESET });
    const blocks = Math.floor(want.length / (2 * BLOCK_FRAMES));
    const got = new Int32Array(blocks * 2 * BLOCK_FRAMES);
    for (let b = 0; b < blocks; b++) {
      for (const [block, f] of EVENTS) if (block === b) f(ws);
      got.set(renderBlock(ws), b * 2 * BLOCK_FRAMES);
    }
    expect(ws.ws_errors(), readCString(ws, ws.ws_log())).toBe(0);
    let first = -1;
    for (let i = 0; i < got.length && first < 0; i++) if (got[i] !== want[i]) first = i;
    expect(first, `first difference at value ${first}`).toBe(-1);
    expect(peak(got.subarray(0, 44100))).toBeGreaterThan(0x01000000);
  }, 120_000);

  it("plays the same bits as opzsim through the OS chain", () => {
    const e = loadEngine(join(paths().templates, "synth"));
    // sends up, panned left, a quieter synth group: the delay, the reverb, the mixer and the master all in the path
    const preset = PRESET.map((v, i) => (i === 6 ? 200 : i === 7 ? 180 : i === 10 ? 60 : v));
    const scn = join(work, "chain.scn");
    writeFileSync(
      scn,
      SCENARIO.replace(PRESET.join(" "), preset.join(" ")).replace("tail 3", "tail 3\nchain on\nmixer synth 160"),
    );
    const sim = runScenario(e, buildEngineForSim(e), scn, { out: join(work, "chain.wav") });
    expect(sim.exit, sim.log).toBe(0);
    const want = wavData(sim.wav);

    const wasm = buildWasm(e, join(work, "chain.wasm"));
    expect(wasm.ok, wasm.log).toBe(true);
    const ws = instantiate(readFileSync(wasm.wasm), {
      track: TRACK.chord,
      params: preset,
      chain: { on: true, plugFlags: e.manifest.plug?.flags ?? 0, tempo: 120, mixer: [128, 160, 48, 128] },
    });
    const blocks = Math.floor(want.length / (2 * BLOCK_FRAMES));
    const got = new Int32Array(blocks * 2 * BLOCK_FRAMES);
    for (let b = 0; b < blocks; b++) {
      for (const [block, f] of EVENTS) if (block === b) f(ws);
      got.set(renderBlock(ws), b * 2 * BLOCK_FRAMES);
    }
    expect(ws.ws_errors(), readCString(ws, ws.ws_log())).toBe(0);
    let first = -1;
    for (let i = 0; i < got.length && first < 0; i++) if (got[i] !== want[i]) first = i;
    expect(first, `first difference at value ${first}`).toBe(-1);
    // half a second after the last note off (step 6, 3 s), the release, the delay and the reverb still sound
    expect(peak(got.subarray(2 * 3.5 * 44100, 2 * 4 * 44100))).toBeGreaterThan(0x00100000);
  }, 120_000);

  it("plays the page's sample as opzsim plays `sample file`", () => {
    const e = loadEngine(join(paths().testEngines, "sample_probe"));
    const sample = Int16Array.from({ length: 13230 }, (_, i) =>
      Math.round(20000 * (1 - i / 13230) * Math.sin((2 * Math.PI * 330 * i) / 44100)),
    );
    const wav = Buffer.alloc(44 + 2 * sample.length);
    wav.write("RIFF", 0);
    wav.writeUInt32LE(36 + 2 * sample.length, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(44100, 24);
    wav.writeUInt32LE(88200, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(2 * sample.length, 40);
    Buffer.from(sample.buffer).copy(wav, 44);
    writeFileSync(join(work, "voice.wav"), wav);
    const preset = PRESET.map((v, i) => (i === 0 ? 0 : v));
    const scn = join(work, "sample.scn");
    writeFileSync(
      scn,
      `tempo 120\nsteps 8\ntail 1\nallow p1 p2\nsample file voice.wav\ntrack lead\npreset ${preset.join(" ")}\nnote 0 C4 1 127\nnote 2 G4 1 100\n`,
    );
    const sim = runScenario(e, buildEngineForSim(e), scn, { out: join(work, "sample.wav") });
    expect(sim.exit, sim.log).toBe(0);
    const want = wavData(sim.wav);

    const wasm = buildWasm(e, join(work, "sample.wasm"));
    expect(wasm.ok, wasm.log).toBe(true);
    const bytes = readFileSync(wasm.wasm);
    const ws = instantiate(bytes, { track: TRACK.lead, params: preset, sample });
    expect(ws.ws_sample_frames!()).toBe(sample.length);
    const events: Ev[] = [
      [at(0), (w) => w.ws_note(60, 127)],
      [at(1), (w) => w.ws_note(60, 0)],
      [at(2), (w) => w.ws_note(67, 100)],
      [at(3), (w) => w.ws_note(67, 0)],
    ];
    const blocks = Math.floor(want.length / (2 * BLOCK_FRAMES));
    const got = new Int32Array(blocks * 2 * BLOCK_FRAMES);
    for (let b = 0; b < blocks; b++) {
      for (const [block, f] of events) if (block === b) f(ws);
      got.set(renderBlock(ws), b * 2 * BLOCK_FRAMES);
    }
    expect(ws.ws_errors(), readCString(ws, ws.ws_log())).toBe(0);
    let first = -1;
    for (let i = 0; i < got.length && first < 0; i++) if (got[i] !== want[i]) first = i;
    expect(first, `first difference at value ${first}`).toBe(-1);
    expect(peak(got.subarray(0, 2 * 4410))).toBeGreaterThan(0x01000000);

    // no sample: the probe's fixed 125 Hz no-pack tone, ~40 crossings in a third of a second
    const bare = instantiate(bytes, { track: TRACK.lead, params: preset });
    expect(bare.ws_sample_frames!()).toBe(0);
    bare.ws_note(60, 127);
    const left: number[] = [];
    for (let b = 0; b < 230; b++) left.push(...renderBlock(bare).filter((_, i) => i % 2 === 0));
    let rises = 0;
    for (let i = 1; i < left.length; i++) if (left[i - 1]! < 0 && left[i]! >= 0) rises++;
    expect(rises).toBeGreaterThanOrEqual(38);
    expect(rises).toBeLessThanOrEqual(43);
  }, 120_000);

  it("panics to silence: no voice, no delay or fdn reverb tail", () => {
    const e = loadEngine(join(paths().templates, "synth"));
    const wasm = buildWasm(e, join(work, "panic.wasm"));
    expect(wasm.ok, wasm.log).toBe(true);
    const sends = PRESET.map((v, i) => (i === 6 || i === 7 ? 255 : i === 5 ? 200 : v));
    const ws = instantiate(readFileSync(wasm.wasm), {
      track: TRACK.lead,
      params: sends,
      chain: { on: true, tempo: 120 },
    });
    ws.ws_note(60, 127);
    for (let b = 0; b < 400; b++) renderBlock(ws);
    ws.ws_note(60, 0);
    for (let b = 0; b < 20; b++) renderBlock(ws);
    expect(peak(renderBlock(ws))).toBeGreaterThan(0);
    ws.ws_panic!();
    expect(peak(renderBlock(ws))).toBe(0);
    expect(ws.ws_voices_active()).toBe(0);
    expect(peak(renderBlock(ws))).toBe(0);
    expect((ws as unknown as Record<string, unknown>).ws_fx2_model).toBeUndefined();
  }, 120_000);

  it("reports the words the engine got: saw (single) on level restarts at every note, not on a legato one", () => {
    const e = loadEngine(join(paths().templates, "synth"));
    const wasm = buildWasm(e, join(work, "lfo.wasm"));
    expect(wasm.ok, wasm.log).toBe(true);
    // level 40, a long release, the LFO on level: depth up, a free ~1.1 s cycle, saw (single)
    const set: Record<number, number> = { 5: 220, 11: 40, 13: 255, 14: 168, 15: 240, 16: 234 };
    const ws = instantiate(readFileSync(wasm.wasm), {
      track: TRACK.lead,
      params: PRESET.map((v, i) => set[i] ?? v),
    });
    const level = () => ws.ws_engine_word(TRACK.lead, P.level) >>> 0;
    const style = enumParam(P.noteStyle)!;
    const run = (blocks: number) => {
      for (let b = 0; b < blocks; b++) renderBlock(ws);
    };
    run(1000);
    const knob = ws.ws_param_word(TRACK.lead, P.level) >>> 0;
    expect(level()).toBe(knob);
    for (const mode of [0, 1]) {
      ws.ws_param(P.noteStyle, style.byte(mode));
      // short presses, a fifth of the ramp apart, voices stolen in their release: every one restarts it (when its
      // note starts: after a stolen voice's fade, a few blocks later)
      for (let k = 0; k < 6; k++) {
        ws.ws_note(60 + k, 100);
        let top = 0;
        for (let b = 0; b < 8; b++) {
          run(1);
          top = Math.max(top, level());
        }
        expect(top, `${style.options[mode]} press ${k}`).toBeGreaterThan(0.9 * 2 ** 31);
        ws.ws_note(60 + k, 0);
        run(156);
        expect(level()).toBeLessThan(top);
        expect(level()).toBeGreaterThan(knob);
      }
      run(1000);
      expect(level()).toBe(knob);
    }
    // legato: a second key while the first is held glides on, the ramp goes on falling
    ws.ws_param(P.noteStyle, style.byte(2));
    ws.ws_note(60, 100);
    run(300);
    const before = level();
    ws.ws_note(64, 100);
    run(2);
    expect(level()).toBeLessThan(before);
  }, 120_000);

  it("reads a block after a call that grew the memory (no detached buffer)", () => {
    const e = loadEngine(join(paths().templates, "synth"));
    const wasm = buildWasm(e, join(work, "grow.wasm"));
    expect(wasm.ok, wasm.log).toBe(true);
    const bytes = readFileSync(wasm.wasm);
    const ws = instantiate(bytes, { track: TRACK.lead, params: PRESET });
    const twin = instantiate(bytes, { track: TRACK.lead, params: PRESET });
    // the same module, its block call growing the memory as a malloc inside it would
    const growing: Ws = {
      ...ws,
      ws_block: () => {
        const ptr = ws.ws_block();
        ws.memory.grow(1);
        return ptr;
      },
    };
    // the old way read memory.buffer before the call: that buffer is detached by the time the view is made
    expect(() => new Int32Array(ws.memory.buffer, growing.ws_block(), 2 * BLOCK_FRAMES)).toThrow(TypeError);
    twin.ws_block();
    for (const w of [ws, twin]) w.ws_note(60, 100);
    for (let b = 0; b < 40; b++) {
      const before = ws.memory.buffer.byteLength;
      const got = renderBlock(growing);
      expect(ws.memory.buffer.byteLength).toBeGreaterThan(before);
      expect([...got]).toEqual([...renderBlock(twin)]);
    }
    expect(peak(renderBlock(ws))).toBeGreaterThan(0);

    const fx = loadEngine(join(paths().templates, "fx"));
    const fxWasm = buildWasm(fx, join(work, "grow-fx.wasm"));
    expect(fxWasm.ok, fxWasm.log).toBe(true);
    const fxWs = instantiate(readFileSync(fxWasm.wasm), { track: TRACK.fx1, params: PRESET });
    const input = inputBlock({
      ...fxWs,
      ws_input: () => {
        const ptr = fxWs.ws_input();
        fxWs.memory.grow(1);
        return ptr;
      },
    });
    input.fill(0x10000000);
    expect(inputBlock(fxWs)[0]).toBe(0x10000000);
  }, 120_000);

  it("keeps no note log: thousands of notes leave the memory as it was", () => {
    const e = loadEngine(join(paths().templates, "synth"));
    const wasm = buildWasm(e, join(work, "notes.wasm"));
    expect(wasm.ok, wasm.log).toBe(true);
    const ws = instantiate(readFileSync(wasm.wasm), { track: TRACK.lead, params: PRESET });
    for (let b = 0; b < 8; b++) renderBlock(ws);
    const size = ws.memory.buffer.byteLength;
    for (let n = 0; n < 40_000; n++) {
      ws.ws_note(48 + (n % 24), 100);
      renderBlock(ws);
      ws.ws_note(48 + (n % 24), 0);
    }
    expect(ws.memory.buffer.byteLength).toBe(size);
  }, 120_000);

  it("offers FX1 and FX2 the effects the page lists, with the page's bytes", () => {
    const e = loadEngine(join(paths().templates, "synth"));
    const wasm = buildWasm(e, join(work, "models.wasm"));
    expect(wasm.ok, wasm.log).toBe(true);
    const ws = instantiate(readFileSync(wasm.wasm), {
      track: TRACK.lead,
      params: PRESET,
      chain: { on: true, fxModels: [99, 13] },
    });
    for (const m of FX_MODELS) {
      expect(fxModelBytes(ws, m.plug), m.name).toEqual([...m.bytes]);
      for (const track of [TRACK.fx1, TRACK.fx2]) {
        const offered = fxModelsFor(track).includes(m);
        expect(ws.ws_fx_model(track, m.plug), `${m.name} on ${track}`).toBe(offered ? 0 : -1);
      }
    }
    expect(fxModelBytes(ws, 1)).toBeNull();
  }, 120_000);

  it("runs zoon effects on FX1 and FX2 beside the engine under test, the pool capped by track", () => {
    const synth = loadEngine(join(paths().templates, "synth"));
    const rebound = loadEngine(join(paths().engines, "rebound"));
    const both = buildWasm(synth, join(work, "synth+fx.wasm"), { fx1: rebound, fx2: rebound });
    expect(both.ok, both.log).toBe(true);
    const preset = JSON.parse(readFileSync(join(rebound.dir, "presets.json"), "utf8"))[0].values as number[];
    const lead = PRESET.map((v, i) => (i === P.fx1 || i === P.fx2 ? 255 : v));
    /* the lead sends to FX2 only: what follows the note is FX2's tail, rebound's echoes or the fdn reverb's */
    const tail = (fxEngines: [number | null, number | null]) => {
      const ws = instantiate(readFileSync(both.wasm), {
        track: TRACK.lead,
        params: lead.map((v, i) => (i === P.fx1 ? 0 : v)),
        tracks: { [TRACK.fx1]: preset, [TRACK.fx2]: preset },
        chain: { on: true, tempo: 120, fxModels: [34, 43], fxEngines },
      });
      ws.ws_note(60, 100);
      for (let b = 0; b < 40; b++) renderBlock(ws);
      ws.ws_note(60, 0);
      const out: number[] = [];
      for (let b = 0; b < 600; b++) out.push(peak(renderBlock(ws)));
      expect(ws.ws_errors(), readCString(ws, ws.ws_log())).toBe(0);
      return { ws, out };
    };
    const echoes = tail([0x20, 0x20]);
    expect(echoes.ws.ws_fx_engine_mem!(TRACK.fx1)).toBe(0x200000);
    expect(echoes.ws.ws_fx_engine_mem!(TRACK.fx2)).toBe(0x200000);
    expect(Math.max(...echoes.out.slice(300))).toBeGreaterThan(0x00100000);
    const reverb = tail([null, null]);
    expect(reverb.ws.ws_fx_engine_mem!(TRACK.fx2)).toBe(-1);
    expect(echoes.out).not.toEqual(reverb.out);
    // the model back: the same as never leaving it
    const ws = echoes.ws;
    expect(ws.ws_fx_model(TRACK.fx2, 43)).toBe(0);
    expect(ws.ws_fx_engine_mem!(TRACK.fx2)).toBe(-1);
    expect(ws.ws_fx_engine!(TRACK.tape, 0)).toBe(-2);

    // a module without one linked refuses it: the page falls back to the model
    const alone = buildWasm(synth, join(work, "synth-alone.wasm"));
    const plain = instantiate(readFileSync(alone.wasm), {
      track: TRACK.lead,
      params: lead,
      chain: { on: true, fxModels: [34, 43], fxEngines: [0x20, null] },
    });
    expect(plain.ws_fx_engine!(TRACK.fx1, 0x20)).toBe(-1);
    expect(plain.ws_fx_engine_mem!(TRACK.fx1)).toBe(-1);
  }, 180_000);

  it("plays a source synth into an effect under test, and the loop in the lead's place", () => {
    const fx = loadEngine(join(paths().templates, "fx"));
    const synth = loadEngine(join(paths().templates, "synth"));
    const both = buildWasm(fx, join(work, "fx+synth.wasm"), { source: synth });
    expect(both.ok, both.log).toBe(true);
    const lead = PRESET.map((v, i) => (i === P.fx1 ? 255 : v));
    const ws = instantiate(readFileSync(both.wasm), {
      track: TRACK.fx1,
      params: PRESET,
      source: { track: TRACK.lead, params: lead },
      tracks: { [TRACK.lead]: lead },
      chain: { on: true, tempo: 120 },
    });
    expect(ws.ws_source_track()).toBe(TRACK.lead);
    for (let b = 0; b < 20; b++) expect(peak(renderBlock(ws))).toBe(0);
    ws.ws_note(60, 100);
    let heard = 0;
    for (let b = 0; b < 400; b++) heard = Math.max(heard, peak(renderBlock(ws)));
    expect(heard).toBeGreaterThan(0x01000000);

    // the effect alone: no source, the loop fed through ws_loop_input
    const alone = buildWasm(fx, join(work, "fx.wasm"));
    expect(alone.ok, alone.log).toBe(true);
    const ws2 = instantiate(readFileSync(alone.wasm), {
      track: TRACK.fx1,
      params: PRESET,
      tracks: { [TRACK.lead]: lead },
      chain: { on: true, tempo: 120 },
    });
    expect(ws2.ws_source_track()).toBe(-1);
    for (let b = 0; b < 20; b++) expect(peak(renderBlock(ws2))).toBe(0);
    const groove = new GrooveLoop(120);
    let loud = 0;
    for (let b = 0; b < 400; b++) {
      groove.fill(loopInput(ws2));
      loud = Math.max(loud, peak(renderBlock(ws2)));
    }
    expect(loud).toBeGreaterThan(0x01000000);
  }, 180_000);

  it("plays the tape's step grid into an effect on tape while the sequencer runs", () => {
    const e = loadEngine(join(paths().engines, "gater"));
    const wasm = buildWasm(e, join(work, "gater.wasm"));
    expect(wasm.ok, wasm.log).toBe(true);
    const steps = Array.from({ length: 16 }, (_, i) => (i === 2 ? 64 : -1)); // E4 (silence) on step 3 only
    const ws = instantiate(readFileSync(wasm.wasm), {
      track: TRACK.tape,
      params: [128, 128, 0, 127, 127, 127, 0, 0, 127, 0, 128, 255, 0, 0, 127, 255, 255, 0], // hard edges, pass mode
      chain: { on: true, tempo: 120, playing: true },
      tapeSteps: steps,
    });
    // each step's median block: the loop's sine plays as the lead (marked for tape); the tracks pass, but step 3 is
    // cut (its edges, a block or two, aside)
    const blocks: number[][] = Array.from({ length: 16 }, () => []);
    let ph = 0;
    for (let b = 0; b < Math.ceil((32 * STEP) / BLOCK_FRAMES); b++) {
      const inp = loopInput(ws);
      for (let i = 0; i < BLOCK_FRAMES; i++) {
        const v = Math.round(Math.sin(ph) * 0.3 * 2 ** 31);
        ph += (2 * Math.PI * 220) / 44100;
        inp[2 * i] = v;
        inp[2 * i + 1] = v;
      }
      const p = peak(renderBlock(ws));
      const step = ws.ws_seq_step!(); // the step that block played
      if (b * BLOCK_FRAMES > 16 * STEP && step >= 0) blocks[step]!.push(p);
    }
    const median = blocks.map((ps) => ps.sort((x, y) => x - y)[ps.length >> 1]!);
    for (const [i, p] of median.entries()) {
      if (i === 2) expect(p, `step ${i + 1}`).toBeLessThan(median[0]! / 100);
      else expect(p, `step ${i + 1}`).toBeGreaterThan(0x08000000);
    }
    ws.ws_transport!(0);
    expect(ws.ws_seq_step!()).toBe(-1);
  }, 120_000);

  it("reads its tweaks live", () => {
    const e = loadEngine(join(paths().templates, "fx"));
    const wasm = buildWasm(e, join(work, "fx.wasm"));
    expect(wasm.ok, wasm.log).toBe(true);
    const ws = instantiate(readFileSync(wasm.wasm), { track: TRACK.fx1, params: PRESET, tweaks: [] });
    expect(ws.ws_is_fx()).toBe(1);
    expect(ws.ws_tweak_count()).toBe(0);
    ws.ws_tweak(3, 42);
    expect(ws.ws_tweak_get(3)).toBe(42);
    ws.ws_track_param(TRACK.fx2, 11, 77);
    renderBlock(ws);
    expect(ws.ws_param_word(TRACK.fx2, 11)).toBeGreaterThan(0);
  }, 120_000);

  it("extends Overdone's live boost from +30 to +72 dB without wrapping", () => {
    const e = loadEngine(join(paths().engines, "overdone"));
    const wasm = buildWasm(e, join(work, "overdone.wasm"));
    expect(wasm.ok, wasm.log).toBe(true);
    const tweaks = e.manifest.tweaks!;
    const ws = instantiate(readFileSync(wasm.wasm), {
      track: TRACK.master,
      params: [255, 0, ...PRESET.slice(2)],
      tweaks: tweaks.map((t) => t.default),
    });
    const period = 441;
    /** What of the output, once the level settles, is not a 100 Hz sinusoid (dB): a wrap would break it up. */
    const residue = (boost: number) => {
      ws.ws_tweak(
        tweaks.findIndex((t) => t.name === "boost_range"),
        boost,
      );
      const out: number[] = [];
      for (let b = 0; b < 1400; b++) {
        const input = inputBlock(ws);
        for (let i = 0; i < BLOCK_FRAMES; i++) {
          const sample = Math.round(65_536 * Math.sin(((b * BLOCK_FRAMES + i) * 2 * Math.PI) / period));
          input[2 * i] = input[2 * i + 1] = sample;
        }
        const block = renderBlock(ws);
        if (b >= 1400 - (5 * period) / BLOCK_FRAMES) for (let i = 0; i < BLOCK_FRAMES; i++) out.push(block[2 * i]!);
      }
      const n = Math.floor(out.length / period) * period;
      let c = 0;
      let s = 0;
      let total = 0;
      for (let i = 0; i < n; i++) {
        const w = (2 * Math.PI * i) / period;
        c += out[i]! * Math.cos(w);
        s += out[i]! * Math.sin(w);
        total += out[i]! ** 2;
      }
      const tone = (2 * (c * c + s * s)) / n;
      return 10 * Math.log10(Math.max(total - tone, 1e-9) / total);
    };
    // The test tone (-90 dBFS) stays below the clipper's knee even at the most boost: a sinusoid either way.
    expect(residue(300)).toBeLessThan(-40);
    expect(residue(720)).toBeLessThan(-40);
    expect(ws.ws_errors(), readCString(ws, ws.ws_log())).toBe(0);
  }, 120_000);

  it("keeps Overdone's auto level within Loudness of the dry mix", () => {
    const e = loadEngine(join(paths().engines, "overdone"));
    const wasm = buildWasm(e, join(work, "overdone-level.wasm"));
    expect(wasm.ok, wasm.log).toBe(true);
    const module = new WebAssembly.Module(readFileSync(wasm.wasm));
    /** RMS of the output over the input, in dB, for a band of noise at -20 dBFS, after the level settles. */
    const gain = (tweaks: Record<string, number>) => {
      const ws = instantiate(module, {
        track: TRACK.master,
        params: [255, 0, ...PRESET.slice(2)],
        tweaks: e.manifest.tweaks!.map((t) => tweaks[t.name] ?? t.default),
      });
      let seed = 3;
      let low = 0;
      let dry = 0;
      let wet = 0;
      for (let b = 0; b < 2000; b++) {
        const input = inputBlock(ws);
        for (let i = 0; i < BLOCK_FRAMES; i++) {
          seed = (seed * 1103515245 + 12345) >>> 0;
          low += ((seed / 2 ** 32 - 0.5) * 0x30000000 - low) * 0.05; // about 350 Hz and down
          input[2 * i] = input[2 * i + 1] = Math.round(low);
        }
        const sent = input.reduce((sum, v) => sum + v * v, 0);
        const output = renderBlock(ws);
        if (b < 1000) continue;
        dry += sent;
        wet += output.reduce((sum, v) => sum + v * v, 0);
      }
      expect(ws.ws_errors(), readCString(ws, ws.ws_log())).toBe(0);
      return 10 * Math.log10(wet / dry);
    };
    const auto = gain({ boost_range: 720, loudness: 30 });
    const none = gain({ boost_range: 720, loudness: 0 });
    expect(none).toBeLessThan(auto - 2);
    // The detector weighs highs up and lows down, so on low noise the plain RMS reads a little above Loudness.
    expect(auto).toBeLessThan(6);
  }, 120_000);

  describe("Grains", () => {
    // Pinned to the committed defaults so the Lab's saved defaults in plug.json don't move what these measure.
    const BASE: Record<string, number> = {
      grain_time: 46,
      sync: 0,
      delay: 3918,
      alternate: 1306,
      scatter: 0,
      stereo: 0,
      feedback: 0,
      macro: 0,
      ready: 0,
      mix: 79,
      level: 0,
    };
    let built: { e: ReturnType<typeof loadEngine>; module: WebAssembly.Module } | undefined;
    const grains = () => {
      if (!built) {
        const e = loadEngine(join(paths().inactiveEngines, "grains"));
        const wasm = buildWasm(e, join(work, "grains.wasm"));
        expect(wasm.ok, wasm.log).toBe(true);
        built = { e, module: new WebAssembly.Module(readFileSync(wasm.wasm)) };
      }
      return built;
    };
    const start = (p1: number, tweaks: Record<string, number> = {}) => {
      const { e, module } = grains();
      expect(Object.keys(BASE).sort()).toEqual(e.manifest.tweaks!.map((t) => t.name).sort());
      return instantiate(module, {
        track: TRACK.master,
        params: [p1, 0, ...PRESET.slice(2)],
        tweaks: e.manifest.tweaks!.map((t) => tweaks[t.name] ?? BASE[t.name]!),
      });
    };
    const set = (ws: Ws, name: string, value: number) => {
      ws.ws_tweak(
        grains().e.manifest.tweaks!.findIndex((d) => d.name === name),
        value,
      );
    };
    const tone = (frame: number) => {
      const input = new Int32Array(2 * BLOCK_FRAMES);
      for (let i = 0; i < BLOCK_FRAMES; i++) {
        input[2 * i] = input[2 * i + 1] = Math.round(0x08000000 * Math.sin((2 * Math.PI * (frame + i)) / 113));
      }
      return input;
    };
    const play = (ws: Ws, input: Int32Array) => {
      inputBlock(ws).set(input);
      return renderBlock(ws).slice();
    };
    /**
     * Grain starts, in frames. The input is a ramp, so the grains replay it at their lags: input minus output moves
     * toward the lag of the grain fading in and turns back at each new grain.
     */
    const swaps = (ws: Ws, blocks: number) => {
      const times: number[] = [];
      let last = Number.NaN;
      let direction = 0;
      for (let b = 0; b < blocks; b++) {
        const input = new Int32Array(2 * BLOCK_FRAMES);
        for (let i = 0; i < BLOCK_FRAMES; i++)
          input[2 * i] = input[2 * i + 1] = (((b * BLOCK_FRAMES + i) % 32768) - 16384) * 65536;
        const output = play(ws, input);
        for (let i = 0; i < BLOCK_FRAMES; i++) {
          const n = b * BLOCK_FRAMES + i;
          // Skip where the ramp wrapped within the longest lag, and the start.
          if (b < 300 || n % 32768 < 2400) {
            last = Number.NaN;
            direction = 0;
            continue;
          }
          const d = (input[2 * i]! - output[2 * i]!) / 65536;
          // Ignore rounding where the crossfade didn't step this frame (a step moves d by about 0.3).
          const change = Math.abs(d - last) > 0.01 ? Math.sign(d - last) : 0;
          if (change && direction && change !== direction) times.push(n - 1);
          if (change) direction = change;
          last = d;
        }
      }
      return times;
    };
    const median = (values: number[]) => values.slice().sort((a, b) => a - b)[values.length >> 1]!;
    const intervals = (times: number[]) => times.slice(1).map((t, i) => t - times[i]!);

    it("keeps following the live mix at full P1, with no hold", () => {
      const ws = start(255);
      const run = (blocks: number, sample: number) => {
        let last = 0;
        for (let b = 0; b < blocks; b++) {
          inputBlock(ws).fill(sample);
          last = peak(renderBlock(ws));
        }
        return last;
      };
      expect(run(512, 0x08000000)).toBeGreaterThan(0);
      // The longest lag is 52 ms (36 blocks) and a grain 46 ms, so 100 blocks after the input stops is silent.
      expect(run(100, 0)).toBe(0);
      expect(ws.ws_errors(), readCString(ws, ws.ws_log())).toBe(0);
    }, 120_000);

    it("retunes every tweak live, without reloading", () => {
      for (const [name, value] of [
        ["grain_time", 12],
        ["sync", 2],
        ["delay", 2000],
        ["alternate", 0],
        ["scatter", 2000],
        ["stereo", 500],
        ["feedback", 50],
        ["macro", 100],
        ["mix", 30],
      ] as const) {
        const [reference, tuned] = [start(200), start(200)];
        let frame = 0;
        for (let b = 0; b < 100; b++, frame += BLOCK_FRAMES) for (const ws of [reference, tuned]) play(ws, tone(frame));
        set(tuned, name, value);
        let changed = false;
        for (let b = 0; b < 100; b++, frame += BLOCK_FRAMES) {
          const [a, c] = [reference, tuned].map((ws) => play(ws, tone(frame)));
          changed ||= a!.some((v, i) => v !== c![i]);
        }
        expect(changed, name).toBe(true);
      }

      const dry = start(200);
      let frame = 0;
      for (let b = 0; b < 100; b++, frame += BLOCK_FRAMES) play(dry, tone(frame));
      set(dry, "mix", 0);
      for (let b = 0; b < 120; b++, frame += BLOCK_FRAMES) play(dry, tone(frame));
      const input = tone(frame);
      expect(play(dry, input)).toEqual(input);

      // A mono input comes out wider with Stereo, and Feedback keeps grains sounding after the input stops.
      const wide = start(255, { stereo: 1000 });
      for (let b = 0, f = 0; b < 200; b++, f += BLOCK_FRAMES) play(wide, tone(f));
      const out = play(wide, tone(200 * BLOCK_FRAMES));
      expect(out.some((v, i) => i % 2 === 0 && v !== out[i + 1])).toBe(true);
      const tail = (feedback: number) => {
        const ws = start(255, { feedback });
        for (let b = 0, f = 0; b < 200; b++, f += BLOCK_FRAMES) play(ws, tone(f));
        let last = 0;
        for (let b = 0; b < 100; b++) last = peak(play(ws, new Int32Array(2 * BLOCK_FRAMES)));
        return last;
      };
      expect(tail(0)).toBe(0);
      expect(tail(90)).toBeGreaterThan(0);
      for (const ws of [dry, wide]) expect(ws.ws_errors(), readCString(ws, ws.ws_log())).toBe(0);
    }, 120_000);

    it("lets P1 lengthen the grains through Macro, and leaves full P1 as it was", () => {
      const full = [start(255, { mix: 100 }), start(255, { mix: 100, macro: 100 })];
      for (let b = 0, f = 0; b < 400; b++, f += BLOCK_FRAMES) {
        const [a, c] = full.map((ws) => play(ws, tone(f)));
        expect(c).toEqual(a);
      }
      // Grain Time 46 ms is a 1014-frame hop; at P1 128, Macro 100 % takes it about halfway to 60 ms (1323).
      expect(median(intervals(swaps(start(128, { mix: 100 }), 1500)))).toBe(1014);
      const halfway = median(intervals(swaps(start(128, { mix: 100, macro: 100 }), 1500)));
      expect(halfway).toBeGreaterThan(1160);
      expect(halfway).toBeLessThan(1175);
    }, 120_000);

    it("joins sooner with Ready on the longest lag", () => {
      const joins = (ready: number) => {
        const ws = start(255, { ready });
        for (let b = 0, f = 0; b < 200; b++, f += BLOCK_FRAMES) {
          const input = tone(f);
          if (play(ws, input).some((v, i) => v !== input[i])) return b;
        }
        return -1;
      };
      // 4094 frames (64 blocks) for the whole buffer, 2306 (37) for the 52 ms lag.
      expect(joins(0)).toBe(64);
      expect(joins(1)).toBe(37);
    }, 120_000);

    it("syncs grains to the tempo, on the tick grid while playing", () => {
      const synced = (bpm: number, playing: boolean) => {
        const ws = start(255, { mix: 100, sync: 2 });
        ws.ws_tempo(bpm);
        ws.ws_transport!(playing ? 1 : 0);
        return swaps(ws, 2500);
      };
      // A 1/32 grain starts every 1/64: 2,646,000 / (BPM x 16) frames.
      expect(median(intervals(synced(120, false)))).toBe(1378);
      expect(median(intervals(synced(90, false)))).toBe(1837);
      const exact = 2646000 / (120 * 16);
      for (const t of synced(120, true).filter((t) => t > 44100)) {
        const late = t - Math.round(t / exact) * exact;
        expect(late, `grain at frame ${t}`).toBeGreaterThan(-16);
        expect(late, `grain at frame ${t}`).toBeLessThan(136);
      }
    }, 120_000);

    it("keeps the dry mix loudness with Level on auto", () => {
      /** RMS of the output over the input, in dB, for noise, after the level settles. */
      const gain = (level: number) => {
        const ws = start(255, { mix: 100, level });
        let seed = 5;
        let dry = 0;
        let wet = 0;
        for (let b = 0; b < 1500; b++) {
          const input = inputBlock(ws);
          for (let i = 0; i < input.length; i++) {
            seed = (seed * 1103515245 + 12345) >>> 0;
            input[i] = (seed | 0) >> 3;
          }
          const sent = input.reduce((sum, v) => sum + v * v, 0);
          const output = renderBlock(ws);
          if (b < 1000) continue;
          dry += sent;
          wet += output.reduce((sum, v) => sum + v * v, 0);
        }
        expect(ws.ws_errors(), readCString(ws, ws.ws_log())).toBe(0);
        return 10 * Math.log10(wet / dry);
      };
      // Crossfading two unrelated grains loses about 1.8 dB of noise power; auto brings it back.
      expect(gain(0)).toBeLessThan(-1);
      expect(Math.abs(gain(1))).toBeLessThan(0.5);
    }, 120_000);

    it("stays inside its buffer with every tweak at its extremes", () => {
      for (const sync of [0, 1, 3]) {
        const ws = start(255, {
          grain_time: 12,
          sync,
          delay: 8000,
          alternate: 4000,
          scatter: 4000,
          stereo: 2000,
          feedback: 90,
          macro: 100,
          ready: 1,
          mix: 100,
        });
        let seed = 7;
        for (let b = 0; b < 1500; b++) {
          if (b % 300 === 0) ws.ws_param(P.p1, b % 600 ? 40 : 255);
          const input = inputBlock(ws);
          for (let i = 0; i < input.length; i++) {
            seed = (seed * 1103515245 + 12345) >>> 0;
            input[i] = (seed | 0) >> 2;
          }
          renderBlock(ws);
        }
        expect(ws.ws_errors(), readCString(ws, ws.ws_log())).toBe(0);
      }
    }, 120_000);
  });

  it("stages Vinyl's Wear without bleed at bytes 128 and 192", () => {
    const e = loadEngine(join(paths().engines, "vinyl"));
    const wasm = buildWasm(e, join(work, "vinyl.wasm"));
    expect(wasm.ok, wasm.log).toBe(true);
    const module = new WebAssembly.Module(readFileSync(wasm.wasm));
    // Every stage off (the top as open as it goes), manual makeup: auto would level the stages this test measures.
    const off: Record<string, number> = {
      compression: 0,
      top: 16000,
      mono: 0,
      wow: 0,
      flutter: 0,
      crackle: 0,
      density: 0,
      makeup_mode: 0,
    };
    const on: Record<string, number> = { compression: 100, top: 2000, wow: 100, flutter: 100 };
    const start = (wear: number, tweaks: Record<string, number>) =>
      instantiate(module, {
        track: TRACK.master,
        params: [wear, 0, ...PRESET.slice(2)],
        tweaks: e.manifest.tweaks?.map((t) => tweaks[t.name] ?? off[t.name] ?? t.default),
      });
    const tone = (wear: number, tweak: string | null, period: number, frames = BLOCK_FRAMES, value?: number) => {
      const ws = start(wear, tweak ? { [tweak]: value ?? on[tweak]! } : {});
      const next = (b: number) => {
        const input = inputBlock(ws);
        for (let i = 0; i < BLOCK_FRAMES; i++) {
          const sample = Math.round(0x20000000 * Math.cos((2 * Math.PI * (b * BLOCK_FRAMES + i)) / period));
          input[2 * i] = input[2 * i + 1] = sample;
        }
        return renderBlock(ws);
      };
      for (let b = 0; b < 132; b++) next(b);
      const audio = new Int32Array(2 * frames);
      for (let b = 0; b * BLOCK_FRAMES < frames; b++) {
        const offset = 2 * b * BLOCK_FRAMES;
        audio.set(next(132 + b).subarray(0, audio.length - offset), offset);
      }
      return audio;
    };
    for (const tweak of ["compression", "top"]) {
      const full = tone(128, tweak, 2);
      const mid = peak(tone(64, tweak, 2));
      expect(mid, tweak).toBeLessThan(peak(tone(0, tweak, 2)));
      expect(peak(full), tweak).toBeLessThan(mid);
      for (const wear of [129, 192, 193, 255]) expect(tone(wear, tweak, 2), tweak).toEqual(full);
    }

    // At Wear 128 the top is a one-pole low-pass at its cutoff: against the most open one, its response.
    const power = (audio: Int32Array) => audio.reduce((sum, v) => sum + v * v, 0);
    const onePole = (cutoff: number, hz: number) => {
      const k = 1 - Math.exp((-2 * Math.PI * cutoff) / 44100);
      const w = (2 * Math.PI * hz) / 44100;
      return (k * k) / (1 - 2 * (1 - k) * Math.cos(w) + (1 - k) ** 2);
    };
    for (const hz of [4000, 6000, 8000, 12000]) {
      // A 10 ms window has a whole number of cycles at these frequencies.
      const open = power(tone(128, null, 44100 / hz, 441));
      const wet = power(tone(128, "top", 44100 / hz, 441, 6000));
      const db = 10 * Math.log10(onePole(6000, hz) / onePole(16000, hz));
      expect(10 * Math.log10(wet / open), `${hz} Hz`).toBeCloseTo(db, 1);
    }

    const dry = tone(128, null, 1024);
    for (const tweak of ["wow", "flutter"]) {
      expect(tone(128, tweak, 1024), tweak).toEqual(dry);
      const difference = (wear: number) =>
        tone(wear, tweak, 1024).reduce((max, v, i) => Math.max(max, Math.abs(v - dry[i]!)), 0);
      const first = difference(129);
      const mid = difference(160);
      expect(first, tweak).toBeGreaterThan(0);
      expect(mid, tweak).toBeGreaterThan(first);
      expect(difference(192), tweak).toBeGreaterThan(mid);
      const full = tone(192, tweak, 1024);
      for (const wear of [193, 255]) expect(tone(wear, tweak, 1024), tweak).toEqual(full);
    }

    const dustPeak = (wear: number) => {
      const ws = start(wear, { crackle: 100, density: 100 });
      let max = 0;
      for (let b = 0; b < 4096; b++) max = Math.max(max, peak(renderBlock(ws)));
      return max;
    };
    expect(dustPeak(192)).toBe(0);
    const firstCrackle = dustPeak(193);
    const midCrackle = dustPeak(224);
    expect(firstCrackle).toBeGreaterThan(0);
    expect(midCrackle).toBeGreaterThan(firstCrackle);
    expect(dustPeak(255)).toBeGreaterThan(midCrackle);
  }, 120_000);

  it("adjusts Vinyl's squash live", () => {
    const e = loadEngine(join(paths().engines, "vinyl"));
    const wasm = buildWasm(e, join(work, "vinyl-comp.wasm"));
    expect(wasm.ok, wasm.log).toBe(true);
    const tweaks: Record<string, number> = { compression: 100, top: 16000, mono: 0, makeup_mode: 0, makeup: 0 };
    const ws = instantiate(readFileSync(wasm.wasm), {
      track: TRACK.master,
      params: [128, 0, ...PRESET.slice(2)],
      tweaks: e.manifest.tweaks?.map((t) => tweaks[t.name] ?? t.default),
    });
    const set = (name: string, value: number) => {
      const index = e.manifest.tweaks?.findIndex((t) => t.name === name) ?? -1;
      expect(index, name).toBeGreaterThanOrEqual(0);
      ws.ws_tweak(index, value);
    };
    /** A 1 kHz tone (the detector is K-weighted: it ignores DC) for some blocks; the last block's gain, by RMS. */
    let n = 0;
    const gain = (amplitude: number, blocks: number) => {
      let sent = 0;
      let got = 0;
      for (let b = 0; b < blocks; b++) {
        const input = inputBlock(ws);
        for (let i = 0; i < BLOCK_FRAMES; i++, n++) {
          input[2 * i] = input[2 * i + 1] = Math.round(
            amplitude * 0x7fffffff * Math.sin((2 * Math.PI * 1000 * n) / 44100),
          );
        }
        sent = input.reduce((sum, v) => sum + v * v, 0);
        got = renderBlock(ws).reduce((sum, v) => sum + v * v, 0);
      }
      return Math.sqrt(got / sent);
    };
    const settle = 2048; // ~30 times the 100 ms release set here (the release is tested last)
    set("release", 1000);

    const compressed = gain(0.6, settle);
    expect(compressed).toBeLessThan(0.5);
    set("threshold", -120);
    expect(gain(0.6, settle)).toBeGreaterThan(compressed);
    set("knee", 0);
    set("threshold", 0);
    expect(gain(0.6, settle)).toBeCloseTo(1, 2);
    set("threshold", -300);
    set("ratio", 2000);
    expect(gain(0.6, settle)).toBeLessThan(compressed);
    set("ratio", 100);
    expect(gain(0.6, settle)).toBeCloseTo(1, 2);
    set("ratio", 600);
    const hard = gain(0.6, settle);
    set("parallel", 90);
    expect(gain(0.6, settle)).toBeGreaterThan(0.9);
    set("parallel", 0);
    expect(gain(0.6, settle)).toBeLessThan(hard);
    set("parallel", 35);
    // Just under the threshold (-32 dBFS against -30), only a soft knee squashes.
    expect(gain(0.025, settle)).toBeCloseTo(1, 2);
    set("knee", 200);
    expect(gain(0.025, settle)).toBeLessThan(0.97);
    set("knee", 100);

    set("makeup", -120);
    expect(gain(0.005, settle)).toBeCloseTo(10 ** (-12 / 20), 2);
    set("makeup", 60);
    expect(gain(0.005, 2)).toBeCloseTo(10 ** (6 / 20), 2); // a block's ramp to it, then held
    set("makeup", 0);

    // Timing, the squash alone.
    set("parallel", 0);
    set("release", 100);
    set("attack", 1000);
    gain(0.005, 256);
    const slowAttack = gain(0.6, 2);
    for (const attack of [0, 1]) {
      gain(0.005, 256);
      set("attack", attack);
      expect(gain(0.6, 2), `attack ${attack / 10} ms`).toBeLessThan(slowAttack * 0.75);
    }

    set("release", 10000);
    gain(0.6, 256);
    const slowRelease = gain(0.15, 24);
    gain(0.6, 256);
    set("release", 100);
    expect(gain(0.15, 24)).toBeGreaterThan(slowRelease * 1.5);

    expect(ws.ws_errors(), readCString(ws, ws.ws_log())).toBe(0);
  }, 120_000);

  it("keeps Vinyl at the dry mix loudness plus Loudness with auto makeup, whatever the threshold", () => {
    const e = loadEngine(join(paths().engines, "vinyl"));
    const wasm = buildWasm(e, join(work, "vinyl-makeup.wasm"));
    expect(wasm.ok, wasm.log).toBe(true);
    const module = new WebAssembly.Module(readFileSync(wasm.wasm));
    /** RMS of the output over the input, in dB, for a 1 kHz tone at -12 dBFS pulsing every 1/8 s, at Wear 128. */
    const gain = (tweaks: Record<string, number>) => {
      const ws = instantiate(module, {
        track: TRACK.master,
        params: [128, 0, ...PRESET.slice(2)],
        tweaks: e.manifest.tweaks!.map((t) => tweaks[t.name] ?? t.default),
      });
      let dry = 0;
      let wet = 0;
      for (let b = 0, n = 0; b < 2000; b++) {
        const input = inputBlock(ws);
        for (let i = 0; i < BLOCK_FRAMES; i++, n++) {
          const pulse = Math.exp(-(n % 5512) / 1500);
          input[2 * i] = input[2 * i + 1] = Math.round(0x20000000 * pulse * Math.sin((2 * Math.PI * 1000 * n) / 44100));
        }
        const sent = input.reduce((sum, v) => sum + v * v, 0);
        const output = renderBlock(ws);
        if (b < 1000) continue;
        dry += sent;
        wet += output.reduce((sum, v) => sum + v * v, 0);
      }
      expect(ws.ws_errors(), readCString(ws, ws.ws_log())).toBe(0);
      return 10 * Math.log10(wet / dry);
    };
    // Parallel at its default (35 %) keeps the squash within the auto makeup's +18 dB, whatever the threshold.
    const base = {
      compression: 100,
      top: 16000,
      mono: 0,
      parallel: 35,
      loudness: 0,
      ratio: 625,
      attack: 67,
      release: 1644,
    };
    // Manual makeup at 0 dB falls further as the threshold drops; auto stays at the dry level.
    expect(gain({ ...base, parallel: 0, threshold: -400, makeup_mode: 0, makeup: 0 })).toBeLessThan(-6);
    for (const threshold of [-209, -300, -400]) {
      expect(Math.abs(gain({ ...base, threshold, makeup_mode: 1, makeup: -120 })), `${threshold / 10} dB`).toBeLessThan(
        1,
      );
    }
    expect(Math.abs(gain({ ...base, threshold: -300, top: 2000, makeup_mode: 1 }))).toBeLessThan(1);
    expect(gain({ ...base, threshold: -300, loudness: 40, makeup_mode: 1 })).toBeCloseTo(4, 0);
  }, 120_000);

  it("widens with Stage without changing the mono sum", () => {
    const e = loadEngine(join(paths().engines, "stage"));
    const wasm = buildWasm(e, join(work, "stage.wasm"));
    expect(wasm.ok, wasm.log).toBe(true);
    const module = new WebAssembly.Module(readFileSync(wasm.wasm));
    const base: Record<string, number> = { width: 250, space: 60, size: 100, crossover: 150 };
    expect(Object.keys(base).sort()).toEqual(e.manifest.tweaks!.map((t) => t.name).sort());
    const start = (p1: number, tweaks: Record<string, number> = {}) =>
      instantiate(module, {
        track: TRACK.master,
        params: [p1, 0, ...PRESET.slice(2)],
        tweaks: e.manifest.tweaks!.map((t) => tweaks[t.name] ?? base[t.name]!),
      });
    /** Side over mid energy in dB after 300 blocks; also checks that L + R never changed. */
    const width = (ws: Ws, signal: (n: number) => [number, number], blocks = 600) => {
      let side = 0;
      let mid = 0;
      for (let b = 0, n = 0; b < blocks; b++) {
        const input = inputBlock(ws);
        for (let i = 0; i < BLOCK_FRAMES; i++, n++) [input[2 * i], input[2 * i + 1]] = signal(n).map(Math.round);
        const sum = Array.from({ length: BLOCK_FRAMES }, (_, i) => input[2 * i]! + input[2 * i + 1]!);
        const output = renderBlock(ws);
        for (let i = 0; i < BLOCK_FRAMES; i++) {
          const [l, r] = [output[2 * i]!, output[2 * i + 1]!];
          expect(l + r).toBe(sum[i]);
          if (b < 300) continue;
          side += ((l - r) / 2) ** 2;
          mid += ((l + r) / 2) ** 2;
        }
      }
      expect(ws.ws_errors(), readCString(ws, ws.ws_log())).toBe(0);
      return 10 * Math.log10(side / mid + 1e-15);
    };
    let seed = 9;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) >>> 0;
      return (seed / 2 ** 32 - 0.5) * 0x30000000;
    };
    const mono = (): [number, number] => {
      const v = rand();
      return [v, v];
    };
    // Half stereo: a shared part and a smaller independent one per side.
    const stereo = (): [number, number] => {
      const v = rand();
      return [v + rand() / 4, v + rand() / 4];
    };

    // Width only raises an existing side: mono stays mono through P1's first half, Space then widens it.
    expect(width(start(100), mono)).toBeLessThan(-100);
    expect(width(start(255), mono)).toBeGreaterThan(-8);
    const plain = width(start(0), stereo);
    expect(width(start(128), stereo)).toBeGreaterThan(plain + 6);
    // The widening fades below the crossover at 12 dB per octave: a 50 Hz sine's side moves by about 1 dB.
    const bass = (n: number): [number, number] => {
      const p = (2 * Math.PI * 50 * n) / 44100;
      return [0x20000000 * Math.sin(p), 0x20000000 * Math.sin(p + 0.6)];
    };
    expect(Math.abs(width(start(128), bass, 2000) - width(start(0), bass, 2000))).toBeLessThan(1.5);

    // Changed live: Width at 100 % leaves the side as it is.
    const live = start(128);
    width(live, stereo);
    live.ws_tweak(
      e.manifest.tweaks!.findIndex((t) => t.name === "width"),
      100,
    );
    width(live, stereo, 50);
    expect(Math.abs(width(live, stereo) - plain)).toBeLessThan(0.5);

    // A full-scale stereo input at full P1 clips nothing apart: the sum still holds (checked in every call).
    width(start(255, { width: 400, space: 400 }), () => [rand() * 5, -rand() * 5]);
  }, 120_000);

  it("places Stripes' bands at the harmonics of its spacing", () => {
    const e = loadEngine(join(paths().engines, "stripes"));
    const wasm = buildWasm(e, join(work, "stripes.wasm"));
    expect(wasm.ok, wasm.log).toBe(true);
    const module = new WebAssembly.Module(readFileSync(wasm.wasm));
    // Pinned so the Lab's saved defaults in plug.json don't move what this measures.
    const base: Record<string, number> = {
      low: 100,
      high: 1600,
      width: 50,
      resonance: 30,
      darken: 20,
      original: 0,
      wet: 100,
      level: 1,
    };
    expect(Object.keys(base).sort()).toEqual(e.manifest.tweaks!.map((t) => t.name).sort());
    const start = (tweaks: Record<string, number>, p1 = 255) =>
      instantiate(module, {
        track: TRACK.master,
        params: [p1, 0, ...PRESET.slice(2)],
        tweaks: e.manifest.tweaks!.map((t) => tweaks[t.name] ?? base[t.name]!),
      });
    /** Output over input in dB after the filter settles; P1 255 with High at 1600 Hz is a 28-sample delay: 1575 Hz. */
    const gain = (ws: Ws, signal: (n: number) => number) => {
      let n = 0;
      let wet = 0;
      let dry = 0;
      for (let b = 0; b < 1400; b++) {
        const input = inputBlock(ws);
        for (let i = 0; i < BLOCK_FRAMES; i++, n++) input[2 * i] = input[2 * i + 1] = Math.round(signal(n));
        const sent = b >= 1000 ? input.reduce((sum, v) => sum + v * v, 0) : 0;
        const output = renderBlock(ws);
        if (b >= 1000) {
          dry += sent;
          wet += output.reduce((sum, v) => sum + v * v, 0);
        }
      }
      expect(ws.ws_errors(), readCString(ws, ws.ws_log())).toBe(0);
      return 10 * Math.log10(wet / dry);
    };
    const sine = (hz: number) => (n: number) => 0x10000000 * Math.sin((2 * Math.PI * hz * n) / 44100);
    const exact = { darken: 0, level: 0 };

    expect(gain(start(exact), sine(3150)) - gain(start(exact), sine(2362.5))).toBeGreaterThan(30);
    // Wet scales the filtered sound alone: at 50 %, 6 dB down.
    expect(gain(start({ ...exact, wet: 50 }), sine(3150)) - gain(start(exact), sine(3150))).toBeCloseTo(-6.02, 1);
    expect(
      gain(start({ ...exact, width: 0 }), sine(3250)) - gain(start({ ...exact, width: 100 }), sine(3250)),
    ).toBeGreaterThan(20);

    // High sets the spacing at full P1: 2205 Hz is a 20-sample delay, 4410 Hz its second band.
    const high = { ...exact, high: 2205 };
    expect(gain(start(high), sine(4410)) - gain(start(high), sine(3307.5))).toBeGreaterThan(30);
    // Low sets it where the sweep starts; with both at 882 Hz (50 samples), every P1 keeps it.
    const fixed = { ...exact, low: 882, high: 882 };
    for (const p1 of [40, 160]) {
      expect(gain(start(fixed, p1), sine(1764)) - gain(start(fixed, p1), sine(1323)), `P1 ${p1}`).toBeGreaterThan(30);
    }

    // Changed live: High moves the bands at full P1 without reloading.
    const live = start(exact);
    const harmonic = gain(live, sine(3150));
    live.ws_tweak(
      e.manifest.tweaks!.findIndex((t) => t.name === "high"),
      2100,
    );
    expect(gain(live, sine(3150))).toBeLessThan(harmonic - 20);

    let seed = 1;
    const noise = () => {
      seed = (seed * 1103515245 + 12345) >>> 0;
      return (seed / 2 ** 32 - 0.5) * 0x20000000;
    };
    for (const width of [30, 70]) expect(Math.abs(gain(start({ width }), noise)), `width ${width}`).toBeLessThan(2);
  }, 120_000);

  it("reads its tables live", () => {
    const dir = join(work, "t_table");
    cpSync(join(paths().templates, "drum"), dir, { recursive: true, filter: (src) => !/[/\\]build$/.test(src) });
    const plug = JSON.parse(readFileSync(join(dir, "plug.json"), "utf8"));
    plug.tables = [{ name: "mix", rows: ["all"], columns: [{ name: "shift", min: 0, max: 4 }], values: [[0]] }];
    writeFileSync(join(dir, "plug.json"), JSON.stringify(plug));
    const amp = "s->amp = opz_mul_q31(opz_velocity_q31(velocity), s->track_gain);";
    const code = readFileSync(join(dir, "engine.c"), "utf8");
    expect(code).toContain(amp);
    writeFileSync(
      join(dir, "engine.c"),
      code
        .replace('#include "opz_env.h"', '#include "opz_env.h"\n#include "opz_tweak.h"')
        .replace(amp, amp.replace(";", " >> opz_table(MIX, 0, SHIFT);")),
    );
    const wasm = buildWasm(loadEngine(dir), join(work, "t_table.wasm"));
    expect(wasm.ok, wasm.log).toBe(true);
    const loudness = (shift: number) => {
      const ws = instantiate(readFileSync(wasm.wasm), { track: 0, params: PRESET, tables: [shift] });
      expect(ws.ws_table_cells?.()).toBe(1);
      expect(ws.ws_table_get?.(0)).toBe(shift);
      ws.ws_note(60, 127);
      let max = 0;
      for (let b = 0; b < 40; b++) max = Math.max(max, peak(renderBlock(ws)));
      return max;
    };
    const full = loudness(0);
    expect(full).toBeGreaterThan(0x01000000);
    expect(loudness(3)).toBeLessThan(full / 6);
  }, 120_000);

  it("builds an effect alone and with a source synth at the same time, into one folder", async () => {
    const fx = join(paths().templates, "fx");
    const synth = join(paths().templates, "synth");
    const out = join(work, "race");
    mkdirSync(out, { recursive: true });
    const opz = (...args: string[]) =>
      new Promise<{ code: number | null; log: string }>((done) => {
        const child = spawn(process.execPath, [CLI, "wasm", ...args]);
        let log = "";
        child.stdout.on("data", (d) => (log += d));
        child.stderr.on("data", (d) => (log += d));
        child.on("close", (code) => done({ code, log }));
      });
    // the dev server's debounced rebuilds start a few hundred ms apart: the second one used to delete the first one's
    // source objects before it linked them
    for (const delay of [250, 600]) {
      const both = opz(fx, "--source", synth, "-o", join(out, "fx+synth.wasm"));
      await new Promise((r) => setTimeout(r, delay));
      const alone = await opz(fx, "-o", join(out, "fx.wasm"));
      const linked = await both;
      expect(linked.code, linked.log).toBe(0);
      expect(alone.code, alone.log).toBe(0);
    }
    expect(readdirSync(out).sort()).toEqual(["fx+synth.wasm", "fx.wasm"]);
    const ws = instantiate(readFileSync(join(out, "fx+synth.wasm")), {
      track: TRACK.fx1,
      params: PRESET,
      source: { track: TRACK.lead, params: PRESET },
    });
    expect(ws.ws_source_track()).toBe(TRACK.lead);
  }, 180_000);
});
