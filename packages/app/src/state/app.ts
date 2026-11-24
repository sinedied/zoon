/**
 * The app controller: one state object, every user action. No DOM here except the browser services it calls
 * (MIDI, IndexedDB, file pickers); components render the state and call these actions.
 *
 * Device safety model (dev/docs/README.md): every write is preceded by an automatic backup (on by default; the user
 * may turn it off in this browser, then plans start from settings read fresh from the OP-Z), shown as a diff,
 * confirmed, verified by reading back, and rolled back on failure. The package does verify/rollback; this layer
 * guarantees the backup-first and confirm steps and runs one device operation at a time.
 */

import catalog from "virtual:zoon-catalog";
import {
  type Backup,
  type BackupManifest,
  backupFromZip,
  backupToZip,
  type DeviceSettings,
  type EngineBundle,
  Opz,
  quickBackup,
  snapshotFromBackup,
} from "@zoon/core";
import type { StepLight } from "../components/oz-steps.ts";
import {
  type BackupRecord,
  backupId,
  deleteBackup,
  getBackupZip,
  listBackups,
  renameBackup,
  requestPersistence,
  type StorageUsage,
  saveBackup,
  storageUsage,
} from "../services/backup-db.ts";
import { bundleFromCatalog, catalogByPlugId } from "../services/catalog.ts";
import { createDemoDevice, type DemoDevice } from "../services/demo.ts";
import { download, pickZip, share, zipFileName } from "../services/files.ts";
import { type LastSetup, loadLastSetup, saveLastSetup } from "../services/last-setup.ts";
import { listPorts, type MidiLink, openPort, requestMidi } from "../services/midi.ts";
import { type Capabilities, detectCapabilities } from "../services/platform.ts";
import { loadSafetyBackup, saveSafetyBackup } from "../services/prefs.ts";
import { Store } from "./store.ts";

export const APP_ID = `zoon ${__APP_VERSION__}`;

export interface Connection {
  status: "off" | "connecting" | "on" | "error";
  via?: "usb" | "demo";
  name?: string;
  error?: string;
}

export interface LiveDevice {
  settings: DeviceSettings;
  active: { project: number; pattern: number } | null;
  readAt: string;
}

export interface Job {
  id: number;
  kind: "backup" | "read" | "restore" | "install" | "disk" | "import";
  title: string;
  steps: StepLight[];
  phase: string;
  status: "running" | "done" | "error";
  error?: string;
  /** The backup this job produced (backup) or used (restore). */
  backupId?: string;
}

export interface Toast {
  id: number;
  text: string;
  tone: "ok" | "info" | "error";
}

export interface LogLine {
  at: number;
  text: string;
}

export interface AppState {
  caps: Capabilities;
  connection: Connection;
  device: LiveDevice | null;
  backups: BackupRecord[];
  backupsLoaded: boolean;
  job: Job | null;
  toast: Toast | null;
  usage: StorageUsage | null;
  log: LogLine[];
  /** The connection sheet is open. */
  connectOpen: boolean;
  /** Back up the OP-Z before every change (remembered in this browser). */
  safetyBackup: boolean;
  /** The slot layout as last seen (a USB read kept in this browser, else the newest backup): shown while away. */
  lastSetup: LastSetup | null;
}

const LOG_LIMIT = 400;
let counter = 0;

export class AppController {
  readonly store = new Store<AppState>({
    caps: detectCapabilities(),
    connection: { status: "off" },
    device: null,
    backups: [],
    backupsLoaded: false,
    job: null,
    toast: null,
    usage: null,
    log: [],
    connectOpen: false,
    safetyBackup: loadSafetyBackup(),
    lastSetup: null,
  });

  #opz: Opz | null = null;
  #link: MidiLink | null = null;
  #demo: DemoDevice | null = null;
  #busy = false;

  get state(): AppState {
    return this.store.value;
  }

  get opz(): Opz | null {
    return this.#opz;
  }

  get demo(): DemoDevice | null {
    return this.#demo;
  }

  get busy(): boolean {
    return this.#busy;
  }

