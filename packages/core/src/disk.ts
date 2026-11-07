/**
 * The content-mode disk as the app sees it: structural subsets of the File System Access API's
 * FileSystemDirectoryHandle / FileSystemFileHandle, so a real picked folder can be passed as is (and an in-memory
 * FakeDisk in tests and the demo). Plus small path helpers on top.
 */

export interface DiskEntry {
  readonly kind: "file" | "directory";
  readonly name: string;
}

export interface DiskFileData {
  readonly size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface DiskWritable {
  write(data: Uint8Array<ArrayBuffer>): Promise<void>;
  close(): Promise<void>;
  abort?(reason?: unknown): Promise<void>;
}

export interface DiskFile extends DiskEntry {
  readonly kind: "file";
  getFile(): Promise<DiskFileData>;
  createWritable(options?: { keepExistingData?: boolean }): Promise<DiskWritable>;
}

export interface DiskDir extends DiskEntry {
  readonly kind: "directory";
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DiskDir>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<DiskFile>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  values(): AsyncIterable<DiskEntry>;
  entries(): AsyncIterable<[string, DiskEntry]>;
}

function errorName(e: unknown): string {
  return (e as { name?: string } | null)?.name ?? "";
}

/** A missing entry (NotFoundError), or a file where a folder was expected and the other way round (TypeMismatchError). */
export function isMissing(e: unknown): boolean {
  return errorName(e) === "NotFoundError" || errorName(e) === "TypeMismatchError";
}

function split(path: string): string[] {
  return path.split("/").filter((p) => p !== "");
}

/** The folder at `path` (slash-separated, relative to `root`), or null if it is not there. */
export async function getDir(root: DiskDir, path: string, create = false): Promise<DiskDir | null> {
  let dir = root;
  for (const part of split(path)) {
    try {
      dir = await dir.getDirectoryHandle(part, { create });
    } catch (e) {
      if (isMissing(e)) return null;
      throw e;
    }
  }
  return dir;
}

/** The bytes of the file at `path`, or null if it is not there. */
export async function readDiskFile(root: DiskDir, path: string): Promise<Uint8Array | null> {
  const parts = split(path);
  const name = parts.pop();
  if (name === undefined) return null;
  const dir = await getDir(root, parts.join("/"));
  if (dir === null) return null;
  let file: DiskFile;
  try {
    file = await dir.getFileHandle(name);
  } catch (e) {
    if (isMissing(e)) return null;
    throw e;
  }
  return new Uint8Array(await (await file.getFile()).arrayBuffer());
}

/** Write `data` to `path` (folders and file created as needed, the file replaced). */
export async function writeDiskFile(root: DiskDir, path: string, data: Uint8Array): Promise<void> {
  const parts = split(path);
  const name = parts.pop();
  if (name === undefined) throw new Error("empty path");
  const dir = await getDir(root, parts.join("/"), true);
  if (dir === null) throw new Error(`can't create ${parts.join("/")}`);
  const file = await dir.getFileHandle(name, { create: true });
  const w = await file.createWritable({ keepExistingData: false });
  try {
    await w.write(data.slice() as Uint8Array<ArrayBuffer>);
  } catch (e) {
    await w.abort?.().catch(() => {});
    throw e;
  }
  await w.close();
}

/** Remove the file at `path`; false if it was not there. */
export async function removeDiskFile(root: DiskDir, path: string): Promise<boolean> {
  const parts = split(path);
  const name = parts.pop();
  if (name === undefined) return false;
  const dir = await getDir(root, parts.join("/"));
  if (dir === null) return false;
  try {
    await dir.removeEntry(name);
    return true;
  } catch (e) {
    if (isMissing(e)) return false;
    throw e;
  }
}

/** Names of the files and folders directly in `dir`, sorted. */
export async function listDir(dir: DiskDir): Promise<DiskEntry[]> {
  const out: DiskEntry[] = [];
  for await (const entry of dir.values()) out.push({ kind: entry.kind, name: entry.name });
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
