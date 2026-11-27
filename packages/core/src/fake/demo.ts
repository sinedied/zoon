/**
 * A factory-like OP-Z for the demo and the tests: every drum and synth slot filled, TE's effects on fx 1 and the same
 * without delay on fx 2 (slots 7–10 free), TE's tape on tape slot 1 and chorus on master slot 1 (a second chorus plug
 * registered in no slot),
 * three of the user's own samples on the sample track (one in slot 4), ten projects (1–6 with used patterns) and the
 * content-mode config files. Plug ids, sample names and contents are made up; TE engine names appear only as strings.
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
/** The user's own samples on the demo unit: file name and sample-track slot. */
export const DEMO_USER_SAMPLES: readonly { name: string; slot: number }[] = [
  { name: "my-sample-1.aif", slot: 4 },
  { name: "my-sample-2.aif", slot: 9 },
  { name: "my-sample-3.aif", slot: 10 },
];
export const DEMO_TAPE_PLUG = 38;
export const DEMO_MASTER_PLUG = 39;

/** The plug id of a user sample: crc32 of its path, as the OP-Z makes it. */
export function userSamplePlugId(name: string): number {
  return crc32(utf8(`samplepacks/user/${name}`));
}

/** A demo factory pack's plug id (TE range) for drum track t, slot s. */
function packId(t: number, s: number): number {
  return 100 + t * 10 + s;
}

/** The made-up file of a demo factory pack: no real OP-Z has one (TE's packs are `samplepacks/<Name>.aif`). */
function packFile(t: number, s: number): string {
  return `samplepacks/demo-${DRUMS[t]}-${s}.aif`;
}

/**
 * Whether these plugs are the demo OP-Z's: at least three of its made-up factory packs, each under its own plug id.
 * A backup of the demo must never be taken for a backup of a real OP-Z, let alone restored on one.
 */
export function isDemoPlugs(plugs: PlugsFile): boolean {
  let hits = 0;
  for (const p of plugs.plugs) {
    const m = /^samplepacks\/demo-(kick|snare|perc|sample)-(\d+)\.aif$/.exec(p.samples);
    if (m && p.id === packId(DRUMS.indexOf(m[1]!), Number(m[2]))) hits += 1;
  }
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
  DRUMS.forEach((_name, t) => {
    const packs: { id: number; slot: number }[] = [];
    for (let s = 1; s <= 10; s++) {
      const mine = t === 3 ? DEMO_USER_SAMPLES.find((u) => u.slot === s) : undefined;
      if (mine) {
        packs.push({ id: userSamplePlugId(mine.name), slot: s });
        continue;
      }
      if (t === 0 && s === 10) {
        packs.push({ id: packId(0, 1), slot: s }); // the same pack twice: content mode shows ~name.aif
        continue;
      }
      const id = packId(t, s);
      const samples = packFile(t, s);
      plugs.push({ id, engine: "engines/sampleplayergain.engine", samples, flags: 0, version: 1 });
      files.set(samples, demoAiff(id));
      packs.push({ id, slot: s });
    }
    tracks.push({ index: t, packs });
  });
  for (const u of DEMO_USER_SAMPLES) {
    const samples = `samplepacks/user/${u.name}`;
    const id = userSamplePlugId(u.name);
    plugs.push({ id, engine: "engines/sampleplayergain.engine", samples, flags: 2, version: 1 });
    files.set(samples, demoAiff(id % 1000, 400));
  }
  SYNTHS.forEach((name, i) => {
    plugs.push({ id: i + 1, engine: `engines/${name}.engine`, samples: "", flags: 0, version: 25 });
  });
  for (let t = 4; t <= 7; t++) tracks.push({ index: t, packs: SYNTHS.map((_, i) => ({ id: i + 1, slot: i + 1 })) });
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
