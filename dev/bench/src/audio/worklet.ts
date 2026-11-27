/**
 * The workbench's AudioWorklet: runs the engine's WebAssembly build (engine + zoon's host model, websim.c) one
 * 64-frame block at a time, two blocks per 128-frame render quantum, at 44.1 kHz like the OP-Z. A new module
 * (rebuild on save) is instantiated and swapped in between two quanta, with the same track, parameters, tweaks,
 * tables and held notes. The loop (zoon's groove at the tempo, or a sound file) plays through ws_loop_input, in the
 * lead's place, while it is started.
 */

import { TRACK } from "../model/params.ts";
import { workletError } from "./errors.ts";
import { Levels } from "./levels.ts";
import { FileLoop, GrooveLoop, type LoopSource } from "./loop.ts";
import type { FromWorklet, ToWorklet, VoiceView } from "./messages.ts";
import { BLOCK_FRAMES, instantiate, loopInput, readCString, renderBlock, SetupError, type Ws } from "./websim.ts";

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;

const BLOCK = BLOCK_FRAMES;
const Q31 = 1 / 2147483648;
const METER_EVERY = 6; // quanta between meter messages (~17 ms)

class BenchProcessor extends AudioWorkletProcessor {
  #ws: Ws | null = null;
  #track = 5;
  #isFx = false;
  #groove = new GrooveLoop();
  #file: FileLoop | null = null;
  #looping = false;
  #loopGain = 1;
  #crashed = false;
  #quanta = 0;
  #peak = [0, 0];
  #sum = [0, 0];
  #frames = 0;
  #levels = new Levels(sampleRate);
  #errors = 0;
  #warnings = 0;
  #held = new Map<number, number>();

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<ToWorklet>) => this.#message(e.data);
    /* only a load carries what may not cross into the worklet (a compiled module): the page sends the bytes then */
    this.port.onmessageerror = () => this.#post({ type: "moduleRefused" });
  }

  #post(m: FromWorklet): void {
    this.port.postMessage(m);
  }

  #message(m: ToWorklet): void {
    const ws = this.#ws;
    switch (m.type) {
      case "load":
        this.#load(m);
        return;
      case "note":
        if (m.velocity > 0) this.#held.set(m.note, m.velocity);
        else this.#held.delete(m.note);
        this.#safe(() => ws?.ws_note(m.note, m.velocity));
        return;
      case "param":
        /* by track always: with a source synth, ws_param would reach the synth, not the effect */
        this.#safe(() => ws?.ws_track_param(m.track ?? this.#track, m.index, m.value));
        return;
      case "tweak":
        this.#safe(() => ws?.ws_tweak(m.index, m.value));
        return;
      case "table":
        this.#safe(() => ws?.ws_table?.(m.cell, m.value));
        return;
      case "bend":
        this.#safe(() => ws?.ws_bend(m.cents));
        return;
      case "trackNote":
        this.#safe(() => ws?.ws_track_note(m.track, m.note, m.velocity));
        return;
      case "tapeLead":
        this.#safe(() => ws?.ws_tape_mask?.(m.marked ? 1 << 5 : 0));
        return;
      case "transport":
        this.#safe(() => ws?.ws_transport?.(m.playing ? 1 : 0));
        return;
      case "tapeSteps":
        this.#safe(() => {
          m.steps.forEach((note, step) => {
            ws?.ws_tape_step?.(step, note);
          });
        });
        return;
      case "fxModel":
        this.#safe(() => ws?.ws_fx_model(m.track, m.plug));
        return;
      case "loop":
        if (m.playing && !this.#looping) this.#source().rewind();
        if (this.#track === TRACK.master && m.playing !== this.#looping) {
          this.#safe(() => ws?.ws_transport?.(m.playing ? 1 : 0));
        }
        this.#looping = m.playing;
        return;
      case "loopGain":
        this.#loopGain = m.gain;
        return;
      case "loopFile":
        this.#file = new FileLoop(m.left, m.right);
        return;
      case "loopGroove":
        this.#file = null;
        return;
      case "chain":
        this.#safe(() => ws?.ws_chain(m.on ? 1 : 0));
        return;
      case "mixer":
        this.#safe(() => ws?.ws_mixer(m.group, m.value));
        return;
      case "tempo":
        this.#groove.tempo = Math.round(m.bpm);
        this.#safe(() => ws?.ws_tempo(Math.round(m.bpm)));
        return;
      case "fxTiming":
        this.#safe(() => ws?.ws_fx_timing(m.track, m.index));
        return;
      case "panic":
        for (const note of [...this.#held.keys()]) this.#safe(() => ws?.ws_note(note, 0));
        this.#held.clear();
        this.#safe(() => ws?.ws_panic?.());
        return;
      case "levelsReset":
        this.#levels.reset();
        return;
    }
  }

  #source(): LoopSource {
    return this.#file ?? this.#groove;
  }

  #safe(f: () => void): void {
    if (this.#crashed) return;
    try {
      f();
    } catch (e) {
      this.#crash(e);
    }
  }

  /**
   * Stop playing the module: a WebAssembly trap is the engine crashing (on an OP-Z it reboots the unit); anything
   * else is the bench's own error, and the page loads the module again with the current sound.
   */
  #crash(e: unknown): void {
    this.#crashed = true;
    const { kind, message } = workletError(e);
    this.#post(kind === "engine" ? { type: "crash", message } : { type: "benchError", message });
  }

  #load(m: Extract<ToWorklet, { type: "load" }>): void {
    let ws: Ws;
    try {
      ws = instantiate(m.module, {
        track: m.track,
        params: m.params,
        tracks: m.tracks,
        tweaks: m.tweaks,
        tables: m.tables,
        // The loop is the transport for master FX; tape keeps its own sequencer switch.
        chain: m.track === TRACK.master ? { ...m.chain, playing: m.loop } : m.chain,
        source: m.source,
        tapeSteps: m.tapeSteps,
        print: (text) => this.#post({ type: "print", text }),
      });
      for (const [note, velocity] of this.#held) ws.ws_note(note, velocity);
    } catch (e) {
      /* a trap in initModule or init is the engine crashing; anything else (refused, a bad module) is no crash. The
         module playing so far goes on. */
      if (workletError(e).kind === "engine") {
        const error = `while loading (initModule, init): ${workletError(e).message}`;
        this.#post({ type: "loaded", ok: false, crashed: true, error });
        return;
      }
      const error = e instanceof Error ? `${e.name === "Error" ? "" : `${e.name}: `}${e.message}` : String(e);
      this.#post({ type: "loaded", ok: false, error, log: e instanceof SetupError ? e.log : undefined });
      return;
    }
    this.#ws = ws;
    this.#track = ws.ws_track();
    this.#isFx = ws.ws_is_fx() === 1;
    this.#looping = m.loop;
    this.#groove.tempo = Math.round(m.chain.tempo);
    this.#crashed = false;
    this.#errors = ws.ws_errors();
    this.#warnings = ws.ws_warnings();
    this.#post({
      type: "loaded",
      ok: true,
      isFx: this.#isFx,
      track: this.#track,
      voices: ws.ws_voice_count(),
      tweakCount: ws.ws_tweak_count(),
      tableCells: ws.ws_table_cells?.() ?? 0,
      log: this.#readLog(ws),
      fxMem: [ws.ws_fx_engine_mem?.(8) ?? -1, ws.ws_fx_engine_mem?.(9) ?? -1],
    });
  }

  #readLog(ws: Ws): string {
    return readCString(ws, ws.ws_log());
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    const left = out?.[0];
    const right = out?.[1] ?? left;
    if (!left || !right) return true;
    const ws = this.#ws;
    if (!ws || this.#crashed) {
      left.fill(0);
      right.fill(0);
      return true;
    }
    try {
      for (let b = 0; b * BLOCK < left.length; b++) {
        if (this.#looping) this.#source().fill(loopInput(ws), this.#loopGain);
        const block = renderBlock(ws);
        for (let i = 0; i < BLOCK; i++) {
          const l = block[2 * i]! * Q31;
          const r = block[2 * i + 1]! * Q31;
          left[b * BLOCK + i] = l;
          right[b * BLOCK + i] = r;
          this.#meter(l, r);
        }
      }
      if (++this.#quanta % METER_EVERY === 0) this.#report(ws);
    } catch (e) {
      this.#crash(e);
      left.fill(0);
      right.fill(0);
    }
    return true;
  }

  #meter(l: number, r: number): void {
    const al = Math.abs(l);
    const ar = Math.abs(r);
    if (al > this.#peak[0]) this.#peak[0] = al;
    if (ar > this.#peak[1]) this.#peak[1] = ar;
    this.#sum[0] += l * l;
    this.#sum[1] += r * r;
    this.#frames++;
    this.#levels.add(l, r);
  }

  #report(ws: Ws): void {
    const n = Math.max(1, this.#frames);
    const voices: VoiceView[] = [];
    for (let v = 0; v < ws.ws_voice_count(); v++) {
      const level = Math.max(0, ws.ws_voice_level(v)) * Q31;
      voices.push({ level, stage: ws.ws_voice_stage(v), note: ws.ws_voice_note(v) });
    }
    const errors = ws.ws_errors();
    const warnings = ws.ws_warnings();
    let log: string | undefined;
    if (errors !== this.#errors || warnings !== this.#warnings) {
      this.#errors = errors;
      this.#warnings = warnings;
      log = this.#readLog(ws);
    }
    const words: number[] = [];
    for (let i = 0; i < 18; i++) words.push(ws.ws_engine_word(this.#track, i) >>> 0);
    this.#post({
      type: "meter",
      peak: [this.#peak[0], this.#peak[1]],
      rms: [Math.sqrt(this.#sum[0] / n), Math.sqrt(this.#sum[1] / n)],
      levels: this.#levels.view,
      active: ws.ws_voices_active(),
      voices,
      errors,
      warnings,
      words,
      contract: ws.ws_contract(),
      contractHost: ws.ws_contract_host(),
      probes: ws.ws_contract_probes(),
      log,
      ducker: Math.max(0, ws.ws_tape_ducker?.() ?? 0) * Q31,
      playing: (ws.ws_playing?.() ?? 1) !== 0,
      step: ws.ws_seq_step?.() ?? -1,
    });
    this.#peak = [0, 0];
    this.#sum = [0, 0];
    this.#frames = 0;
  }
}

registerProcessor("zoon-bench", BenchProcessor);
