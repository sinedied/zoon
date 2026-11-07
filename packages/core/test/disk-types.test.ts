/// <reference lib="dom.asynciterable" />
import { describe, expect, it } from "vitest";
import type { DiskDir, DiskFile } from "../src/disk.ts";

// Compile-time check: real File System Access handles fit the structural disk interfaces.
export function acceptsRealHandles(dir: FileSystemDirectoryHandle, file: FileSystemFileHandle): [DiskDir, DiskFile] {
  return [dir, file];
}

describe("disk interfaces", () => {
  it("are structural subsets of the File System Access API (checked by tsc)", () => {
    expect(typeof acceptsRealHandles).toBe("function");
  });
});