  async init(): Promise<void> {
    try {
      const kept = await loadLastSetup();
      if (kept && !this.state.lastSetup) this.store.set({ lastSetup: kept });
    } catch (e) {
      this.log(`couldn't read the last slot layout: ${message(e)}`);
    }
    await this.refreshBackups();
  }

  /** Until a USB read is kept, the newest backup's slots stand for the last setup (following the backup list). */
  async #setupFromBackup(): Promise<void> {
    const readKept = () => this.state.lastSetup?.from === "opz";
    if (readKept()) return;
    const newest = this.state.backups[0];
    if (!newest) {
      if (this.state.lastSetup) this.store.set({ lastSetup: null });
      return;
    }
    if (this.state.lastSetup?.backupId === newest.id) return;
    try {
      const { settings } = snapshotFromBackup(await this.loadBackup(newest.id));
      if (readKept() || this.state.backups[0]?.id !== newest.id) return;
      const { slotMap, plugsFile } = settings;
      this.store.set({ lastSetup: { slotMap, plugsFile, at: newest.createdAt, from: "backup", backupId: newest.id } });
    } catch (e) {
      this.log(`couldn't read the slots of the newest backup: ${message(e)}`);
    }
  }

  /** What the OP-Z holds now; a USB read is also kept as the last setup. */
  #setDevice(device: LiveDevice): void {
    if (this.state.connection.via !== "usb") {
      this.store.set({ device });
      return;
    }
    const { slotMap, plugsFile } = device.settings;
    this.store.set({ device, lastSetup: { slotMap, plugsFile, at: device.readAt, from: "opz" } });
    saveLastSetup(device.settings, device.readAt).catch((e) =>
      this.log(`couldn't keep the slot layout: ${message(e)}`),
    );
  }

  log = (text: string): void => {
    this.store.set((s) => ({ log: [...s.log.slice(-(LOG_LIMIT - 1)), { at: Date.now(), text }] }));
  };

  toast(text: string, tone: Toast["tone"] = "info"): void {
    const toast = { id: ++counter, text, tone };
    this.store.set({ toast });
    setTimeout(() => {
      if (this.state.toast?.id === toast.id) this.store.set({ toast: null });
    }, 4200);
  }

  // ── connection ────────────────────────────────────────────────────────────

  openConnect(): void {
    this.store.set({ connectOpen: true });
  }

  closeConnect(): void {
    this.store.set({ connectOpen: false });
  }

  async connectUsb(): Promise<void> {
    await this.disconnect();
    this.store.set({ connection: { status: "connecting", via: "usb" } });
    try {
      const access = await requestMidi();
      const ports = listPorts(access);
      const port = ports.find((p) => p.isOpz) ?? (ports.length === 1 ? ports[0] : undefined);
      if (!port) {
        throw new Error(
          ports.length === 0
            ? "No MIDI device found. Plug the OP-Z in with a USB-C data cable, switch it on normally (not in disk mode), then try again."
            : `No OP-Z among the MIDI devices (${ports.map((p) => p.name).join(", ")}). Check the cable and that the OP-Z is on.`,
        );
      }
      const link = await openPort(access, port);
      link.onLost(() => {
        if (this.#link === link) {
          this.#teardown();
          this.store.set({ connection: { status: "off" }, device: null });
          this.toast("OP-Z disconnected", "info");
        }
      });
      this.#link = link;
      this.#opz = new Opz(link.transport, { log: this.log });
      this.log(`connected over usb: ${link.name}`);
      this.store.set({ connection: { status: "on", via: "usb", name: link.name } });
    } catch (e) {
      this.#teardown();
      this.store.set({ connection: { status: "error", via: "usb", error: message(e) } });
    }
  }

  async connectDemo(): Promise<void> {
    await this.disconnect();
    this.store.set({ connection: { status: "connecting", via: "demo" } });
    this.#demo = createDemoDevice();
    this.#opz = new Opz(this.#demo.transport, { log: this.log });
    this.log("connected to the demo OP-Z (in this page, nothing leaves the browser)");
    this.store.set({ connection: { status: "on", via: "demo", name: "demo op-z" } });
  }

  async disconnect(): Promise<void> {
    if (!this.#opz) return;
    try {
      await this.#opz.close();
    } catch {
      // closing a session the device already dropped is fine
    }
    this.#teardown();
    this.store.set({ connection: { status: "off" }, device: null });
  }

  #teardown(): void {
    this.#link?.close();
    this.#link = null;
    this.#opz = null;
    this.#demo = null;
  }

  /**
   * Reads the slot map and the plugs: what the Sounds view shows. The open project is not read here: the OP-Z sends
   * it only to a new state session, and a second one within ~5 s has to wait for the first to expire. It comes with
   * every backup instead.
   */
  async readDevice(): Promise<LiveDevice | null> {
    const opz = this.#opz;
    if (!opz) return null;
    return this.#exclusive(async () => {
      try {
        const settings = await opz.readSettings();
        const device = { settings, active: this.state.device?.active ?? null, readAt: new Date().toISOString() };
        this.#setDevice(device);
        return device;
      } catch (e) {
        this.store.set({ connection: { ...this.state.connection, status: "error", error: message(e) } });
        return null;
      }
    });
  }

  // ── backups ───────────────────────────────────────────────────────────────

  async refreshBackups(): Promise<void> {
    try {
      const [backups, usage] = await Promise.all([listBackups(), storageUsage()]);
      this.store.set({ backups, usage, backupsLoaded: true });
    } catch (e) {
      this.store.set({ backupsLoaded: true });
      this.toast(`Couldn't read stored backups: ${message(e)}`, "error");
    }
    await this.#setupFromBackup();
  }

  /** The engines zoon can put back: the embedded catalog plus the ones stored in older backups. */
  engineFor = (plugId: number): EngineBundle | undefined => {
    const entry = catalogByPlugId(catalog, plugId);
    return entry ? bundleFromCatalog(entry) : undefined;
  };

  /** One tap: settings + the 10 projects over MIDI, saved in this browser. */
  async backupNow(label = "", auto = false): Promise<BackupRecord | null> {
    const opz = this.#opz;
    if (!opz) {
      this.toast("Connect the OP-Z first", "info");
      return null;
    }
    const job = this.#startJob("backup", auto ? "safety backup" : "backing up", backupSteps());
    return this.#exclusive(async () => {
      try {
        const backup = await quickBackup(opz, {
          label,
          app: APP_ID,
          engines: this.engineFor,
          onProgress: (p) => this.#progress(job.id, p.file, p.phase, p.done, p.total),
        });
        const snapshot = snapshotFromBackup(backup);
        this.#setDevice({ settings: snapshot.settings, active: snapshot.active, readAt: backup.manifest.createdAt });
        const record = await this.#store(backup, auto);
        this.#finishJob(job.id, auto ? "safety backup saved" : "backed up", record.id);
        if (!auto) this.toast("Backed up", "ok");
        void requestPersistence();
        return record;
      } catch (e) {
        this.#failJob(job.id, e);
        return null;
      }
    }, true);
  }

  /** Turns the backup before every change on or off, remembered in this browser. */
  setSafetyBackup(on: boolean): void {
    saveSafetyBackup(on);
    this.store.set({ safetyBackup: on });
    this.log(on ? "safety backup on: every change backs up the OP-Z first" : "safety backup off");
  }

  /**
   * What a change plans from when the safety backup is off: the slot map and the plug list, read now. Nothing is
   * saved; the projects and the open project are not read.
   */
  async readSettingsNow(): Promise<DeviceSettings | null> {
    const opz = this.#opz;
    if (!opz) {
      this.toast("Connect the OP-Z first", "info");
      return null;
    }
    const job = this.#startJob("read", "reading the op-z", readSteps(), "reading the slot map…");
    return this.#exclusive(async () => {
      try {
        const settings = await opz.readSettings((p) => this.#progress(job.id, p.file, p.phase, p.done, p.total));
        this.#setDevice({ settings, active: this.state.device?.active ?? null, readAt: new Date().toISOString() });
        this.#finishJob(job.id, "read");
        return settings;
      } catch (e) {
        this.#failJob(job.id, e);
        return null;
      }
    }, true);
  }

  async #store(backup: Backup, auto = false): Promise<BackupRecord> {
    const zip = backupToZip(backup);
    const m = backup.manifest;
    const record: BackupRecord = {
      id: backupId(new Date(m.createdAt)),
      label: m.label,
      kind: m.kind,
      createdAt: m.createdAt,
      size: zip.byteLength,
      manifest: m,
      auto,
    };
    await saveBackup(record, zip);
    await this.refreshBackups();
    return record;
  }

  async loadBackup(id: string): Promise<Backup> {
    return backupFromZip(await getBackupZip(id));
  }

  async rename(id: string, label: string): Promise<void> {
    await renameBackup(id, label.trim());
    await this.refreshBackups();
  }

  async remove(id: string): Promise<void> {
    await deleteBackup(id);
    await this.refreshBackups();
    this.toast("Backup deleted", "info");
  }

  async exportBackup(record: BackupRecord, how: "download" | "share"): Promise<void> {
    const zip = await getBackupZip(record.id);
    const name = zipFileName(record.label, record.createdAt);
    if (how === "share") {
      if (await share(zip, name, `zoon backup ${record.label || record.createdAt}`)) this.toast("Shared", "ok");
    } else {
      download(zip, name);
    }
  }

  /** Adds a backup zip from the device's files (validated: format, every file's size and hash). */
  async importBackup(file?: File | null): Promise<BackupRecord | null> {
    const picked = file ?? (await pickZip());
    if (!picked) return null;
    try {
      const backup = await backupFromZip(new Uint8Array(await picked.arrayBuffer()));
      const existing = this.state.backups.find(
        (b) => b.createdAt === backup.manifest.createdAt && b.label === backup.manifest.label,
      );
      if (existing) {
        this.toast("That backup is already here", "info");
        return existing;
      }
      const record = await this.#store(backup);
      this.toast("Backup added", "ok");
      return record;
    } catch (e) {
      this.toast(`Not added: ${message(e)}`, "error");
      return null;
    }
  }

  // ── jobs ─────────────────────────────────────────────────────────────────

  async #exclusive<T>(task: () => Promise<T>, force = false): Promise<T> {
    if (this.#busy && !force) throw new Error("The OP-Z is busy with another operation.");
    const wasBusy = this.#busy;
    this.#busy = true;
    try {
      return await task();
    } finally {
      this.#busy = wasBusy;
    }
  }

  #startJob(kind: Job["kind"], title: string, steps: StepLight[], phase?: string): Job {
    // Most flows start by asking which project is open; the OP-Z can take a few seconds to answer that.
    const job: Job = {
      id: ++counter,
      kind,
      title,
      steps,
      phase: phase ?? "asking the OP-Z which project is open…",
      status: "running",
    };
    this.store.set({ job });
    return job;
  }

  #lastProgress = { key: "", at: 0 };

  /**
   * Lights the step that matches the file being transferred (a step keyed by its exact path, else by stepKeyFor);
   * earlier steps go green. Throttled to ~10 fps.
   */
  #progress(jobId: number, file: string | undefined, phase: string, done: number, total: number): void {
    const job = this.state.job;
    if (!job || job.id !== jobId) return;
    const key = file ? (job.steps.some((s) => s.key === file) ? file : stepKeyFor(file)) : null;
    const now = performance.now();
    const finished = total > 0 && done >= total;
    if (key === this.#lastProgress.key && !finished && now - this.#lastProgress.at < 100) return;
    this.#lastProgress = { key: key ?? "", at: now };
    const index = key ? job.steps.findIndex((s) => s.key === key) : -1;
    const steps =
      index < 0
        ? job.steps
        : job.steps.map((s, i): StepLight => {
            if (i < index) return s.state === "skip" ? s : { ...s, state: "done" };
            if (i === index) return { ...s, state: total > 0 && done >= total ? "done" : "active" };
            return s;
          });
    const pct = total > 0 ? ` ${Math.min(100, Math.round((done / total) * 100))}%` : "";
    this.store.set({ job: { ...job, steps, phase: `${describePhase(phase, file)}${pct}` } });
  }

  updateJob(jobId: number, patch: Partial<Job>): void {
    if (this.state.job?.id === jobId) this.store.set({ job: { ...this.state.job, ...patch } });
  }

  startJob(kind: Job["kind"], title: string, steps: StepLight[]): Job {
    return this.#startJob(kind, title, steps);
  }

  progress(jobId: number, file: string | undefined, phase: string, done: number, total: number): void {
    this.#progress(jobId, file, phase, done, total);
  }

  #finishJob(jobId: number, phase: string, backupRef?: string): void {
    const job = this.state.job;
    if (!job || job.id !== jobId) return;
    this.store.set({
      job: {
        ...job,
        status: "done",
        phase,
        backupId: backupRef ?? job.backupId,
        steps: job.steps.map((s) => (s.state === "skip" ? s : { ...s, state: "done" })),
      },
    });
  }

  finishJob(jobId: number, phase: string, backupRef?: string): void {
    this.#finishJob(jobId, phase, backupRef);
  }

  #failJob(jobId: number, e: unknown): void {
    const job = this.state.job;
    this.log(`error: ${message(e)}`);
    if (!job || job.id !== jobId) return;
    this.store.set({
      job: {
        ...job,
        status: "error",
        error: message(e),
        phase: "stopped",
        steps: job.steps.map((s) => (s.state === "active" ? { ...s, state: "error" } : s)),
      },
    });
  }

  failJob(jobId: number, e: unknown): void {
    this.#failJob(jobId, e);
  }

  clearJob(): void {
    if (this.state.job?.status !== "running") this.store.set({ job: null });
  }

  /** Runs a device operation exclusively (used by the flows in ./flows). */
  exclusive<T>(task: () => Promise<T>): Promise<T> {
    return this.#exclusive(task);
  }

  storeBackup(backup: Backup, auto = false): Promise<BackupRecord> {
    return this.#store(backup, auto);
  }
}

