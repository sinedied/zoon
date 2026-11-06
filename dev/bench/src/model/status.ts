/** The nav bar's one-dot summary of the build and the checks. Pure: no DOM. */

import type { BuildResult } from "./engines.ts";

export type StatusTone = "" | "green" | "yellow" | "red";

export interface StatusInput {
  building: boolean;
  build: BuildResult | null;
  /** The engine refused to load (initModule), or crashed in the browser. */
  refused?: string;
  crash?: string | null;
  /** The bench's own error (not the engine's). */
  benchError?: string | null;
  abiErrors: number;
  abiWarnings: number;
  /** Engine-contract findings. */
  contract: number;
}

const n = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * Red for what breaks (the build, the engine refusing to load or crashing, ABI errors), yellow for what to look at
 * (engine-contract findings, ABI warnings), green when all is well; neutral while building or before the first build.
 */
export function benchStatus(s: StatusInput): { tone: StatusTone; text: string } {
  if (s.building) return { tone: "", text: "building…" };
  if (!s.build) return { tone: "", text: "not built" };
  if (!s.build.ok) return { tone: "red", text: s.build.missing ? "no toolchain" : "build failed" };
  if (s.refused) return { tone: "red", text: "engine refused" };
  if (s.crash) return { tone: "red", text: "crashed" };
  if (s.benchError) return { tone: "red", text: "bench error" };
  if (s.abiErrors) return { tone: "red", text: n(s.abiErrors, "ABI error") };
  if (s.contract) return { tone: "yellow", text: n(s.contract, "contract warning") };
  if (s.abiWarnings) return { tone: "yellow", text: n(s.abiWarnings, "ABI warning") };
  return { tone: "green", text: "ok" };
}
