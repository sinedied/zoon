/**
 * The page side of the audio: a 44.1 kHz AudioContext (the OP-Z's rate, so nothing is resampled before the output),
 * the workbench's AudioWorklet running the engine's WebAssembly build, and an analyser for the scope and spectrum.
 */

import type { FromWorklet, ToWorklet } from "./messages.ts";

export const SAMPLE_RATE = 44100;

export class AudioHost {
  context: AudioContext | null = null;
  node: AudioWorkletNode | null = null;
  analyser: AnalyserNode | null = null;
  #output: GainNode | null = null;
  #volume = 200 / 255;
  #listener: (m: FromWorklet) => void;
  #starting: Promise<void> | null = null;

  constructor(listener: (m: FromWorklet) => void) {
    this.#listener = listener;
  }

  get running(): boolean {
    return this.context?.state === "running";
  }

  /** Create the context and the worklet (needs a user gesture to make sound). Concurrent calls share one start. */
  start(): Promise<void> {
    if (this.context) return this.context.resume();
    this.#starting ??= this.#create().finally(() => {
      this.#starting = null;
    });
    return this.#starting;
  }

  async #create(): Promise<void> {
    const context = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: "interactive" });
    await context.audioWorklet.addModule(new URL("./worklet.ts", import.meta.url).href);
    const node = new AudioWorkletNode(context, "op-zoo-bench", {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    node.port.onmessage = (e: MessageEvent<FromWorklet>) => this.#listener(e.data);
    const analyser = context.createAnalyser();
    analyser.fftSize = 4096;
    analyser.smoothingTimeConstant = 0.6;
    const output = context.createGain();
    output.gain.value = this.#volume;
    node.connect(output);
    output.connect(context.destination);
    node.connect(analyser);
    this.context = context;
    this.node = node;
    this.analyser = analyser;
    this.#output = output;
    await context.resume();
  }

  /** Monitor volume 0..1 (after the engine: what you hear, not what the meters read); kept across restarts. */
  set volume(v: number) {
    this.#volume = Math.max(0, Math.min(1, v));
    if (this.#output) this.#output.gain.value = this.#volume;
  }

  send(m: ToWorklet): void {
    if (m.type === "load") this.node?.port.postMessage(m, [m.bytes]);
    else this.node?.port.postMessage(m);
  }

  async stop(): Promise<void> {
    await this.context?.close();
    this.context = null;
    this.node = null;
    this.analyser = null;
    this.#output = null;
  }
}
