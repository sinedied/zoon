/**
 * The page side of the engines page's player: a 44.1 kHz AudioContext (the OP-Z's rate) and the player's
 * AudioWorklet, which runs the engine's WebAssembly build. One context for the page, made on the first try (a user
 * gesture) and suspended while the player is closed.
 */

import { workletUrl } from "virtual:player-worklet";
import type { FromPlayer, ToPlayer } from "./player-messages.ts";

export const SAMPLE_RATE = 44100;
/** What you hear: a little under full scale, as the lab. */
const MONITOR_GAIN = 200 / 255;

/** What the player needs of its audio: tests pass their own. */
export interface PlayerAudio {
  /** Make (or resume) the context and the worklet; call it in a user gesture. */
  start(): Promise<void>;
  send(m: ToPlayer): void;
  suspend(): void;
}

export class PlayerHost implements PlayerAudio {
  context: AudioContext | null = null;
  node: AudioWorkletNode | null = null;
  #listener: (m: FromPlayer) => void;
  #starting: Promise<void> | null = null;

  constructor(listener: (m: FromPlayer) => void) {
    this.#listener = listener;
  }

  start(): Promise<void> {
    if (this.node && this.context && !this.#starting) return this.context.resume();
    this.#starting ??= this.#create().finally(() => {
      this.#starting = null;
    });
    return this.#starting;
  }

  /** The context and the worklet, kept only once both work: a failed start leaves nothing to reuse but tries again. */
  async #create(): Promise<void> {
    const context = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: "interactive" });
    try {
      const resumed = context.resume();
      await context.audioWorklet.addModule(workletUrl());
      const node = new AudioWorkletNode(context, "zoon-player", {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      node.port.onmessage = (e: MessageEvent<FromPlayer>) => this.#listener(e.data);
      const output = context.createGain();
      output.gain.value = MONITOR_GAIN;
      node.connect(output);
      output.connect(context.destination);
      await resumed;
      this.context = context;
      this.node = node;
    } catch (e) {
      void context.close();
      throw e;
    }
  }

  send(m: ToPlayer): void {
    if (m.type === "load" && m.module instanceof ArrayBuffer) this.node?.port.postMessage(m, [m.module]);
    else this.node?.port.postMessage(m);
  }

  suspend(): void {
    void this.context?.suspend();
  }
}
