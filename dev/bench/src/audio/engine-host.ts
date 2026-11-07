/**
 * The page side of the audio: a 44.1 kHz AudioContext (the OP-Z's rate, so nothing is resampled before the output),
 * the workbench's AudioWorklet running the engine's WebAssembly build, and an analyser for the scope and spectrum.
 */

import type { FromWorklet, ToWorklet } from "./messages.ts";

export const SAMPLE_RATE = 44100;
/** What you hear, after the engine (the meters read the engine's output): a little under full scale. */
const MONITOR_GAIN = 200 / 255;

export class AudioHost {
  context: AudioContext | null = null;
  node: AudioWorkletNode | null = null;
  analyser: AnalyserNode | null = null;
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
    output.gain.value = MONITOR_GAIN;
    node.connect(output);
    output.connect(context.destination);
    node.connect(analyser);
    this.context = context;
    this.node = node;
    this.analyser = analyser;
    await context.resume();
  }

  send(m: ToWorklet): void {
    if (m.type === "load" && m.module instanceof ArrayBuffer) this.node?.port.postMessage(m, [m.module]);
    else this.node?.port.postMessage(m);
  }
}
