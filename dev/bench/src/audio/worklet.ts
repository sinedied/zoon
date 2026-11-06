/**
 * The workbench's AudioWorklet: runs the engine's WebAssembly build (engine + op-zoo's host model, websim.c) one
 * 64-frame block at a time, two blocks per 128-frame render quantum, at 44.1 kHz like the OP-Z. A new module
 * (rebuild on save) is instantiated and swapped in between two quanta, with the same track, parameters, tweaks and
 * held notes.
 */

import { workletError } from "./errors.ts";
import type { FromWorklet, ToWorklet, VoiceView } from "./messages.ts";
import { BLOCK_FRAMES, inputBlock, instantiate, readCString, renderBlock, SetupError, type Ws } from "./websim.ts";

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;

const BLOCK = BLOCK_FRAMES;
const Q31 = 1 / 2147483648;
const METER_EVERY = 6; // quanta between meter messages (~17 ms)

/** A small source for effect engines: what the sending tracks would play into FX1/FX2. */
class InputSource {
  kind: "silence" | "saw" | "noise" | "loop" | "keys" = "loop";
  #phase = 0;
  #t = 0;
  #seed = 0x12345678;
  #notes = new Map<number, { phase: number; inc: number; amp: number; released: boolean }>();

  noteOn(note: number, velocity: number): void {
    const hz = 440 * 2 ** ((note - 69) / 12);
    this.#notes.set(note, { phase: 0, inc: hz / sampleRate, amp: (velocity / 127) * 0.25, released: false });
  }

  noteOff(note: number): void {
    const n = this.#notes.get(note);
    if (n) n.released = true;
  }

  #noise(): number {
    this.#seed = (Math.imul(this.#seed, 1664525) + 1013904223) | 0;
    return this.#seed / 2147483648;
  }

  /** One interleaved block into `out` (Q31). */
  fill(out: Int32Array): void {
    const beat = sampleRate / 2; // 120 BPM
    for (let i = 0; i < BLOCK; i++, this.#t++) {
      let l = 0;
      let r = 0;
      if (this.kind === "saw") {
        this.#phase = (this.#phase + 110 / sampleRate) % 1;
        l = r = (this.#phase * 2 - 1) * 0.25;
      } else if (this.kind === "noise") {
        l = this.#noise() * 0.2;
        r = this.#noise() * 0.2;
      } else if (this.kind === "loop") {
        const k = this.#t % beat;
        const hat = (this.#t + beat / 2) % beat;
        const sweep = 1 + 3 * Math.exp(-k / 400);
        const kick = Math.sin(2 * Math.PI * 55 * (k / sampleRate) * sweep) * Math.exp(-k / 6000);
        l = r = kick * 0.5 + this.#noise() * Math.exp(-hat / 600) * 0.15;
      } else if (this.kind === "keys") {
        for (const [note, n] of this.#notes) {
          n.phase = (n.phase + n.inc) % 1;
          const v = (n.phase * 2 - 1) * n.amp;
          l += v;
          r += v;
          n.amp *= n.released ? 0.9993 : 0.99998;
          if (n.amp < 1e-4) this.#notes.delete(note);
        }
      }
      out[2 * i] = Math.max(-1, Math.min(1, l)) * 2147483647;
      out[2 * i + 1] = Math.max(-1, Math.min(1, r)) * 2147483647;
    }
  }
}

class BenchProcessor extends AudioWorkletProcessor {
  #ws: Ws | null = null;
  #track = 5;
  #isFx = false;
  #crashed = false;
  #quanta = 0;
  #peak = [0, 0];
  #sum = [0, 0];
  #frames = 0;
  #errors = 0;
  #warnings = 0;
  #input = new InputSource();
  #held = new Map<number, number>();

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<ToWorklet>) => this.#message(e.data);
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
        if (this.#isFx && this.#input.kind === "keys") {
          if (m.velocity > 0) this.#input.noteOn(m.note, m.velocity);
          else this.#input.noteOff(m.note);
          return;
        }
        this.#safe(() => ws?.ws_note(m.note, m.velocity));
        return;
      case "param":
        this.#safe(() => {
          if (m.track === undefined || m.track === this.#track) ws?.ws_param(m.index, m.value);
          else ws?.ws_track_param(m.track, m.index, m.value);
        });
        return;
      case "tweak":
        this.#safe(() => ws?.ws_tweak(m.index, m.value));
        return;
      case "bend":
        this.#safe(() => ws?.ws_bend(m.cents));
        return;
      case "input":
        this.#input.kind = m.kind;
        return;
      case "chain":
        this.#safe(() => ws?.ws_chain(m.on ? 1 : 0));
        return;
      case "mixer":
        this.#safe(() => ws?.ws_mixer(m.group, m.value));
        return;
      case "tempo":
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
    }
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
      ws = instantiate(m.bytes, {
        track: m.track,
        params: m.params,
        tracks: m.tracks,
        tweaks: m.tweaks,
        chain: m.chain,
        print: (text) => this.#post({ type: "print", text }),
      });
      for (const [note, velocity] of this.#held) ws.ws_note(note, velocity);
    } catch (e) {
      const error = e instanceof Error ? `${e.name === "Error" ? "" : `${e.name}: `}${e.message}` : String(e);
      this.#post({ type: "loaded", ok: false, error, log: e instanceof SetupError ? e.log : undefined });
      return;
    }
    this.#ws = ws;
    this.#track = ws.ws_track();
    this.#isFx = ws.ws_is_fx() === 1;
    this.#input.kind = m.input;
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
      log: this.#readLog(ws),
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
        if (this.#isFx) this.#input.fill(inputBlock(ws));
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
      active: ws.ws_voices_active(),
      voices,
      errors,
      warnings,
      words,
      contract: ws.ws_contract(),
      contractHost: ws.ws_contract_host(),
      probes: ws.ws_contract_probes(),
      log,
    });
    this.#peak = [0, 0];
    this.#sum = [0, 0];
    this.#frames = 0;
  }
}

registerProcessor("op-zoo-bench", BenchProcessor);
