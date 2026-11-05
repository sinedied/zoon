/** Messages between the page (engine-host.ts) and the AudioWorklet (worklet.ts). */

export type InputKind = "silence" | "saw" | "noise" | "loop" | "keys";

import type { Fx2Model } from "../model/params.ts";

/** The OS chain after the engine (host.h): on/off, the plug's flags, tempo, FX1/FX2 timing, mixer levels, FX2's
 * model. */
export interface ChainSettings {
  on: boolean;
  plugFlags: number;
  tempo: number;
  /** FX timing of FX1 and FX2 (0..23). */
  fxTiming: [number, number];
  /** drum, synth, punch, master */
  mixer: number[];
  /** FX2's model: TE's fdnreverb (default) or reverb. */
  fx2: Fx2Model;
}

export type ToWorklet =
  | {
      type: "load";
      bytes: ArrayBuffer;
      track: number;
      /** The engine track's 18 bytes. */
      params: number[];
      /** Other tracks' bytes by track index (FX1, FX2, master; the lead's sends for an effect). */
      tracks: Record<number, number[]>;
      /** Tweak values in table order. */
      tweaks: number[];
      input: InputKind;
      chain: ChainSettings;
    }
  | { type: "note"; note: number; velocity: number }
  | { type: "param"; track?: number; index: number; value: number }
  | { type: "tweak"; index: number; value: number }
  | { type: "bend"; cents: number }
  | { type: "input"; kind: InputKind }
  | { type: "chain"; on: boolean }
  | { type: "mixer"; group: number; value: number }
  | { type: "tempo"; bpm: number }
  | { type: "fxTiming"; track: number; index: number }
  | { type: "fx2Model"; model: Fx2Model }
  | { type: "panic" };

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
  active: number;
  voices: VoiceView[];
  errors: number;
  warnings: number;
  /** The engine track's smoothed parameter words (what the engine reads, after the LFO when the host models it). */
  words: number[];
  /** The engine contract so far (websim's ws_contract bits, ws_contract_host bits, probe renders). */
  contract: number;
  contractHost: number;
  probes: number;
  /** The ABI log, when it changed. */
  log?: string;
}

export type FromWorklet =
  | {
      type: "loaded";
      ok: boolean;
      error?: string;
      isFx?: boolean;
      track?: number;
      voices?: number;
      tweakCount?: number;
      log?: string;
    }
  | Meter
  | { type: "crash"; message: string }
  | { type: "print"; text: string };
