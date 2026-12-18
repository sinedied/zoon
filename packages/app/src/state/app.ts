/**
 * The app controller: one state object, every user action. No DOM here except the browser services it calls
 * (MIDI, Bluetooth, IndexedDB, file pickers); components render the state and call these actions.
 *
 * Device safety model (dev/docs/README.md): every change plans from the slot map and plug list read just before it,
 * refuses to write anything a check finds wrong, verifies each write by reading it back and rolls back on a
 * difference (the package does verify/rollback). This layer runs one device operation at a time, as one job with one
 * progress value that only moves forward.
 *
 * The demo OP-Z is a sandbox: its backups live in memory only (gone on reload or when the demo is left), never next to
 * a real OP-Z's, and a backup of the demo is refused wherever a real OP-Z's is expected.
 */

import catalog from "virtual:zoon-catalog";
import {
  type Backup,
  type BackupManifest,
  backupFromZip,
  backupToZip,
  type CatalogEntry,
  type DeviceSettings,
  type EngineBundle,
  isDemoBackup,
  Opz,
  type ProgressFn,
  quickBackup,
  snapshotFromBackup,
  type Transport,
} from "@zoon/core";
import type { SlotTarget } from "../flows/sounds.ts";
import {
  type BackupRecord,
  type BackupVault,
  backupId,
  browserVault,
  memoryVault,
  requestPersistence,
} from "../services/backup-db.ts";
import { openBluetooth, requestOpz } from "../services/bluetooth.ts";
import { APP_ID } from "../services/build.ts";
import { bundleFromCatalog, catalogByPlugId } from "../services/catalog.ts";
import { createDemoDevice, type DemoDevice } from "../services/demo.ts";
import { download, pickZip, zipFileName } from "../services/files.ts";
import { type LastSetup, loadLastSetup, saveLastSetup } from "../services/last-setup.ts";
import type { DeviceLink } from "../services/link.ts";
import { listPorts, openPort, requestMidi } from "../services/midi.ts";
import { type Capabilities, detectCapabilities, type Way } from "../services/platform.ts";
import {
  loadBackupProjects,
  loadCommunity,
  loadCommunityNoticeAccepted,
  saveBackupProjects,
  saveCommunity,
  saveCommunityNoticeAccepted,
} from "../services/prefs.ts";
import { phaseLine, projectsStage, type Stage, settingsStage, Tracker } from "./progress.ts";
import { Store } from "./store.ts";

/** zoon keeps this many backups in the browser: saving or adding one more deletes the oldest. */
export const KEEP_BACKUPS = 10;

export interface Connection {
  status: "off" | "connecting" | "on" | "error";
  via?: Way | "demo";
  name?: string;
  error?: string;
  /** The OS version the OP-Z reported (with the first read). */
  firmware?: string;
  /** Its serial number. */
  serial?: string;
}

export interface LiveDevice {
  settings: DeviceSettings;
  active: { project: number; pattern: number } | null;
  readAt: string;
}

/** One device operation, shown in the dock: one progress value that only moves forward, then one result line. */
export interface Job {
  id: number;
  kind: "backup" | "install" | "restore";
  /** What runs: "backing up", "changing slots", "restoring". */
  title: string;
  /** 0..1, never goes back. */
  progress: number;
  /** What the device is doing now; once finished, the result. */
  phase: string;
  status: "running" | "done" | "error";
  error?: string;
  /** Things to know once finished (a restart, what was kept): the result stays until dismissed. */
  notes: string[];
  /** The backup this job made. */
  backupId?: string;
}

export interface Toast {
  id: number;
  text: string;
  tone: "ok" | "info" | "warn" | "error";
  /** A button in the toast ("undo"), pressed to run it. */
  action?: ToastAction;
}

export interface ToastAction {
  label: string;
  run: () => void;
}

/** Slot changes picked but not applied yet: kept for the session, across pages. */
export interface Pending {
  /** `track:slot` → what goes there. */
  edits: Map<string, SlotTarget>;
  /** Plug ids of the engines on the OP-Z to bring up to date where they are. */
  updates: Set<number>;
}

