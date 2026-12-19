import {
  type CatalogEntry,
  DEMO_USER_SAMPLES,
  demoState,
  PLUGS,
  parsePlugs,
  parseSlotMap,
  SLOT_CONFIGURATION,
} from "@zoon/core";
import { describe, expect, it } from "vitest";
import type { AppState } from "../src/state/app.ts";
import { currentSlots, firmwareNote, slotOptions, writeBlock } from "../src/state/slots.ts";
import { CATALOG } from "./fixtures/catalog.ts";

function demoSettings() {
  const files = demoState().files as Map<string, Uint8Array>;
  const slotConfiguration = files.get(SLOT_CONFIGURATION) ?? new Uint8Array();
  const plugs = files.get(PLUGS) ?? new Uint8Array();
  return { slotConfiguration, plugs, slotMap: parseSlotMap(slotConfiguration), plugsFile: parsePlugs(plugs) };
}

const fxOnly: CatalogEntry = {
  ...CATALOG[2],
  manifest: {
    ...CATALOG[2].manifest,
    name: "demo_fxonly",
    tape: undefined,
    plug: { ...CATALOG[2].manifest.plug, id: 62990, name: "fxonly", trackmask: 0x300 },
  },
};
const shared: CatalogEntry = {
  ...fxOnly,
  community: true,
  manifest: { ...fxOnly.manifest, name: "demo_shared", plug: { ...fxOnly.manifest.plug, id: 62500, name: "shared" } },
};
const catalog = [...CATALOG, fxOnly, shared];

const state = (patch: Partial<AppState>) => ({ device: null, lastSetup: null, backups: [], ...patch }) as AppState;
const live = () =>
  currentSlots(state({ device: { settings: demoSettings(), active: null, readAt: "2026-11-24T10:00:00Z" } }), catalog);
const names = (track: number, slot: number) => {
  const o = slotOptions(track, slot, live(), catalog);
  return { engines: o.engines.map((e) => e.manifest.plug.name), sounds: o.sounds.map((s) => s.name), clear: o.clear };
};

describe("community engines", () => {
  it("are offered apart from zoon's, where they fit", () => {
    const fx = slotOptions(8, 7, live(), catalog);
    expect(fx.engines.map((e) => e.manifest.plug.name)).toEqual(["smear", "fxonly"]);
    expect(fx.community.map((e) => e.manifest.plug.name)).toEqual(["shared"]);
    expect(slotOptions(4, 3, live(), catalog).community).toEqual([]);
  });
});

