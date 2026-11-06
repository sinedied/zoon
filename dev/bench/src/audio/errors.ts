/** What an exception in the AudioWorklet means. Pure: no worklet globals but WebAssembly. */

export interface WorkletError {
  /** `engine`: a WebAssembly trap (unreachable, out-of-bounds memory…), what reboots an OP-Z; `bench`: anything else. */
  kind: "engine" | "bench";
  message: string;
}

export function workletError(e: unknown): WorkletError {
  const message = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  return { kind: e instanceof WebAssembly.RuntimeError ? "engine" : "bench", message };
}
