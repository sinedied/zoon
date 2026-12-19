/**
 * The sample each engine plays in the lab, kept in this browser (IndexedDB `zoon-lab`, by engine id): 6 s of 16-bit
 * mono is too much for localStorage. Its frames as bytes, not a Blob (WebKit refuses Blobs in IndexedDB).
 */

export interface StoredSample {
  name: string;
  /** 16-bit mono at 44.1 kHz, at most 6 s. */
  data: Int16Array;
  cut: boolean;
}

const DB_NAME = "zoon-lab";
const SAMPLES = "samples";

let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(SAMPLES);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

async function run<T>(mode: IDBTransactionMode, f: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const store = (await open()).transaction(SAMPLES, mode).objectStore(SAMPLES);
  const request = f(store);
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** The engine's sample, null without one (or without IndexedDB). */
export async function loadSample(engineId: string): Promise<StoredSample | null> {
  try {
    const r = (await run("readonly", (s) => s.get(engineId))) as
      | { name: string; data: ArrayBuffer; cut: boolean }
      | undefined;
    return r ? { name: r.name, data: new Int16Array(r.data), cut: r.cut } : null;
  } catch {
    return null;
  }
}

export async function saveSample(engineId: string, sample: StoredSample): Promise<void> {
  const data = sample.data.buffer.slice(sample.data.byteOffset, sample.data.byteOffset + sample.data.byteLength);
  await run("readwrite", (s) => s.put({ name: sample.name, data, cut: sample.cut }, engineId)).catch(() => {});
}

export async function forgetSample(engineId: string): Promise<void> {
  await run("readwrite", (s) => s.delete(engineId)).catch(() => {});
}