describe("slot options", () => {
  it("offers TE's effects where their buffer fits: delay on fx 1, not on fx 2", () => {
    expect(names(9, 7).sounds).toEqual(["chorus-80", "crush", "dist", "reverb", "rymd"]);
    expect(names(8, 7).sounds).toEqual(["chorus-80", "crush", "delay", "dist", "reverb", "rymd"]);
    expect(names(8, 7).engines).toEqual(["smear", "fxonly"]);
    // the sound in the slot is "as it is now", not an option; a filled slot may be cleared
    expect(names(8, 1)).toMatchObject({ clear: true, sounds: ["chorus-80", "crush", "dist", "reverb", "rymd"] });
    expect(names(8, 7).clear).toBe(false);
  });

  it("offers tape effects and TE's effects on tape slots 2–10, master effects only on master", () => {
    expect(names(10, 2)).toEqual({
      engines: ["smear"],
      sounds: ["chorus-80", "crush", "delay", "dist", "reverb", "rymd"],
      clear: false,
    });
    expect(names(10, 1)).toEqual({ engines: [], sounds: [], clear: false });
    expect(names(11, 2)).toEqual({ engines: ["glue"], sounds: [], clear: false });
  });

  it("offers TE's synths and kits on their tracks, and flags the last slot of your sample", () => {
    const bass = slotOptions(4, 3, live(), catalog);
    expect(bass.sounds.map((s) => s.name)).toEqual([
      "analog",
      "bow",
      "cluster",
      "digital",
      "electric",
      "ep",
      "organ",
      "saw",
      "shade",
    ]);
    expect(bass.sounds.every((s) => s.origin === "te" && s.icon?.startsWith("<svg"))).toBe(true);
    expect(bass.engines.map((e) => e.manifest.plug.name)).toEqual(["drift"]);
    const kick = slotOptions(0, 1, live(), catalog);
    expect(kick.engines.map((e) => e.manifest.plug.name)).toEqual(["tick"]);
    // the kick kits but the one in the slot: never another track's kit, nor your samples
    expect(kick.sounds.map((s) => [s.name, s.type])).toEqual([
      ["cuckoo kicks", "drum kit"],
      ["z-kicks", "drum kit"],
    ]);
    expect(kick.lastOfSample).toBeUndefined();
    const mine = slotOptions(3, DEMO_USER_SAMPLES[0].slot, live(), catalog);
    expect(mine).toMatchObject({ clear: true, lastOfSample: true });
    expect(mine.sounds.map((s) => s.name)).toEqual(["cuckoo fx", "te-fx", "z-fx"]);
    // in two slots, replacing one keeps it on the OP-Z
    const twice = live()!;
    const cells = twice.cells.get(3)!;
    twice.cells.set(3, [...cells, { ...cells.find((c) => c.slot === 4)!, slot: 5 }]);
    expect(slotOptions(3, 4, twice, catalog).lastOfSample).toBeUndefined();
  });

  it("hides TE's packs that TE's app doesn't offer: the drum sampler's kit, CuckooC_open and the red kits", () => {
    const current = live()!;
    const pack = (id: number, engine: string, name: string, flags = 0) => ({
      id,
      engine: `engines/${engine}.engine`,
      samples: `samplepacks/${name}.aif`,
      flags,
      version: 1,
    });
    current.plugs = {
      ...current.plugs!,
      plugs: [
        ...current.plugs!.plugs,
        pack(138, "synthsampler", "CuckooC_keypawn"),
        pack(139, "synthsampler", "CuckooC_open"),
        pack(144, "sampleplayergain", "UserSampler", 4),
        pack(125, "sampleplayergain", "redKicks"),
      ],
    };
    for (const track of [0, 1, 2, 3]) {
      const sounds = slotOptions(track, 6, current, catalog).sounds.map((s) => s.name);
      expect(sounds).not.toContain("UserSampler");
      expect(sounds).not.toContain("redKicks");
      expect(sounds.length).toBeGreaterThan(0);
    }
    const lead = slotOptions(5, 3, current, catalog).sounds.map((s) => s.name);
    expect(lead).toContain("cuckoo pawn");
    expect(lead).not.toContain("CuckooC_open");
  });

  it("offers the samples zoon gave an engine on synth tracks, under the engine's and the pack's names", () => {
    const current = live()!;
    const sample = {
      id: 62999,
      engine: "engines/host_probe.engine",
      samples: "samplepacks/hello-1a2b3c.aif",
      flags: 0,
      version: 1,
    };
    current.plugs = { ...current.plugs!, plugs: [...current.plugs!.plugs, sample] };
    expect(slotOptions(5, 3, current, catalog).sounds).toContainEqual({
      plugId: 62999,
      name: "host_probe hello-1a2b3c",
      type: "sample",
      origin: "other",
    });
    for (const track of [0, 8, 10]) {
      expect(slotOptions(track, 6, current, catalog).sounds.map((s) => s.plugId)).not.toContain(62999);
    }
  });
});

describe("current slots", () => {
  it("shows the last read while the OP-Z is away, with TE's names and icons", () => {
    const away = currentSlots(
      state({ lastSetup: { ...demoSettings(), at: "2026-11-20T09:00:00Z", from: "opz" } }),
      catalog,
    );
    expect(away).toMatchObject({ live: false, from: "opz", at: "2026-11-20T09:00:00Z" });
    expect(away?.cells.get(4)?.[0]).toMatchObject({ name: "analog", origin: "te" });
    expect(away?.cells.get(4)?.[0].icon).toMatch(/^<svg/);
  });
});

describe("write block", () => {
  it("stops writes to an OP-Z with an engine zoon doesn't know, as read from it, never from a backup", () => {
    const settings = demoSettings();
    expect(writeBlock(state({ device: { settings, active: null, readAt: "" } }))).toBeNull();
    const plugsFile = {
      engines: [...settings.plugsFile.engines, { path: "engines/dub.engine", memoryslot: 30, version: 1 }],
      plugs: [
        ...settings.plugsFile.plugs,
        { id: 61000, engine: "engines/dub.engine", samples: "", flags: 1, version: 1 },
      ],
    };
    const foreign = { ...settings, plugsFile };
    expect(writeBlock(state({ device: { settings: foreign, active: null, readAt: "" } }))).toMatch(/\(dub\)/);
    expect(writeBlock(state({ lastSetup: { ...foreign, at: "", from: "opz" } }))).toMatch(/\(dub\)/);
    expect(writeBlock(state({ lastSetup: { ...foreign, at: "", from: "backup" } }))).toBeNull();
  });

  it("warns when the OP-Z runs another OS, once it said which", () => {
    expect(firmwareNote(state({ connection: { status: "on" } }))).toBeNull();
    expect(firmwareNote(state({ connection: { status: "on", firmware: "1.2.45" } }))).toBeNull();
    expect(firmwareNote(state({ connection: { status: "on", firmware: "1.2.3" } }))).toMatch(
      /runs OS 1\.2\.3\. zoon is made and checked for 1\.2\.45/,
    );
    expect(firmwareNote(state({ connection: { status: "off", firmware: "1.2.3" } }))).toBeNull();
  });
});
