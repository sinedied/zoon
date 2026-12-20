/** Messages between the engines page's player (player-host.ts) and its AudioWorklet (player-worklet.ts). */

export type ToPlayer =
  | {
      type: "load";
      /** The engine's build, compiled by the page (the audio thread only instantiates it), or its bytes. */
      module: WebAssembly.Module | ArrayBuffer;
      track: number;
      /** The engine track's 18 bytes. */
      params: number[];
      /** Other tracks' bytes by track index (FX1, FX2, master, an effect's lead). */
      tracks: Record<number, number[]>;
      /** An effect's source synth, linked in: its track and bytes (ws_source). */
      source?: { track: number; params: number[] };
      plugFlags: number;
      tempo: number;
      /** FX1 and FX2's effects, by TE's plug id (the track playing the engine ignores its own). */
      fxModels: [number, number];
      /** FX1 and FX2's FX timing (0..23): the delay's time, the fdn reverb's pre-delay. */
      fxTiming: [number, number];
      /** The tape's 16-step grid as notes, −1 none (ws_tape_step). */
      tapeSteps: number[];
      /** A genome engine's genome (32 bytes): an OP-Z's or a random specimen. */
      genome?: number[];
    }
  | { type: "note"; track: number; note: number; velocity: number }
  | { type: "param"; track: number; index: number; value: number }
  /** The sequencer plays from its first step, or stops. */
  | { type: "transport"; playing: boolean }
  /** The groove plays in the lead's place (from its start when it starts), at `gain`. */
  | { type: "loop"; on: boolean; gain: number }
  | { type: "tapeSteps"; steps: number[] }
  /** Every voice cut and the effects' tails cleared. */
  | { type: "panic" };

export type FromPlayer =
  | {
      type: "loaded";
      ok: boolean;
      error?: string;
      /** The engine trapped while loading (initModule, init): a crash, not a refusal. */
      crashed?: boolean;
    }
  /** The sequencer's state, when it changes: whether it plays and its step (−1 stopped). */
  | { type: "seq"; playing: boolean; step: number }
  /** A WebAssembly trap (the engine crashed) or zoon's own error: the module stopped. */
  | { type: "stopped"; kind: "engine" | "lab"; message: string }
  /** A load the worklet couldn't receive (a compiled module, in a browser that can't pass one): send the bytes. */
  | { type: "moduleRefused" };