export interface AppState {
  caps: Capabilities;
  connection: Connection;
  device: LiveDevice | null;
  /** Newest first, at most KEEP_BACKUPS: this browser's, or the demo OP-Z's while it is connected (memory only). */
  backups: BackupRecord[];
  backupsLoaded: boolean;
  job: Job | null;
  toast: Toast | null;
  /** The connection sheet is open. */
  connectOpen: boolean;
  /** Backups also read the ten projects (remembered in this browser). */
  backupProjects: boolean;
  /** The community engines are listed (the engines page, the slot picker; remembered in this browser). */
  community: boolean;
  /** The community engines' notice is open: turning them on for the first time in this browser. */
  communityNotice: boolean;
  /** The slot layout as last seen (a real OP-Z's read kept in this browser, else the newest backup): shown while away. */
  lastSetup: LastSetup | null;
  pending: Pending;
  /** The track shown on the device page. */
  track: number;
}

const LOG_LIMIT = 400;
const DONE_LINGER_MS = 5000;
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
    connectOpen: false,
    backupProjects: loadBackupProjects(),
    community: loadCommunity(),
    communityNotice: false,
    lastSetup: null,
    pending: { edits: new Map(), updates: new Set() },
    track: 4,
  });

  #opz: Opz | null = null;
  #link: DeviceLink | null = null;
  #demo: DemoDevice | null = null;
  /** Where backups go: this browser, or the demo's memory while the demo is connected. */
  #vault: BackupVault = browserVault;
  #busy = false;
  #log: string[] = [];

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

  /** The curated engines on offer (the demo OP-Z offers the same). */
  get catalog(): CatalogEntry[] {
    return catalog;
  }

  /** What zoon told the OP-Z and heard back, newest last. */
  get logLines(): readonly string[] {
    return this.#log;
  }

  async init(): Promise<void> {
    try {
      const kept = await loadLastSetup();
      if (kept && !this.state.lastSetup) this.store.set({ lastSetup: kept });
    } catch (e) {
      this.log(`couldn't read the last slot layout: ${message(e)}`);
    }
    await this.#dropDemoBackups();
    await this.refreshBackups();
  }

  /** Older versions kept the demo's backups in this browser, among the real ones: they go. */
  async #dropDemoBackups(): Promise<void> {
    try {
      let dropped = 0;
      for (const record of await browserVault.list()) {
        const backup = await backupFromZip(await browserVault.getZip(record.id)).catch(() => null);
        if (backup && isDemoBackup(backup)) {
          await browserVault.remove(record.id);
          dropped += 1;
        }
      }
      if (dropped) {
        this.log(`removed ${dropped} backup(s) of the demo OP-Z from this browser`);
        this.toast(`Removed ${dropped === 1 ? "a backup" : `${dropped} backups`} of the demo OP-Z`, "info");
      }
    } catch (e) {
      this.log(`couldn't check the stored backups for demo ones: ${message(e)}`);
    }
  }

  /** Until a real OP-Z's read is kept, the newest backup's slots stand for the last setup (following the backup list). */
  async #setupFromBackup(): Promise<void> {
    if (this.#vault.ephemeral) return;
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

  /** What the OP-Z holds now; a real OP-Z's read is also kept as the last setup. */
  #setDevice(device: LiveDevice): void {
    if (this.state.connection.via === "demo") {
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
    this.#log = [...this.#log.slice(-(LOG_LIMIT - 1)), `${new Date().toLocaleTimeString()}  ${text}`];
    if (import.meta.env.DEV && import.meta.env.MODE !== "test") console.debug(`[zoon] ${text}`);
  };

  /** A toast for 4.2 s, 8 s with an action (it takes longer to read and press). */
  toast(text: string, tone: Toast["tone"] = "info", action?: ToastAction): void {
    const toast: Toast = action ? { id: ++counter, text, tone, action } : { id: ++counter, text, tone };
    this.store.set({ toast });
    setTimeout(
      () => {
        if (this.state.toast?.id === toast.id) this.store.set({ toast: null });
      },
      action ? 8000 : 4200,
    );
  }

  dismissToast(): void {
    this.store.set({ toast: null });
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
      this.#attach(await openPort(access, port), "usb");
    } catch (e) {
      this.#teardown();
      this.store.set({ connection: { status: "error", via: "usb", error: message(e) } });
    }
  }

  /** Pick the OP-Z in the browser's Bluetooth chooser (call it from a tap: the chooser needs one). */
  async connectBluetooth(): Promise<void> {
    await this.disconnect();
    this.store.set({ connection: { status: "connecting", via: "bluetooth" } });
    try {
      const device = await requestOpz();
      if (!device) {
        this.store.set({ connection: { status: "off" } });
        return;
      }
      this.#attach(await openBluetooth(device, { log: this.log }), "bluetooth");
    } catch (e) {
      this.#teardown();
      this.store.set({ connection: { status: "error", via: "bluetooth", error: message(e) } });
    }
  }

  #attach(link: DeviceLink, via: Way): void {
    link.onLost(() => {
      if (this.#link === link) {
        this.#teardown();
        this.store.set({ connection: { status: "off" }, device: null });
        this.toast("OP-Z disconnected", "info");
      }
    });
    this.#link = link;
    this.#opz = this.#newOpz(link.transport);
    this.log(`connected over ${via}: ${link.name}`);
    this.store.set({ connection: { status: "on", via, name: link.name } });
  }

  /** An Opz on this transport that records what the OP-Z says about itself in the connection. */
  #newOpz(transport: Transport): Opz {
    const opz = new Opz(transport, {
      log: this.log,
      onIdentity: ({ firmware, serial }) => {
        const c = this.state.connection;
        if (this.#opz === opz && c.status === "on") this.store.set({ connection: { ...c, firmware, serial } });
      },
    });
    return opz;
  }

  async connectDemo(): Promise<void> {
    await this.disconnect();
    this.store.set({ connection: { status: "connecting", via: "demo" } });
    this.#demo = createDemoDevice();
    this.#vault = memoryVault();
    this.#opz = this.#newOpz(this.#demo.transport);
    this.log("connected to the demo OP-Z (in this page, nothing leaves the browser)");
    this.store.set({ connection: { status: "on", via: "demo", name: "demo op-z" }, backups: [] });
    await this.refreshBackups();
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
    if (this.#demo) {
      // the demo's backups go with it
      this.#demo = null;
      this.#vault = browserVault;
      this.store.set({ backups: [] });
      void this.refreshBackups();
    }
  }

  /**
   * Reads the slot map and the plugs: what the device page shows. The open project is not read here: the OP-Z sends
   * it only to a new state session, and a second one within ~5 s has to wait for the first to expire. It comes with
   * every backup that reads the projects instead.
   */
  async readDevice(): Promise<LiveDevice | null> {
    if (!this.#opz || this.#busy) return null;
    return this.#exclusive(async () => {
      try {
        return await this.readNow();
      } catch (e) {
        this.store.set({ connection: { ...this.state.connection, status: "error", error: message(e) } });
        return null;
      }
    });
  }

  /** Reads the slot map and the plugs now, inside a running operation (no lock taken). */
  async readNow(onProgress?: ProgressFn): Promise<LiveDevice> {
    const opz = this.#opz;
    if (!opz) throw new Error("The OP-Z is no longer connected. Nothing was changed.");
    const settings = await opz.readSettings(onProgress);
    const device = { settings, active: this.state.device?.active ?? null, readAt: new Date().toISOString() };
    this.#setDevice(device);
    return device;
  }

  // ── slot changes picked ──────────────────────────────────────────────────

  setPending(pending: Pending): void {
    this.store.set({ pending });
  }

  resetPending(): void {
    this.store.set({ pending: { edits: new Map(), updates: new Set() } });
  }

  setTrack(track: number): void {
    this.store.set({ track });
  }

  // ── backups ───────────────────────────────────────────────────────────────

  async refreshBackups(): Promise<void> {
    const vault = this.#vault;
    try {
      const backups = await vault.list();
      // the demo was entered or left meanwhile: that list is no longer the one to show
      if (vault !== this.#vault) return;
      this.store.set({ backups, backupsLoaded: true });
    } catch (e) {
      this.store.set({ backupsLoaded: true });
      this.toast(`Couldn't read stored backups: ${message(e)}`, "error");
    }
    await this.#setupFromBackup();
  }

  /** The zoon engines a backup can hold: the catalog's (engines can't be read back from the OP-Z). */
  engineFor = (plugId: number): EngineBundle | undefined => {
    const entry = catalogByPlugId(this.catalog, plugId);
    return entry ? bundleFromCatalog(entry) : undefined;
  };

  /** Whether backups also read the ten projects, remembered in this browser. */
  setBackupProjects(on: boolean): void {
    saveBackupProjects(on);
    this.store.set({ backupProjects: on });
  }

  /**
   * Shows or hides the community engines. The first time they are turned on in this browser, the notice opens
   * instead: acceptCommunity() turns them on.
   */
  setCommunity(on: boolean): void {
    if (on && !loadCommunityNoticeAccepted()) {
      this.store.set({ communityNotice: true });
      return;
    }
    saveCommunity(on);
    this.store.set({ community: on, communityNotice: false });
  }

  acceptCommunity(): void {
    saveCommunityNoticeAccepted();
    saveCommunity(true);
    this.store.set({ community: true, communityNotice: false });
  }

  dismissCommunityNotice(): void {
    this.store.set({ communityNotice: false });
  }

  /** One tap: the slot map, the plugs and the zoon engines (and the ten projects when asked), kept in this browser. */
  async backupNow(projects = this.state.backupProjects): Promise<BackupRecord | null> {
    const opz = this.#opz;
    if (!opz) {
      this.openConnect();
      return null;
    }
    if (this.#busy) return null;
    const job = this.startJob(
      "backup",
      "backing up",
      projects ? "asking the OP-Z which project is open…" : "reading the slot map…",
    );
    const onProgress = this.track(job.id, [settingsStage(), ...(projects ? [projectsStage(10, "read")] : [])]);
    return this.#exclusive(async () => {
      try {
        const backup = await quickBackup(opz, { app: APP_ID, engines: this.engineFor, projects, onProgress });
        const snapshot = snapshotFromBackup(backup);
        this.#setDevice({
          settings: snapshot.settings,
          active: snapshot.active ?? this.state.device?.active ?? null,
          readAt: backup.manifest.createdAt,
        });
        const record = await this.#store(backup);
        this.finishJob(job.id, projects ? "backed up, with the 10 projects" : "backed up", {
          backupId: record.id,
          notes: backup.manifest.warnings ?? [],
        });
        void requestPersistence();
        return record;
      } catch (e) {
        this.failJob(job.id, e);
        return null;
      }
    });
  }

  /** Saves a backup, then keeps only the newest KEEP_BACKUPS (never dropping this one). */
  async #store(backup: Backup): Promise<BackupRecord> {
    const zip = backupToZip(backup);
    const m = backup.manifest;
    const record: BackupRecord = {
      id: backupId(new Date(m.createdAt)),
      label: m.label,
      kind: m.kind,
      createdAt: m.createdAt,
      size: zip.byteLength,
      manifest: m,
    };
    const vault = this.#vault;
    await vault.save(record, zip);
    try {
      for (const id of backupsToPrune(await vault.list(), KEEP_BACKUPS, record.id)) await vault.remove(id);
    } catch (e) {
      this.log(`couldn't drop the oldest backups: ${message(e)}`);
    }
    await this.refreshBackups();
    return record;
  }

  async loadBackup(id: string): Promise<Backup> {
    return backupFromZip(await this.#vault.getZip(id));
  }

  async rename(id: string, label: string): Promise<void> {
    await this.#vault.rename(id, label.trim());
    await this.refreshBackups();
  }

  async remove(id: string): Promise<void> {
    await this.#vault.remove(id);
    await this.refreshBackups();
    this.toast("Backup deleted", "info");
  }

  async downloadBackup(record: BackupRecord): Promise<void> {
    const name = zipFileName(record.label, record.createdAt);
    download(await this.#vault.getZip(record.id), this.#vault.ephemeral ? name.replace(/^zoon-/, "zoon-demo-") : name);
  }

  /** Adds a backup zip from the device's files (validated: format, every file's size and hash). */
  async importBackup(file?: File | null): Promise<BackupRecord | null> {
    const picked = file ?? (await pickZip());
    if (!picked) return null;
    try {
      const backup = await backupFromZip(new Uint8Array(await picked.arrayBuffer()));
      if (!this.#vault.ephemeral && isDemoBackup(backup)) {
        throw new Error("this is a backup of the demo OP-Z, not of a real one.");
      }
      // the same backup, even renamed since (its zip keeps the label it was made with)
      const existing = this.state.backups.find((b) => b.createdAt === backup.manifest.createdAt);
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

  async #exclusive<T>(task: () => Promise<T>): Promise<T> {
    if (this.#busy) throw new Error("The OP-Z is busy with another operation.");
    this.#busy = true;
    try {
      return await task();
    } finally {
      this.#busy = false;
    }
  }

  /** Runs a device operation exclusively (used by the flows in ./flows). */
  exclusive<T>(task: () => Promise<T>): Promise<T> {
    return this.#exclusive(task);
  }

  startJob(kind: Job["kind"], title: string, phase: string): Job {
    clearTimeout(this.#linger);
    const job: Job = { id: ++counter, kind, title, progress: 0, phase, status: "running", notes: [] };
    this.#lastPhase = { text: "", at: 0 };
    this.store.set({ job });
    return job;
  }

  #lastPhase = { text: "", at: 0 };

  /**
   * Follows the job's stages over `[from, to]` of its bar (from: where it is now): returns the progress callback to
   * hand to the device. Redraws at most ~10 times a second, and on every new phase.
   */
  track(jobId: number, stages: Stage[], from = this.state.job?.progress ?? 0, to = 1): ProgressFn {
    const tracker = new Tracker(stages, from, to);
    return (p) => {
      const job = this.state.job;
      if (!job || job.id !== jobId || job.status !== "running") return;
      const moved = tracker.feed(p);
      const phase = p.file ? phaseLine(p) : job.phase;
      const now = performance.now();
      const fresh = phase !== this.#lastPhase.text;
      if (!fresh && (!moved || now - this.#lastPhase.at < 100)) return;
      this.#lastPhase = { text: phase, at: now };
      this.store.set({ job: { ...job, progress: tracker.value, phase } });
    };
  }

  #linger: ReturnType<typeof setTimeout> | undefined;

  finishJob(jobId: number, result: string, extra: { notes?: string[]; backupId?: string } = {}): void {
    const job = this.state.job;
    if (!job || job.id !== jobId) return;
    const notes = extra.notes ?? [];
    this.store.set({
      job: { ...job, status: "done", progress: 1, phase: result, notes, backupId: extra.backupId ?? job.backupId },
    });
    if (notes.length === 0) this.#linger = setTimeout(() => this.clearJob(jobId), DONE_LINGER_MS);
  }

  failJob(jobId: number, e: unknown): void {
    const job = this.state.job;
    this.log(`error: ${message(e)}`);
    if (!job || job.id !== jobId) return;
    this.store.set({ job: { ...job, status: "error", error: message(e), phase: `${job.title} stopped` } });
  }

  /** Dismisses the finished job (the given one only, when an id is passed). */
  clearJob(jobId?: number): void {
    const job = this.state.job;
    if (!job || job.status === "running" || (jobId !== undefined && job.id !== jobId)) return;
    clearTimeout(this.#linger);
    this.store.set({ job: null });
  }
}

/** The backups to delete so that `keep` remain, oldest first out; `protect` (the one just saved or added) stays. */
export function backupsToPrune(
  backups: readonly Pick<BackupRecord, "id" | "createdAt">[],
  keep: number,
  protect?: string,
): string[] {
  const rest = [...backups].filter((b) => b.id !== protect).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const room = protect !== undefined && backups.some((b) => b.id === protect) ? keep - 1 : keep;
  return rest.slice(Math.max(0, room)).map((b) => b.id);
}

export function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export type { BackupManifest };

export const app = new AppController();