export function backupSteps(): StepLight[] {
  return [
    { key: "slots", label: "slots", state: "off" },
    { key: "plugs", label: "plugs", state: "off" },
    ...Array.from({ length: 10 }, (_, i): StepLight => ({ key: `p${i + 1}`, label: String(i + 1), state: "off" })),
  ];
}

export function readSteps(): StepLight[] {
  return [
    { key: "slots", label: "slots", state: "off" },
    { key: "plugs", label: "plugs", state: "off" },
  ];
}

/** A human line for a transfer: "reading project 3", "sending drift.engine". */
export function describePhase(phase: string, file?: string): string {
  const verb = /read|pull|backup|verify/.test(phase)
    ? "reading"
    : /write|push|install|send|restore/.test(phase)
      ? "sending"
      : phase;
  if (!file) return verb === phase ? phase : `${verb}…`;
  const f = file.toLowerCase();
  const project = f.match(/project(\d\d)\.opz/);
  const what = f.includes("slotconfiguration")
    ? "the slot map"
    : f.includes("plugs.json")
      ? "the plug list"
      : f.includes("patch.json")
        ? "the install list"
        : project
          ? `project ${Number(project[1])}`
          : (file.split("/").pop() ?? file);
  return `${verb} ${what}`;
}

/** Maps a device path to its step light. */
export function stepKeyFor(file: string): string | null {
  const f = file.toLowerCase();
  if (f.includes("slotconfiguration")) return "slots";
  if (f.includes("plugs.json") || f.includes("patch.json")) return "plugs";
  const project = f.match(/project(\d\d)\.opz/);
  if (project) return `p${Number(project[1])}`;
  if (f.startsWith("engines/")) return "engines";
  if (f.includes("samplepacks/")) return "samples";
  if (f.startsWith("config/") || f.includes("/config/")) return "config";
  return null;
}

export function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export type { BackupManifest };

export const app = new AppController();
