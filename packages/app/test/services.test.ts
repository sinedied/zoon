import type { CatalogEntry } from "@zoon/core";
import { describe, expect, it } from "vitest";
import { hatSeason } from "../src/components/oz-intro.ts";
import { base64ToBytes, bundleFromCatalog } from "../src/services/catalog.ts";
import { formatBytes, zipFileName } from "../src/services/files.ts";
import { capabilityNote, detectOs, preferredWay } from "../src/services/platform.ts";
import {
  loadBackupProjects,
  loadConnectWay,
  loadDisclaimerAccepted,
  loadKeyCaps,
  loadUnlocked,
  saveBackupProjects,
  saveConnectWay,
  saveDisclaimerAccepted,
  saveKeyCaps,
  saveUnlocked,
} from "../src/services/prefs.ts";
import { backupsToPrune } from "../src/state/app.ts";

const entry = (kind: "synth" | "drum" | "fx", trackmask: number): CatalogEntry => ({
  manifest: {
    name: `t_${kind}`,
    kind,
    summary: "",
    memoryslot: 80,
    engine_version: 1,
    plug: { id: 62001, version: 1, name: kind, trackmask, flags: 0, parameter_names: ["a", "b"] },
    presets: "presets.json",
  },
  presets: [],
  engine: btoa("\x01\x02\x03"),
  sha256: "x",
});

describe("catalog", () => {
  it("decodes the embedded engine bytes", () => {
    expect([...base64ToBytes(btoa("\x00\xff\x10"))]).toEqual([0, 255, 16]);
  });

  it("refuses to hand out a binary the OP-Z loader would reject", () => {
    expect(() => bundleFromCatalog(entry("fx", 0x300))).toThrow(/failed the engine checks.*Nothing was sent/);
  });
});

describe("files", () => {
  it("names zips by date and label", () => {
    expect(zipFileName("Before the gig!", "2026-11-03T15:02:12.000Z")).toBe("zoon-2026-11-03-15-02-before-the-gig.zip");
    expect(zipFileName("", "2026-11-03T15:02:12.000Z")).toBe("zoon-2026-11-03-15-02.zip");
  });

  it("formats sizes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(3.5 * 1024 * 1024)).toBe("3.5 MB");
  });
});

