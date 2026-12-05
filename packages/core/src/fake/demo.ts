/**
 * A factory-like OP-Z for the demo and the tests: three of TE's kits in slots 1–3 of each drum track (the rest empty),
 * every synth slot filled, TE's effects on fx 1 and the same without delay on fx 2 (slots 7–10 free), TE's tape on
 * tape slot 1 and chorus on master slot 1, two of the user's own samples (a kit in sample slot 4, a sample in lead
 * slot 10), ten projects (1–6 with used patterns) and the content-mode config files. Plug ids and sample contents are
 * made up; TE's engine and pack names appear only as strings.
 */

import { utf8 } from "../bytes.ts";
import { crc32 } from "../crc32.ts";
import { makeDemoProject, projectPath } from "../formats/project.ts";
import {
  type DeviceEngine,
  type DevicePlug,
  PLUGS,
  type PlugsFile,
  parsePlugs,
  SLOT_CONFIGURATION,
  type SlotTrack,
  serializePlugs,
  serializeSlotMap,
} from "../formats/settings.ts";
import { emptyUserPresets, USER_PRESETS } from "../formats/userpresets.ts";
import { PROJECT_COUNT } from "../tracks.ts";
import { demoAiff } from "./aiff.ts";
import type { FakeState } from "./opz.ts";

const SYNTHS = [
  "analoga",
  "digital",
  "fm003b",
  "saw013a",
  "organ",
  "ep",
  "electric",
  "cluster",
  "chord",
  "ministringshort",
];
/** TE's effect plugs (ids 30–36), then the order the OP-Z lists them on fx 1; fx 2 the same without delay. */
const FX = ["delay", "reverb", "fdnreverb", "chorus", "chorus2", "dist", "crush"];
const FX1_SLOTS = ["delay", "reverb", "dist", "crush", "fdnreverb", "chorus2"];
/** Memory slots of the TE engines above. */
const MEMORY: Record<string, number> = {
  analoga: 27,
  digital: 62,
  fm003b: 13,
  saw013a: 16,
  organ: 18,
  ep: 4,
  electric: 77,
  cluster: 83,
  chord: 59,
  ministringshort: 82,
  delay: 61,
  reverb: 66,
  fdnreverb: 89,
  chorus: 60,
  chorus2: 88,
  dist: 78,
  crush: 79,
  sampleplayergain: 10,
  synthsampler: 68,
  tapetwo: 9,
};
const DRUMS = ["kick", "snare", "perc", "sample"];
/** TE's kits in drum slots 1–3, by track (`samplepacks/<name>.aif`): te, z and cuckoo, as a factory unit has them. */
const KITS: readonly (readonly string[])[] = [
  ["TeKicks", "AlainKicks", "CuckooKicks"],
  ["TeSnares", "AlainSnares", "CuckooSnares"],
  ["TePercs", "AlainPerc", "CuckooPerc"],
  ["TeFX", "AlainFX", "CuckooFX"],
];
/** The red kits earlier demos had in slot 2, under the same plug ids: their backups may still be around. */
const EARLIER_SLOT_2 = ["redKicks", "redSnares", "redPerc", "redFX"];
/** The user's own samples on the demo unit: a kit on the sample track, a sample on the lead track. */
export const DEMO_USER_SAMPLES: readonly { name: string; track: number; slot: number }[] = [
  { name: "my-kit.aif", track: 3, slot: 4 },
  { name: "my-sample.aif", track: 5, slot: 10 },
];
export const DEMO_TAPE_PLUG = 38;
export const DEMO_MASTER_PLUG = 39;

/** The plug id of a user sample: crc32 of its path, as the OP-Z makes it. */
export function userSamplePlugId(name: string): number {
  return crc32(utf8(`samplepacks/user/${name}`));
}

/** A demo kit's plug id (101–112): never the one TE gives that pack (71, 121–145), so the demo stands out. */
function packId(t: number, k: number): number {
  return 101 + t * 3 + k;
}

function packFile(t: number, k: number): string {
  return `samplepacks/${KITS[t]![k]}.aif`;
}

/** Earlier demos' made-up packs (`samplepacks/demo-kick-1.aif`, plug 101): their backups may still be around. */
function isOldDemoPack(p: DevicePlug): boolean {
  const m = /^samplepacks\/demo-(kick|snare|perc|sample)-(\d+)\.aif$/.exec(p.samples);
  return m !== null && p.id === 100 + DRUMS.indexOf(m[1]!) * 10 + Number(m[2]);
}

/**
 * Whether these plugs are the demo OP-Z's: at least three of its kits, each under its demo plug id (or an earlier
 * demo's made-up packs). A backup of the demo must never be taken for a backup of a real OP-Z, let alone restored on
 * one.
 */
