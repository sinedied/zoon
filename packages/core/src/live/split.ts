/**
 * One link, two readers: StateSync frames (`$00`–`$1B`) to a live session, everything else (the file service) to an
 * `Opz`, so `plugs.json` can be read while the screen stays live. Pull-based: a reader waiting pulls the next frame
 * from the link and queues it for whichever side it belongs to (no background loop: it runs on a virtual clock too).
 */

import { isTeFrame } from "../sysex.ts";
import { realClock, type Transport } from "../transport.ts";
import { SS_LAST } from "./messages.ts";

type Side = "live" | "files";

/** Frames kept per side while nobody reads it. */
const QUEUE_MAX = 4096;
/** The longest one pull waits, so a reader with a shorter timeout isn't held long by another's. */
const PULL_MS = 50;

export interface SplitTransport {
  live: Transport;
  files: Transport;
}

export function splitStateSync(base: Transport): SplitTransport {
  const clock = base.clock ?? realClock;
  const queues: Record<Side, Uint8Array[]> = { live: [], files: [] };
  const closed: Record<Side, boolean> = { live: false, files: false };
  let inflight: Promise<void> | null = null;

  const sideOf = (raw: Uint8Array): Side => (isTeFrame(raw) && raw[5]! <= SS_LAST ? "live" : "files");

  const pull = (ms: number): Promise<void> => {
    inflight ??= base
      .receive(ms)
      .then((raw) => {
        if (raw === null) return;
        const side = sideOf(raw);
        if (closed[side]) return;
        const q = queues[side];
        q.push(raw);
        if (q.length > QUEUE_MAX) q.shift();
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  };

  const reader = (side: Side): Transport => ({
    get clock() {
      return base.clock;
    },
    get pendingBytes() {
      return base.pendingBytes;
    },
    send: (message) => base.send(message),
    async receive(timeoutMs) {
      const end = clock.now() + Math.max(0, timeoutMs) / 1000;
      for (;;) {
        if (closed[side]) return null;
        const next = queues[side].shift();
        if (next !== undefined) return next;
        const left = (end - clock.now()) * 1000;
        if (left <= 0) return null;
        await pull(Math.max(1, Math.min(left, PULL_MS)));
      }
    },
    close() {
      closed[side] = true;
      queues[side].length = 0;
    },
  });

  return { live: reader("live"), files: reader("files") };
}
