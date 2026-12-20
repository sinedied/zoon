/** Messages between the page (engine-host.ts) and the AudioWorklet (worklet.ts). */

import type { LevelsView } from "./levels.ts";

/** The OS chain after the engine (host.h): on/off, the plug's flags, tempo, FX1/FX2 timing and effects, mixer levels. */
export interface ChainSettings {
  on: boolean;
  plugFlags: number;
  tempo: number;
  /** FX timing of FX1 and FX2 (0..23). */
  fxTiming: [number, number];
  /** FX1 and FX2's effects, by TE's plug id (ws_fx_model; a track playing the engine under test ignores its own). */
  fxModels: [number, number];
  /** A zoon effect linked in runs on FX1/FX2 instead (ws_fx_engine): its plug flags, null for the model. */
  fxEngines: [number | null, number | null];
  /** drum, synth, punch, master */
  mixer: number[];
  /** The sequencer plays (the tempo-synced engines lock to its step and tick) or is stopped. */
  playing: boolean;
}

export type ToWorklet =
  | {
      type: "load";
      /** The engine's build, compiled by the page (the audio thread only instantiates it), or its bytes. */
      module: WebAssembly.Module | ArrayBuffer;
      track: number;
      /** The engine track's 18 bytes. */
      params: number[];
      /** Other tracks' bytes by track index (FX1, FX2, master; the lead's sends for an effect). */
      tracks: Record<number, number[]>;
      /** Tweak values in table order. */
      tweaks: number[];
      /** Every table's cells, table after table, row by row. */
      tables: number[];
      /** An effect under test with a source synth linked in: the synth's track and bytes (ws_source). */
      source?: { track: number; params: number[] };
      /** The loop plays (ws_loop_input, in the lead's place). */
      loop: boolean;
      /** The sample pack getSample serves: 16-bit mono at 44.1 kHz, at most 6 s (ws_sample_data). */
      sample?: Int16Array;
      /** A genome engine's genome (32 bytes, ws_genome), else its reference. */
      genome?: Uint8Array;
      chain: ChainSettings;
      /** The tape's 16-step grid: a note per step, −1 none (ws_tape_step). */
      tapeSteps: number[];
    }
  | { type: "note"; note: number; velocity: number }
  /** A note on another track (the tape's keys while a source synth has the player's). */
  | { type: "trackNote"; track: number; note: number; velocity: number }
  | { type: "transport"; playing: boolean }
  | { type: "tapeSteps"; steps: number[] }
  | { type: "param"; track?: number; index: number; value: number }
  | { type: "tweak"; index: number; value: number }
  /** One cell of the tables (ws_table): its index in the cells sent with the load. */
  | { type: "table"; cell: number; value: number }
  | { type: "bend"; cents: number }
  /** FX1 (8) or FX2 (9)'s effect (ws_fx_model): its tail cleared, its bytes loaded (the page sends them after). */
  | { type: "fxModel"; track: number; plug: number }
  /** The loop: playing or not; a sound file at 44.1 kHz instead of the groove (null: the groove again). */
  | { type: "loop"; playing: boolean }
  /** The loop's gain trim, a factor (1: as the groove or file is). */
  | { type: "loopGain"; gain: number }
  | { type: "loopFile"; left: Float32Array; right: Float32Array }
  | { type: "loopGroove" }
  | { type: "chain"; on: boolean }
  | { type: "mixer"; group: number; value: number }
  | { type: "tempo"; bpm: number }
  | { type: "fxTiming"; track: number; index: number }
  | { type: "panic" }
  /** The meters' details start over: peak, RMS and loudness. */
  | { type: "levelsReset" };

export interface VoiceView {
  /** Envelope level 0..1. */
  level: number;
  /** 0 idle, 1 attack, 2 decay, 3 sustain, 4 release, 5 fade. */
  stage: number;
  note: number;
}

export interface Meter {
  type: "meter";
  peak: [number, number];
  rms: [number, number];
  /** The meters' details: peak, RMS and loudness since reset, short-term loudness. */
  levels: LevelsView;
  active: number;
  voices: VoiceView[];
  errors: number;
  warnings: number;
  /** The engine track's parameter words as the engine got them in the last block: smoothed, then the LFO. */
  words: number[];
  /** The engine contract so far (websim's ws_contract bits, ws_contract_host bits, probe renders). */
  contract: number;
  contractHost: number;
  probes: number;
  /** The ABI log, when it changed. */
  log?: string;
  /** The tape ducker the engine left (0..1; effects on tape), and whether the sequencer plays. */
  ducker: number;
  playing: boolean;
  /** The step the sequencer plays, 0–15, or −1 stopped. */
  step: number;
}

export type FromWorklet =
  | {
      type: "loaded";
      ok: boolean;
      error?: string;
      /** Not loaded because the engine trapped while loading (initModule, init): a crash, not a refusal. */
      crashed?: boolean;
      isFx?: boolean;
      track?: number;
      voices?: number;
      tweakCount?: number;
      tableCells?: number;
      log?: string;
      /** The buffer the zoon effects on FX1 and FX2 asked for (bytes), −1 for a model. */
      fxMem?: [number, number];
    }
  | Meter
  /** A WebAssembly trap: the engine crashed. */
  | { type: "crash"; message: string }
  /** Any other exception: the lab's own error; the module stopped until the page loads it again. */
  | { type: "labError"; message: string }
  /** A message the worklet couldn't receive (a compiled module, in a browser that can't pass one): send the bytes. */
  | { type: "moduleRefused" }
  | { type: "print"; text: string };