describe("platform", () => {
  it("tells iPhones, Android and desktops apart", () => {
    expect(detectOs("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", "iPhone", 5)).toBe("ios");
    expect(detectOs("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "MacIntel", 5)).toBe("ios");
    expect(detectOs("Mozilla/5.0 (Linux; Android 15; Pixel 9)", "Linux armv8l", 5)).toBe("android");
    expect(detectOs("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "MacIntel", 0)).toBe("desktop");
  });

  it("explains what this browser can't do, per way", () => {
    const caps = {
      midi: true,
      bluetooth: true,
      standalone: false,
      secure: true,
      os: "desktop" as const,
    };
    expect(capabilityNote(caps, "usb")).toBeNull();
    expect(capabilityNote(caps, "bluetooth")).toBeNull();
    expect(capabilityNote({ ...caps, midi: false, os: "ios" }, "usb")).toMatch(/Web MIDI browser/);
    expect(capabilityNote({ ...caps, midi: false }, "usb")).toMatch(/Chrome or Edge/);
    expect(capabilityNote({ ...caps, midi: false }, "bluetooth")).toBeNull();
    expect(capabilityNote({ ...caps, bluetooth: false, os: "ios" }, "bluetooth")).toMatch(/Bluefy/);
    expect(capabilityNote({ ...caps, bluetooth: false }, "bluetooth")).toMatch(/Chrome or Edge/);
  });

  it("opens the connection sheet on the way used last, if this browser can use it", () => {
    const caps = { midi: true, bluetooth: true, standalone: false, secure: true, os: "desktop" as const };
    expect(preferredWay(caps, null)).toBe("bluetooth");
    expect(preferredWay(caps, "usb")).toBe("usb");
    expect(preferredWay({ ...caps, bluetooth: false }, null)).toBe("usb");
    expect(preferredWay({ ...caps, bluetooth: false }, "bluetooth")).toBe("usb");
    expect(preferredWay({ ...caps, midi: false }, "usb")).toBe("bluetooth");
    expect(preferredWay({ ...caps, midi: false, bluetooth: false, os: "ios" }, null)).toBe("bluetooth");
    expect(preferredWay({ ...caps, midi: false, bluetooth: false, os: "ios" }, "usb")).toBe("usb");
  });
});

describe("prefs", () => {
  const memory = () => {
    const items = new Map<string, string>();
    return { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v) };
  };

  it("remembers the unlock, the disclaimer and the projects choice, off until set", () => {
    const storage = memory();
    expect([loadUnlocked(storage), loadDisclaimerAccepted(storage), loadBackupProjects(storage)]).toEqual([
      false,
      false,
      false,
    ]);
    saveUnlocked(storage);
    saveDisclaimerAccepted(storage);
    saveBackupProjects(true, storage);
    expect([loadUnlocked(storage), loadDisclaimerAccepted(storage), loadBackupProjects(storage)]).toEqual([
      true,
      true,
      true,
    ]);
    saveBackupProjects(false, storage);
    expect(loadBackupProjects(storage)).toBe(false);
  });

  it("shows a changed disclaimer again", () => {
    const storage = memory();
    storage.setItem("zoon:disclaimer", "accepted");
    expect(loadDisclaimerAccepted(storage)).toBe(false);
  });

  it("remembers the connection way", () => {
    const storage = memory();
    expect(loadConnectWay(storage)).toBeNull();
    saveConnectWay("bluetooth", storage);
    expect(loadConnectWay(storage)).toBe("bluetooth");
    storage.setItem("zoon:connect-way", "wifi");
    expect(loadConnectWay(storage)).toBeNull();
  });

  it("remembers the keys' caps, dropping what isn't one", () => {
    const storage = memory();
    expect(loadKeyCaps(storage)).toEqual({});
    saveKeyCaps({ KeyA: "q", Quote: "ù" }, storage);
    expect(loadKeyCaps(storage)).toEqual({ KeyA: "q", Quote: "ù" });
    storage.setItem("zoon:key-caps", '{"KeyA":"q","KeyW":"Dead","KeyS":3}');
    expect(loadKeyCaps(storage)).toEqual({ KeyA: "q" });
    storage.setItem("zoon:key-caps", "not json");
    expect(loadKeyCaps(storage)).toEqual({});
  });

  it("falls back to the defaults when storage is blocked", () => {
    const blocked = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(loadUnlocked(blocked)).toBe(false);
    expect(loadBackupProjects(blocked)).toBe(false);
    expect(() => saveUnlocked(blocked)).not.toThrow();
    expect(() => saveBackupProjects(true, blocked)).not.toThrow();
  });
});

describe("backups kept", () => {
  const at = (n: number) => ({ id: `b${n}`, createdAt: `2026-11-${String(n).padStart(2, "0")}T10:00:00Z` });
  const list = Array.from({ length: 11 }, (_, i) => at(i + 1));

  it("drops the oldest beyond ten", () => {
    expect(backupsToPrune(list, 10, "b11")).toEqual(["b1"]);
    expect(backupsToPrune(list.slice(0, 10), 10, "b10")).toEqual([]);
  });

  it("keeps an older backup just added and drops the oldest of the others", () => {
    const added = { id: "old", createdAt: "2025-01-01T10:00:00Z" };
    expect(backupsToPrune([...list.slice(1), added], 10, "old")).toEqual(["b2"]);
  });
});

describe("hat season", () => {
  it("runs from Dec 1 to Jan 6, local time", () => {
    const on = (month: number, day: number, hour = 12) => hatSeason(new Date(2026, month, day, hour));
    expect(on(10, 30, 23)).toBe(false);
    expect(on(11, 1, 0)).toBe(true);
    expect(on(11, 31)).toBe(true);
    expect(on(0, 6, 23)).toBe(true);
    expect(on(0, 7, 0)).toBe(false);
  });
});