export function isDemoPlugs(plugs: PlugsFile): boolean {
  const kits = new Map(KITS.flatMap((names, t) => names.map((_, k) => [packFile(t, k), packId(t, k)] as const)));
  EARLIER_SLOT_2.forEach((name, t) => {
    kits.set(`samplepacks/${name}.aif`, packId(t, 1));
  });
  let hits = 0;
  for (const p of plugs.plugs) if (kits.get(p.samples) === p.id || isOldDemoPack(p)) hits += 1;
  return hits >= 3;
}

/** Whether a backup's plugs.json (`settings/plugs.json`) is the demo OP-Z's. */
export function isDemoBackup(backup: { files: Map<string, Uint8Array> }): boolean {
  const plugs = backup.files.get(PLUGS);
  if (plugs === undefined) return false;
  try {
    return isDemoPlugs(parsePlugs(plugs));
  } catch {
    return false;
  }
}

export function demoState(): FakeState {
  const files = new Map<string, Uint8Array>();
  const engines: DeviceEngine[] = Object.entries(MEMORY).map(([name, memoryslot]) => ({
    path: `engines/${name}.engine`,
    memoryslot,
    version: 2,
  }));
  const plugs: DevicePlug[] = [];
  const tracks: SlotTrack[] = [];
  KITS.forEach((names, t) => {
    const packs = names.map((_, k) => {
      const id = packId(t, k);
      const samples = packFile(t, k);
      plugs.push({ id, engine: "engines/sampleplayergain.engine", samples, flags: 0, version: 1 });
      files.set(samples, demoAiff(id));
      return { id, slot: k + 1 };
    });
    tracks.push({ index: t, packs });
  });
  SYNTHS.forEach((name, i) => {
    plugs.push({ id: i + 1, engine: `engines/${name}.engine`, samples: "", flags: 0, version: 25 });
  });
  for (let t = 4; t <= 7; t++) tracks.push({ index: t, packs: SYNTHS.map((_, i) => ({ id: i + 1, slot: i + 1 })) });
  for (const u of DEMO_USER_SAMPLES) {
    const samples = `samplepacks/user/${u.name}`;
    const id = userSamplePlugId(u.name);
    const engine = u.track < 4 ? "engines/sampleplayergain.engine" : "engines/synthsampler.engine";
    plugs.push({ id, engine, samples, flags: 2, version: 1 });
    files.set(samples, demoAiff(id % 1000, 400));
    const track = tracks.find((t) => t.index === u.track)!;
    track.packs = [...track.packs.filter((p) => p.slot !== u.slot), { id, slot: u.slot }];
  }
  FX.forEach((name, i) => {
    plugs.push({ id: 30 + i, engine: `engines/${name}.engine`, samples: "", flags: 1, version: 3 });
  });
  for (const t of [8, 9]) {
    const names = t === 8 ? FX1_SLOTS : FX1_SLOTS.filter((name) => name !== "delay");
    tracks.push({ index: t, packs: names.map((name, i) => ({ id: 30 + FX.indexOf(name), slot: i + 1 })) });
  }
  plugs.push({ id: DEMO_TAPE_PLUG, engine: "engines/tapetwo.engine", samples: "", flags: 1, version: 1 });
  tracks.push({ index: 10, packs: [{ id: DEMO_TAPE_PLUG, slot: 1 }] });
  plugs.push({ id: DEMO_MASTER_PLUG, engine: "engines/chorus.engine", samples: "", flags: 1, version: 3 });
  tracks.push({ index: 11, packs: [{ id: DEMO_MASTER_PLUG, slot: 1 }] });
  plugs.sort((a, b) => a.id - b.id);
  engines.sort((a, b) => (a.path < b.path ? -1 : 1));
  files.set(PLUGS, serializePlugs({ engines, plugs }));
  files.set(SLOT_CONFIGURATION, serializeSlotMap({ tracks }));

  const trackPlugs = tracks
    .slice()
    .sort((a, b) => a.index - b.index)
    .map((t) => t.packs[0]?.id ?? 0);
  const used = [2, 3, 1, 4, 1, 2, 0, 0, 0, 0];
  for (let n = 1; n <= PROJECT_COUNT; n++) {
    files.set(projectPath(n), makeDemoProject(1000 + n, { usedPatterns: used[n - 1], trackPlugs }));
  }

  files.set(USER_PRESETS, emptyUserPresets());
  files.set("config/general.json", utf8(JSON.stringify({ backlit_keys: false, disable_start_sound: false })));
  files.set(
    "config/midi.json",
    utf8(JSON.stringify({ channel_one_to_active: false, enable_program_change: true, timing_clock_in: true })),
  );
  files.set("config/dmx.json", utf8(JSON.stringify({ universe: 0, channels: [] })));
  return { files, active: { project: 1, pattern: 1 } };
}
