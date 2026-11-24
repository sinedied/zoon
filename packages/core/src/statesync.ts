/**
 * StateSync, minimal and read-only: which project and pattern are active. The first `$00` hello of a StateSync
 * session makes the OP-Z send `$01`, then `$07` (play state: byte 17 = project × 16 + pattern, byte 19 = project),
 * `$0C` and part 0 of the active project's pattern bank (firmware 1.2.45; initially mapped in op-free
 * research/patterns.md §5).
 *
 * Nothing is written and the bank is not acked; initial hardware research observed the same behavior: the
 * OP-Z ends the session about 5 s after the last hello. A session still live from an earlier hello sends no new
 * `$07`; then this waits for it to expire and says hello again.
 */

import { OpzProtocolError, OpzTimeoutError } from "./errors.ts";
import { SERVER_ID } from "./session.ts";
import { decodeFrame, helloFrame } from "./sysex.ts";
import type { Clock, Transport } from "./transport.ts";

/** One-based, as on the device: project 1–10, pattern 1–16. */
export interface PlayState {
  project: number;
  pattern: number;
}

/** Seconds without hellos after which the OP-Z has surely ended a StateSync session (the notes measured 6.25). */
export const STATE_EXPIRY = 6.5;

/** The active project and pattern from a `$07` payload, or null if it is not one. */
export function decodePlayState(payload: Uint8Array): PlayState | null {
  if (payload.length !== 20) return null;
  const project = payload[19];
  if (project > 9) return null;
  return { project: project + 1, pattern: (payload[17] & 0x0f) + 1 };
}

export interface ReadPlayStateOptions {
  clock: Clock;
  clientId?: number;
  log?: (line: string) => void;
  /** Seconds to wait for the burst after a hello (default 3). */
  timeout?: number;
}

/** Read the play state; null if the OP-Z answers but sends none (a session still live after the wait). */
export async function readPlayState(transport: Transport, options: ReadPlayStateOptions): Promise<PlayState | null> {
  const { clock } = options;
  const clientId = options.clientId ?? SERVER_ID;
  const log = options.log ?? (() => {});
  const timeout = options.timeout ?? 3;
  let acked = false;
  let malformed = false;

  const take = async (ms: number): Promise<PlayState | null> => {
    const raw = await transport.receive(ms);
    if (raw === null) return null;
    let f: ReturnType<typeof decodeFrame>;
    try {
      f = decodeFrame(raw);
    } catch (e) {
      if (e instanceof OpzProtocolError) return null;
      throw e;
    }
    if (f.id === 0x01) acked = true;
    if (f.id !== 0x07) return null;
    const state = decodePlayState(f.payload);
    if (state === null) malformed = true;
    return state;
  };

  for (const attempt of [1, 2]) {
    let lastHello = Number.NEGATIVE_INFINITY;
    const end = clock.now() + timeout;
    while (clock.now() < end) {
      if (clock.now() - lastHello >= 1.0) {
        transport.send(helloFrame(clientId));
        lastHello = clock.now();
      }
      const state = await take(250);
      if (state !== null) {
        log(`play state: project ${state.project}, pattern ${state.pattern}`);
        return state;
      }
    }
    if (!acked) {
      throw new OpzTimeoutError(
        "Your OP-Z did not answer. Check that it is switched on (not in content mode), connected, and that teenage " +
          "engineering's OP-Z app is closed, then try again. Nothing was changed on your OP-Z.",
      );
    }
    if (malformed) {
      throw new OpzProtocolError("Your OP-Z reported its active project in a form this app does not understand.", {
        deviceChange: "none",
      });
    }
    if (attempt === 1) {
      log(`no play state (a state session is still live); waiting ${STATE_EXPIRY} s for it to end`);
      const until = clock.now() + STATE_EXPIRY;
      while (clock.now() < until) await take(250);
      acked = false;
    }
  }
  return null;
}
