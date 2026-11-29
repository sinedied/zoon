/**
 * The reference state of an A/B run from the spare project's file (a fresh backup): what MIDI can't set but the
 * simulator must render with: tempo, mixer levels, FX1/FX2/master plugs and bytes, FX timing.
 */

import { DEFAULT_REFERENCE, type ReferenceState } from "./sequences.ts";

const GLOBAL_AT = 4;
const GLOBAL_SIZE = 568;
const PATTERN_SIZE = 21_392;
const SOUND_AT = 21_056;
const MIXER_AT = 512;
const TEMPO_AT = 516;

export const PLUG_DELAY = 34;
export const PLUG_REVERB = 35;
export const PLUG_FDNREVERB = 43;

export interface ProjectReference {
  reference: ReferenceState;
  /** Plug ids on the tracks the run uses (lead, bass, fx1, fx2, master). */
  plugs: Record<string, number>;
  /** What the simulator can't follow (another FX plug, an unusual mixer). */
  warnings: string[];
}

/** `pattern` 1–16. */
export function projectReference(data: Uint8Array, pattern = 1): ProjectReference {
  if (data.length < GLOBAL_AT + GLOBAL_SIZE + 16 * PATTERN_SIZE)
    throw new Error(`not a project (${data.length} bytes)`);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const g = GLOBAL_AT;
  const base = GLOBAL_AT + GLOBAL_SIZE + (pattern - 1) * PATTERN_SIZE;
  const plug = (t: number) => view.getUint32(base + t * 12, true);
  const bytes = (t: number) => Array.from(data.subarray(base + SOUND_AT + t * 18, base + SOUND_AT + t * 18 + 18));
  const warnings: string[] = [];
  const fx1 = plug(8);
  const fx2 = plug(9);
  if (fx1 !== PLUG_DELAY) warnings.push(`FX1 plays plug ${fx1}, not TE's delay (34): the simulator's FX1 is the delay`);
  if (fx2 !== PLUG_FDNREVERB && fx2 !== PLUG_REVERB)
    warnings.push(`FX2 plays plug ${fx2}: the simulator models fdnreverb (43) and reverb (35) only`);
  const reference: ReferenceState = {
    tempo: view.getUint16(g + TEMPO_AT, true) || DEFAULT_REFERENCE.tempo,
    mixer: {
      drum: data[g + MIXER_AT]!,
      synth: data[g + MIXER_AT + 1]!,
      punch: data[g + MIXER_AT + 2]!,
      master: data[g + MIXER_AT + 3]!,
    },
    tracks: { 8: bytes(8), 9: bytes(9), 11: bytes(11) },
    fx2: fx2 === PLUG_REVERB ? "reverb" : "fdnreverb",
    fxTiming: data[base + 9 * 12 + 5]!,
  };
  if (data[base + 8 * 12 + 5] !== reference.fxTiming)
    warnings.push("FX1 and FX2 have different FX timings: the simulator gives both FX2's");
  return { reference, plugs: { bass: plug(4), lead: plug(5), fx1, fx2, master: plug(11) }, warnings };
}
