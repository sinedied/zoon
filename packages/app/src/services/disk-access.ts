/**
 * The OP-Z's content-mode disk from the browser: a folder picked with the File System Access API (desktop Chrome and
 * Edge only), read and written through @zoon/core's `DiskDir` (a picked folder handle fits it as is).
 */

import type { DiskDir } from "@zoon/core";

type DirectoryPicker = (options?: { id?: string; mode?: "read" | "readwrite" }) => Promise<DiskDir>;

function picker(): DirectoryPicker | null {
  const fn = (globalThis as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;
  return typeof fn === "function" ? fn.bind(globalThis) : null;
}

/** One plain sentence on why this browser can't write to the disk, or null when it can. */
export function diskAccessNote(): string | null {
  if (picker()) return null;
  return "This browser can't write to a disk folder: use Chrome or Edge on a computer, or save the .aif and copy it yourself.";
}

/** Ask for the OP-Z disk's top folder, read and write. Null when the owner cancels. */
export async function pickDisk(): Promise<DiskDir | null> {
  const pick = picker();
  if (!pick) throw new Error(diskAccessNote()!);
  try {
    return await pick({ id: "opz-disk", mode: "readwrite" });
  } catch (e) {
    if ((e as { name?: string })?.name === "AbortError") return null;
    throw e;
  }
}
