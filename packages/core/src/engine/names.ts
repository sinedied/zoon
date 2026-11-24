/**
 * Engine names zoon must never use. On the OP-Z an engine is the file `engines/<name>.engine`: reusing a name would
 * replace that engine on a unit that has it.
 */

import { ENGINE_NAME_RE } from "./manifest.ts";

/** teenage engineering's engine files (the 21 shipped ones and one unreleased name seen on devices). */
export const TE_ENGINE_NAMES: readonly string[] = [
  "analoga",
  "chord",
  "chorus",
  "chorus2",
  "cluster",
  "crush",
  "delay",
  "digital",
  "dist",
  "electric",
  "ep",
  "fdnreverb",
  "fm003b",
  "fmedit",
  "ministringshort",
  "organ",
  "reverb",
  "sampleplayergain",
  "saw013a",
  "synthsampler",
  "tapetwo",
  "volt",
];

/** Why a name can't be a zoon engine, or null when it can. */
export function engineNameProblem(name: string): string | null {
  if (!ENGINE_NAME_RE.test(name)) {
    return `engine name "${name}": 2–24 characters, lowercase letters, digits and _, starting with a letter`;
  }
  if (TE_ENGINE_NAMES.includes(name)) return `engine name "${name}" is a teenage engineering engine`;
  return null;
}
