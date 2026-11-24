import type { CatalogEntry } from "@zoon/core";
import { TRACKS } from "@zoon/core";
import { describe, expect, it } from "vitest";
import { base64ToBytes, bundleFromCatalog, fitsTrack } from "../src/services/catalog.ts";
import { formatBytes, zipFileName } from "../src/services/files.ts";
import { capabilityNote, detectOs } from "../src/services/platform.ts";
import { loadSafetyBackup, saveSafetyBackup } from "../src/services/prefs.ts";
import { AppController, stepKeyFor } from "../src/state/app.ts";

const entry = (kind: "synth" | "drum" | "fx", trackmask: number, tape?: boolean, master?: boolean): CatalogEntry => ({
  manifest: {
    name: `t_${kind}`,
    kind,
    summary: "",
    memoryslot: 80,
    engine_version: 1,
    plug: { id: 62001, version: 1, name: kind, trackmask, flags: 0, parameter_names: ["a", "b"] },
    presets: "presets.json",
    tape,
    master,
  },
  presets: [],
  engine: btoa("\x01\x02\x03"),
  sha256: "x",
});

describe("catalog", () => {
  it("offers engines only on the tracks they are made for", () => {
    const synth = entry("synth", 0xf0);
    const drum = entry("drum", 0x0f);
    const fx = entry("fx", 0x300);
    const tapeFx = entry("fx", 0x300, true);
    expect(fitsTrack(synth, TRACKS[4])).toBe(true);
    expect(fitsTrack(synth, TRACKS[0])).toBe(false);
    expect(fitsTrack(drum, TRACKS[2])).toBe(true);
    expect(fitsTrack(drum, TRACKS[5])).toBe(false);
    expect(fitsTrack(fx, TRACKS[8])).toBe(true);
    expect(fitsTrack(fx, TRACKS[11])).toBe(false);
    expect(fitsTrack(tapeFx, TRACKS[10])).toBe(true);
    expect(fitsTrack(synth, TRACKS[10])).toBe(false);
    const masterFx = entry("fx", 0x800, undefined, true);
    expect(fitsTrack(masterFx, TRACKS[11])).toBe(true);
    expect(fitsTrack(masterFx, TRACKS[8])).toBe(false);
    expect(fitsTrack(masterFx, TRACKS[10])).toBe(false);
    expect(fitsTrack(entry("fx", 0xb00), TRACKS[11])).toBe(false);
  });

  it("decodes the embedded engine bytes", () => {
    expect([...base64ToBytes(btoa("\x00\xff\x10"))]).toEqual([0, 255, 16]);
    expect([...bundleFromCatalog({ ...entry("fx", 0x300), sha256: "demo" }).engine]).toEqual([1, 2, 3]);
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

  it("explains what this browser can't do", () => {
    const caps = {
      midi: true,
      disk: true,
      shareFiles: false,
      persist: true,
      standalone: false,
      secure: true,
      os: "desktop" as const,
    };
    expect(capabilityNote(caps)).toBeNull();
    expect(capabilityNote({ ...caps, midi: false, os: "ios" })).toMatch(/Web MIDI browser/);
    expect(capabilityNote({ ...caps, midi: false })).toMatch(/Chrome or Edge/);
  });
});

describe("prefs", () => {
  const memory = () => {
    const items = new Map<string, string>();
    return { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v) };
  };

  it("keeps the safety backup on until it is turned off, and remembers the choice", () => {
    const storage = memory();
    expect(loadSafetyBackup(storage)).toBe(true);
    saveSafetyBackup(false, storage);
    expect(loadSafetyBackup(storage)).toBe(false);
    saveSafetyBackup(true, storage);
    expect(loadSafetyBackup(storage)).toBe(true);
  });

  it("falls back to on when storage is blocked", () => {
    const blocked = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(loadSafetyBackup(blocked)).toBe(true);
    expect(() => saveSafetyBackup(false, blocked)).not.toThrow();
  });
});

describe("step lights", () => {
  it("maps device paths to their light", () => {
    expect(stepKeyFor("settings/slotConfiguration.json")).toBe("slots");
    expect(stepKeyFor("settings/plugs.json")).toBe("plugs");
    expect(stepKeyFor("projects/project07.opz")).toBe("p7");
    expect(stepKeyFor("engines/drift.engine")).toBe("engines");
    expect(stepKeyFor("something/else")).toBeNull();
  });

  it("gives each engine of an install its own light", () => {
    const app = new AppController();
    const job = app.startJob("install", "installing", [
      { key: "engines/a.engine", label: "a", state: "off" },
      { key: "engines/b.engine", label: "b", state: "off" },
      { key: "plugs", label: "plugs", state: "off" },
    ]);
    app.progress(job.id, "engines/b.engine", "install", 100, 1000);
    expect(app.state.job?.steps.map((s) => s.state)).toEqual(["done", "active", "off"]);
    expect(app.state.job?.phase).toBe("sending b.engine 10%");
  });
});
