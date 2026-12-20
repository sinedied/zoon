/**
 * The engines page player's AudioWorklet: runs the engine's WebAssembly build (engine + zoon's host model, websim.c)
 * one 64-frame block at a time, two blocks per 128-frame render quantum, at 44.1 kHz like the OP-Z: the lab's
 * worklet without its meters, tweaks and probes. zoon's groove plays through ws_loop_input, in the lead's place, while
 * it is on. Bundled into one module for the single-file app (scripts/worklet-plugin.ts).
 */

import { workletError } from "./errors.ts";
import { GrooveLoop } from "./loop.ts";
import type { FromPlayer, ToPlayer } from "./player-messages.ts";
import { BLOCK_FRAMES, instantiate, loopInput, renderBlock, type Ws } from "./websim.ts";

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;

const Q31 = 1 / 2147483648;

class PlayerProcessor extends AudioWorkletProcessor {
  #ws: Ws | null = null;
  #groove = new GrooveLoop();
  #looping = false;
  #gain = 1;
  #stopped = false;
  #playing = false;
  #step = -1;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<ToPlayer>) => this.#message(e.data);
    /* only a load carries what may not cross into the worklet (a compiled module): the page sends the bytes then */
    this.port.onmessageerror = () => this.#post({ type: "moduleRefused" });
  }

  #post(m: FromPlayer): void {
    this.port.postMessage(m);
  }

  #message(m: ToPlayer): void {
    const ws = this.#ws;
    switch (m.type) {
      case "load":
        this.#load(m);
        return;
      case "note":
        this.#safe(() => ws?.ws_track_note(m.track, m.note, m.velocity));
        return;
      case "param":
        this.#safe(() => ws?.ws_track_param(m.track, m.index, m.value));
        return;
      case "transport":
        this.#safe(() => ws?.ws_transport?.(m.playing ? 1 : 0));
        return;
      case "loop":
        if (m.on && !this.#looping) this.#groove.rewind();
        this.#looping = m.on;
        this.#gain = m.gain;
        return;
      case "tapeSteps":
        this.#safe(() => {
          m.steps.forEach((note, step) => {
            ws?.ws_tape_step?.(step, note);
          });
        });
        return;
      case "panic":
        this.#safe(() => ws?.ws_panic?.());
        return;
    }
  }

  #safe(f: () => void): void {
    if (this.#stopped) return;
    try {
      f();
    } catch (e) {
      this.#stop(e);
    }
  }

  #stop(e: unknown): void {
    this.#stopped = true;
    this.#post({ type: "stopped", ...workletError(e) });
  }

  #load(m: Extract<ToPlayer, { type: "load" }>): void {
    try {
      this.#ws = instantiate(m.module, {
        track: m.track,
        params: m.params,
        tracks: m.tracks,
        source: m.source,
        chain: {
          on: true,
          plugFlags: m.plugFlags,
          tempo: m.tempo,
          fxModels: m.fxModels,
          fxTiming: m.fxTiming,
          playing: false,
        },
        tapeSteps: m.tapeSteps,
        genome: m.genome ? Uint8Array.from(m.genome) : undefined,
      });
    } catch (e) {
      this.#ws = null;
      const { kind, message } = workletError(e);
      this.#post({ type: "loaded", ok: false, crashed: kind === "engine", error: message });
      return;
    }
    this.#groove.tempo = m.tempo;
    this.#groove.rewind();
    this.#looping = false;
    this.#stopped = false;
    this.#post({ type: "loaded", ok: true });
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    const left = out?.[0];
    const right = out?.[1] ?? left;
    if (!left || !right) return true;
    const ws = this.#ws;
    if (!ws || this.#stopped) {
      left.fill(0);
      right.fill(0);
      return true;
    }
    try {
      for (let b = 0; b * BLOCK_FRAMES < left.length; b++) {
        if (this.#looping) this.#groove.fill(loopInput(ws), this.#gain);
        const block = renderBlock(ws);
        for (let i = 0; i < BLOCK_FRAMES; i++) {
          left[b * BLOCK_FRAMES + i] = block[2 * i]! * Q31;
          right[b * BLOCK_FRAMES + i] = block[2 * i + 1]! * Q31;
        }
      }
      const playing = (ws.ws_playing?.() ?? 0) !== 0;
      const step = ws.ws_seq_step?.() ?? -1;
      if (playing !== this.#playing || step !== this.#step) {
        this.#playing = playing;
        this.#step = step;
        this.#post({ type: "seq", playing, step });
      }
    } catch (e) {
      this.#stop(e);
      left.fill(0);
      right.fill(0);
    }
    return true;
  }
}

registerProcessor("zoon-player", PlayerProcessor);
