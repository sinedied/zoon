/**
 * Backups kept in this browser (IndexedDB `op-zoo`). Each record holds the zip as a Blob plus its manifest, so the
 * library can list and inspect backups without unzipping them.
 */

import type { BackupManifest } from "@op-zoo/core";

export interface BackupRecord {
  id: string;
  label: string;
  kind: "quick" | "full";
  createdAt: string;
  size: number;
  manifest: BackupManifest;
  /** Made automatically before a restore or an install. */
  auto?: boolean;
}

interface StoredBackup extends BackupRecord {
  zip: Blob;
}

const DB_NAME = "op-zoo";
const DB_VERSION = 1;
const BACKUPS = "backups";
const META = "meta";

let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(BACKUPS)) db.createObjectStore(BACKUPS, { keyPath: "id" });
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function tx(storeName: string, mode: IDBTransactionMode): Promise<IDBObjectStore> {
  return (await open()).transaction(storeName, mode).objectStore(storeName);
}

/** A sortable, readable id: `20261103-150212-k3f9`. */
export function backupId(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp =
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `${stamp}-${Math.random().toString(36).slice(2, 6)}`;
}

export async function listBackups(): Promise<BackupRecord[]> {
  const all = (await done((await tx(BACKUPS, "readonly")).getAll())) as StoredBackup[];
  return all.map(({ zip: _zip, ...meta }) => meta).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function saveBackup(record: BackupRecord, zip: Uint8Array): Promise<void> {
  const blob = new Blob([zip as Uint8Array<ArrayBuffer>], { type: "application/zip" });
  await done((await tx(BACKUPS, "readwrite")).put({ ...record, zip: blob } satisfies StoredBackup));
}

export async function getBackupZip(id: string): Promise<Uint8Array> {
  const stored = (await done((await tx(BACKUPS, "readonly")).get(id))) as StoredBackup | undefined;
  if (!stored) throw new Error("This backup is no longer in the browser.");
  return new Uint8Array(await stored.zip.arrayBuffer());
}

export async function renameBackup(id: string, label: string): Promise<void> {
  const store = await tx(BACKUPS, "readwrite");
  const stored = (await done(store.get(id))) as StoredBackup | undefined;
  if (!stored) return;
  stored.label = label;
  stored.manifest = { ...stored.manifest, label };
  await done(store.put(stored));
}

export async function deleteBackup(id: string): Promise<void> {
  await done((await tx(BACKUPS, "readwrite")).delete(id));
}

export async function getMeta<T>(key: string): Promise<T | undefined> {
  return (await done((await tx(META, "readonly")).get(key))) as T | undefined;
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  await done((await tx(META, "readwrite")).put(value, key));
}

export interface StorageUsage {
  used: number;
  quota: number;
  persisted: boolean;
}

export async function storageUsage(): Promise<StorageUsage | null> {
  if (!navigator.storage?.estimate) return null;
  const { usage = 0, quota = 0 } = await navigator.storage.estimate();
  const persisted = (await navigator.storage.persisted?.()) ?? false;
  return { used: usage, quota, persisted };
}

/** Ask the browser to keep backups even under storage pressure. Safe to call often. */
export async function requestPersistence(): Promise<boolean> {
  try {
    if ((await navigator.storage?.persisted?.()) === true) return true;
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}
