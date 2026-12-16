/**
 * The OP-Z's 14 step components, in the order TE's app shows them (three groups: trig, variation, special), each with
 * the bit it takes in a step's component mask and the setting it uses (`PatternStep.settings[bit]`) [code app:
 * `PlayStyleFlagMap`, `UIStepComponentPanel`]. The names are TE's (its guide), the lines zoon's.
 */

import type { PatternStep } from "../formats/pattern.ts";

export type ComponentGroup = "trig" | "variation" | "special";

export interface StepComponent {
  name: string;
  group: ComponentGroup;
  /** Its bit in the step's mask, and its setting's index. */
  bit: number;
  /** One line about what it does. */
  text: string;
}

export const STEP_COMPONENTS: readonly StepComponent[] = [
  { name: "pulse", group: "trig", bit: 0, text: "Repeats the step's trig 1–9 times each cycle." },
  { name: "hold", group: "trig", bit: 10, text: "Holds the trig for 1–9 ticks each cycle." },
  { name: "multiply", group: "trig", bit: 8, text: "Plays the trig several times inside the step." },
  { name: "velocity", group: "trig", bit: 3, text: "Changes the step's velocity." },
  { name: "ramp up", group: "trig", bit: 4, text: "Moves the notes up, over a range of 1–9." },
  { name: "ramp down", group: "trig", bit: 5, text: "Moves the notes down, over a range of 1–9." },
  { name: "random", group: "variation", bit: 6, text: "Plays random notes within a range." },
  { name: "glide", group: "variation", bit: 7, text: "Glides into the step's note." },
  { name: "sweep", group: "variation", bit: 9, text: "Sweeps the track's parameters over the step." },
  { name: "tonality", group: "variation", bit: 11, text: "Moves the notes into another tonality." },
  { name: "jump", group: "variation", bit: 2, text: "Jumps to another step." },
  { name: "p-spark", group: "special", bit: 1, text: "Skips the parameter locks every 1–9 bars." },
  { name: "c-spark", group: "special", bit: 13, text: "Skips the other components every 1–9 bars." },
  { name: "t-spark", group: "special", bit: 12, text: "Skips the trig every 1–9 bars." },
];

export interface StepComponentView extends StepComponent {
  on: boolean;
  /** Its setting (0–255) on this step. */
  value: number;
}

/** A step's components in TE's order, each set or not, with its setting. */
export function stepComponents(step: Pick<PatternStep, "components" | "settings">): StepComponentView[] {
  return STEP_COMPONENTS.map((c) => ({
    ...c,
    on: ((step.components >> c.bit) & 1) === 1,
    value: step.settings[c.bit] ?? 0,
  }));
}
