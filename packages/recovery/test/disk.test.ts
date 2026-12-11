import { describe, expect, it } from "vitest";
import { readDisk } from "../src/services/disk.ts";

type Tree = { [name: string]: string | Tree };

/** A folder handle over `tree`, as the browser's folder picker returns one. */
function folder(name: string, tree: Tree): FileSystemDirectoryHandle {
  const handle = (n: string, v: string | Tree) =>
    typeof v === "string"
      ? ({ kind: "file", name: n, getFile: async () => new File([v], n) } as unknown as FileSystemFileHandle)
      : folder(n, v);
  const get = (n: string, kind: "file" | "directory") => {
    const v = tree[n];
    if (v === undefined || (typeof v === "string") !== (kind === "file")) throw new DOMException("", "NotFoundError");
    return handle(n, v);
  };
  return {
    kind: "directory",
    name,
    getFileHandle: async (n: string) => get(n, "file"),
    getDirectoryHandle: async (n: string) => get(n, "directory"),
    async *entries() {
      for (const [n, v] of Object.entries(tree)) yield [n, handle(n, v)];
    },
  } as unknown as FileSystemDirectoryHandle;
}

const disk: Tree = {
  ".fseventsd": { "fseventsd-uuid": "x" },
  "how_to_upgrade.txt": "hold screen",
  systeminfo: { "version.txt": "[firmware: 1.2.45]\n", "system.log": "booted\n", "._system.log": "mac" },
};

const text = (data: Uint8Array) => new TextDecoder().decode(data);

describe("readDisk", () => {
  it("reads the OP-Z disk, macOS metadata left out", async () => {
    const d = await readDisk(folder("OP-Z", disk));
    expect(d.files.map((f) => f.path)).toEqual([
      "how_to_upgrade.txt",
      "systeminfo/system.log",
      "systeminfo/version.txt",
    ]);
    expect(text(d.files[2].data)).toBe("[firmware: 1.2.45]\n");
    expect(d.bytes).toBe(11 + 7 + 19);
  });

  it("takes its systeminfo folder too", async () => {
    const d = await readDisk(folder("systeminfo", disk.systeminfo as Tree));
    expect(d.files.map((f) => f.path)).toEqual(["systeminfo/system.log", "systeminfo/version.txt"]);
  });

  it("refuses any other folder", async () => {
    await expect(readDisk(folder("Documents", { "notes.txt": "x" }))).rejects.toThrow(/not the OP-Z disk/);
  });
});
