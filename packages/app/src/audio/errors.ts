/** What an exception in the AudioWorklet means. Pure: no worklet globals but WebAssembly. */

export interface WorkletError {
  /**
   * `engine`: what reboots an OP-Z: a WebAssembly trap (unreachable, out-of-bounds memory, a C stack overflow, which
   * traps with the stack first in memory) or the call stack overflowing (deep recursion in the engine); `lab`:
   * anything else (zoon's own code: the lab's or the app player's worklet).
   */
  kind: "engine" | "lab";
  message: string;
}

/** The worklet's own code doesn't recurse: a call-stack overflow there comes from the engine. */
const isStackOverflow = (e: unknown) => e instanceof RangeError && /call stack/i.test(e.message);

export function workletError(e: unknown): WorkletError {
  const message = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  return { kind: e instanceof WebAssembly.RuntimeError || isStackOverflow(e) ? "engine" : "lab", message };
}
