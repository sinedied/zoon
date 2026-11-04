/** Messages between the page (engine-host.ts) and the AudioWorklet (worklet.ts). */

export type InputKind = "silence" | "saw" | "noise" | "loop" | "keys";

export type ToWorklet =
  | {
      type: "load";
      bytes: ArrayBuffer;
      track: number;
      /** The engine track's 18 bytes. */
      params: number[];
      /** Other tracks' bytes by track index (FX1, FX2 sends). */
      tracks: Record<number, number[]>;
      /** Tweak values in table order. */
      tweaks: number[];
      input: InputKind;
    }
  | { type: "note"; note: number; velocity: number }
  | { type: "param"; track?: number; index: number; value: number }
  | { type: "tweak"; index: number; value: number }
  | { type: "bend"; cents: number }
  | { type: "input"; kind: InputKind }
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
