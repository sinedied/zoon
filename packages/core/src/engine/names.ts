/**
 * Engine names zoon must never use. On the OP-Z an engine is the file `engines/<name>.engine`: reusing a name would
 * replace that engine on a unit that has it.
 */

import { ENGINE_NAME_RE } from "./manifest.ts";

/**
 * teenage engineering's engine files: the 21 shipped ones, `fmedit` (TE plug 66 points to it) and the unreleased ones
 * seen on some units (dev/sdk/memory-slots.md § TE's unreleased engines).
 */
export const TE_ENGINE_NAMES: readonly string[] = [
  "analoga",
  "bode",
  "chord",
  "chorus",
  "chorus2",
  "cluster",
  "crush",
  "delay",
  "digital",
  "dist",
  "dxfm",
  "electric",
  "ep",
  "fdnreverb",
  "fm003b",
  "fmedit",
  "fmedit2",
  "lead",
  "ministringshort",
  "organ",
  "reverb",
  "sampleplayergain",
  "saw013a",
  "swirl",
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
