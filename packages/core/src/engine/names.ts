/**
 * Engine names op-zoo must never use. On the OP-Z an engine is the file `engines/<name>.engine`: reusing a name would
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

/** The sibling project op-free's engines (a unit may carry both projects). Its test engines start with `opz_test_`. */
export const OP_FREE_ENGINE_NAMES: readonly string[] = [
  "8bit",
  "chip",
  "clouds",
  "dx",
  "echo",
  "ensemble",
  "filter",
  "fm2",
  "fmperc",
  "glue",
  "harmonizer",
  "hats",
  "kit",
  "lofi",
  "macro",
  "mallet",
  "modal",
  "pd",
  "plate",
  "pluck",
  "repeat",
  "resonator",
  "shift",
  "shimmer",
  "snap",
  "spring",
  "super",
  "swarm",
  "swirl",
  "sync",
  "table",
  "vowel",
];

/** Why a name can't be an op-zoo engine, or null when it can. */
export function engineNameProblem(name: string): string | null {
  if (!ENGINE_NAME_RE.test(name)) {
    return `engine name "${name}": 2–24 characters, lowercase letters, digits and _, starting with a letter`;
  }
  if (TE_ENGINE_NAMES.includes(name)) return `engine name "${name}" is a teenage engineering engine`;
  if (OP_FREE_ENGINE_NAMES.includes(name) || name.startsWith("opz_")) {
    return `engine name "${name}" is (or may become) an op-free engine`;
  }
  return null;
}
