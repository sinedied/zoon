/**
 * Full backups and restores through the OP-Z's content-mode disk (Chrome/Edge on a computer).
 * Backup: USB part (settings + projects) → switch to disk mode → pick the disk → read samples and config → save.
 * Restore (disk part): pick the disk → plan → confirm → write + read back → eject; then the USB part from the backup.
 */

import {
  addDiskToBackup,
  type Backup,
  type DeviceSettings,
  type DiskDir,
  type DiskRestorePlan,
  planDiskRestore,
  quickBackup,
  runDiskRestore,
} from "@op-zoo/core";
import { getMeta, setMeta } from "../services/backup-db.ts";
import { APP_ID, type AppController, backupSteps, message } from "../state/app.ts";

type Picker = (options: { id?: string; mode: "read" | "readwrite"; startIn?: unknown }) => Promise<DiskDir>;

function picker(): Picker | null {
  const pick = (globalThis as { showDirectoryPicker?: Picker }).showDirectoryPicker;
  return typeof pick === "function" ? pick.bind(globalThis) : null;
}

/** The demo has no Finder: eject its disk right after use so it is back in normal mode. */
export function ejectDemo(app: AppController): void {
  if (!app.demo?.inContentMode) return;
  app.demo.eject();
  app.log("demo: disk ejected, the demo OP-Z imported it and restarted in normal mode");
}

/** Plain lines for the disk review. */
export function diskLines(plan: DiskRestorePlan): string[] {
  const lines = plan.writes.map((w) => {
    const name = w.path.slice(w.path.lastIndexOf("/") + 1);
    if (w.kind === "user-sample") {
      const folder = w.path.split("/").slice(-3, -1).join(" ");
      return `Your sample ${name} → ${folder}${w.replaces.length ? ` (replaces ${w.replaces.join(", ")})` : ""}.`;
    }
    return w.kind === "project" ? `Project file ${name} is replaced.` : `Settings file ${name} is replaced.`;
  });
  if (plan.unchanged.length) lines.push(`${plan.unchanged.length} files already match the backup.`);
  if (plan.writes.length === 0) lines.push("Nothing to write: the disk already matches the backup.");
  return lines;
}

/** Picks the OP-Z disk (the demo's in-memory disk when on the demo). Chrome remembers the last folder. */
export async function pickDisk(app: AppController, mode: "read" | "readwrite"): Promise<DiskDir | null> {
  if (app.state.connection.via === "demo" && app.demo) return app.demo.disk as DiskDir;
  const pick = picker();
  if (!pick) throw new Error("This browser can't open the OP-Z disk. Use Chrome or Edge on a computer.");
  try {
    const handle = await pick({ id: "op-z-disk", mode });
    await setMeta("disk-name", handle.name);
    return handle;
  } catch (e) {
    if ((e as DOMException).name === "AbortError") return null;
    throw e;
  }
}

export async function lastDiskName(): Promise<string | undefined> {
  return getMeta<string>("disk-name");
}

/** Step 1 of a full backup: the USB part, kept in memory until the disk part is added. */
export async function fullBackupUsbPart(app: AppController, label: string): Promise<Backup | null> {
  const opz = app.opz;
  if (!opz)
    throw new Error("Connect the OP-Z over USB first: the disk alone doesn't know which sound sits in which slot.");
  const job = app.startJob("disk", "full backup · usb part", backupSteps());
  try {
    const backup = await app.exclusive(() =>
      quickBackup(opz, {
        label,
        app: APP_ID,
        engines: app.engineFor,
        onProgress: (p) => app.progress(job.id, p.file, p.phase, p.done, p.total),
      }),
    );
    app.finishJob(job.id, "usb part done · now switch the OP-Z to disk mode");
    return backup;
  } catch (e) {
    app.failJob(job.id, e);
    return null;
  }
}

/** Experimental: asks the OP-Z to restart into content mode (hidden text command). */
export async function switchToDiskMode(app: AppController): Promise<void> {
  const opz = app.opz;
  if (!opz) throw new Error("Not connected.");
  await opz.textCommand("restart-into-content");
  app.log("sent restart-into-content; the OP-Z restarts as a disk");
  if (app.state.connection.via === "usb") await app.disconnect();
}

/** Step 2 of a full backup: read the disk and save the full backup. */
export async function fullBackupDiskPart(app: AppController, usbPart: Backup, disk: DiskDir): Promise<string | null> {
  const job = app.startJob("disk", "full backup · disk part", [
    { key: "samples", label: "samples", state: "off" },
    { key: "config", label: "config", state: "off" },
  ]);
  try {
    const full = await addDiskToBackup(usbPart, disk, {
      onProgress: (p) => app.progress(job.id, p.file, p.phase, p.done, p.total),
    });
    const record = await app.storeBackup(full);
    ejectDemo(app);
    app.finishJob(
      job.id,
      app.demo ? "full backup saved · the demo OP-Z ejected its disk" : "full backup saved · eject the OP-Z disk",
      record.id,
    );
    app.toast("Full backup saved", "ok");
    return record.id;
  } catch (e) {
    app.failJob(job.id, e);
    return null;
  }
}

/**
 * Plans the disk half of a full restore. `current` must be what the OP-Z holds now (the settings read over USB just
 * before switching to disk mode, by the safety backup or on their own): a sample on the OP-Z that the backup doesn't
 * have must never lose its slot, or the OP-Z deletes it on eject.
 */
export async function planDiskPart(
  app: AppController,
  backupId: string,
  disk: DiskDir,
  current: DeviceSettings,
): Promise<{ backup: Backup; plan: DiskRestorePlan }> {
  const backup = await app.loadBackup(backupId);
  if (backup.manifest.kind !== "full") throw new Error("Only a full backup has the samples and config to put back.");
  const plan = await planDiskRestore(disk, backup, current);
  return { backup, plan };
}

export async function runDiskPart(app: AppController, disk: DiskDir, plan: DiskRestorePlan): Promise<boolean> {
  const job = app.startJob("disk", "restoring the disk part", [
    { key: "samples", label: "samples", state: "off" },
    { key: "config", label: "config", state: "off" },
    { key: "projects", label: "projects", state: "off" },
  ]);
  try {
    await runDiskRestore(disk, plan, { onProgress: (p) => app.progress(job.id, p.file, p.phase, p.done, p.total) });
    ejectDemo(app);
    app.finishJob(job.id, "written and read back · eject the disk, then restore the backup over usb");
    return true;
  } catch (e) {
    app.failJob(job.id, e);
    app.log(`disk restore stopped: ${message(e)}`);
    return false;
  }
}
