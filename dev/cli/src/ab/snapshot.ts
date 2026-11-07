/**
 * A read-only snapshot of the OP-Z before an A/B run: packages/core's quick backup (the active project, both settings
 * files, the ten projects) over its file-service SysEx, which reads only. Saved as an op-zoo backup zip the app can
 * restore from with its normal flow (backed up, diffed, confirmed, verified). Nothing here writes to the OP-Z: the
 * MIDI link carries only what quickBackup's reads send, and none of opz ab's own MIDI goes through it.
 */

import { backupToZip, MessageQueue, Opz, projectPath, quickBackup } from "@op-zoo/core";
import { DeviceError, midiModule, pickPort } from "./devices.ts";

export interface Snapshot {
  zip: Uint8Array;
  /** Project files by number (1–10), as read now. */
  projects: Map<number, Uint8Array>;
  inPort: string;
  outPort: string;
}

export async function snapshot(match: string | undefined, log: (line: string) => void): Promise<Snapshot> {
  const { Input, Output } = await midiModule();
  const out = new Output();
  const inp = new Input();
  const outNames = Array.from({ length: out.getPortCount() }, (_, i) => out.getPortName(i));
  const inNames = Array.from({ length: inp.getPortCount() }, (_, i) => inp.getPortName(i));
  const o = pickPort(outNames, match);
  const i = pickPort(inNames, match);
  const queue = new MessageQueue((m) => out.sendMessage(Array.from(m)));
  inp.ignoreTypes(false, true, true);
  inp.on("message", (_dt, bytes) => queue.feed(Uint8Array.from(bytes)));
  inp.openPort(i);
  out.openPort(o);
  const opz = new Opz(queue, { log });
  try {
    const backup = await quickBackup(opz, {
      app: "op-zoo opz ab",
      label: "before an opz ab run",
      onProgress: (p) => {
        if (p.phase === "backup") log(`read ${p.done} of ${p.total} (settings, then projects 1–10)`);
      },
    });
    const projects = new Map<number, Uint8Array>();
    for (let n = 1; n <= 10; n++) {
      const data = backup.files.get(projectPath(n));
      if (data) projects.set(n, data);
    }
    if (projects.size !== 10) throw new DeviceError(`the snapshot holds ${projects.size} of 10 projects`);
    return { zip: backupToZip(backup), projects, inPort: inNames[i]!, outPort: outNames[o]! };
  } finally {
    await opz.close().catch(() => {});
    inp.closePort();
    out.closePort();
  }
}
