/**
 * The demo OP-Z for the live screen: the factory-like demo with zoon engines on some tracks of project 1, and a
 * script that plays it like a person would (tracks and pages switched, a knob turned, tempo and mixer held, a locked
 * step held), as a pure function of time: `update(t)` sends only what changed since the last call.
 */

import type { EngineManifest, Preset } from "../engine/manifest.ts";
import { PATTERN_LAYOUT, SOUND_BYTES } from "../formats/pattern.ts";
import { projectPath, setTrackPlug } from "../formats/project.ts";
import {
  PLUGS,
  parsePlugs,
  parseSlotMap,
  SLOT_CONFIGURATION,
  serializePlugs,
  serializeSlotMap,
} from "../formats/settings.ts";
import { defaultBytes, modelBytes } from "../play/params.ts";
import { demoState } from "./demo.ts";
import type { FakeButton, FakeOpz, FakeState } from "./opz.ts";

export interface DemoEngine {
  /** 0–11. */
  track: number;
  manifest: EngineManifest;
  /** Its 18 bytes in pattern 1 (a preset's values). */
  sound?: readonly number[];
}

const BANK_AT = 4 + 568;

/** The released engines the demo puts on its tracks, when they are at hand. */
export const DEMO_ENGINES: Readonly<Record<string, number>> = { nioh: 0, supasaw: 5, rebound: 8, gater: 10, push: 11 };

/** The demo's engines among these, each with its first preset for its track as its sound. */
export function pickDemoEngines(
  list: readonly { manifest: EngineManifest; presets?: readonly Preset[] }[],
): DemoEngine[] {
  const out: DemoEngine[] = [];
  for (const { manifest, presets } of list) {
    const track = DEMO_ENGINES[manifest.name];
    if (track === undefined) continue;
    const slot = track >= 4 && track <= 7 ? track - 4 : 0;
    const preset = presets?.find((p) => p.slot === slot && p.index === 0) ?? presets?.[0];
    out.push({ track, manifest, sound: preset?.values });
  }
  return out;
}

/** The demo OP-Z with these zoon engines in slot 2 of their track, active on it in project 1. */
export function liveDemoState(engines: readonly DemoEngine[] = []): FakeState {
  const state = demoState();
  const files = state.files as Map<string, Uint8Array>;
  const plugs = parsePlugs(files.get(PLUGS)!);
  const slots = parseSlotMap(files.get(SLOT_CONFIGURATION)!);
  let project = files.get(projectPath(1))!;
  // TE's tracks start from the lab's neutral sounds (LFO off, filter flat), the effects from their defaults
  for (let t = 0; t < 12; t++) {
    const bytes = t === 8 || t === 9 || t === 11 ? modelBytes(t) : defaultBytes(t);
    project.set(bytes, BANK_AT + PATTERN_LAYOUT.sounds + t * SOUND_BYTES);
  }
  for (const e of engines) {
    const { plug, name, memoryslot, engine_version } = e.manifest;
    const path = `engines/${name}.engine`;
    if (!plugs.engines.some((x) => x.path === path)) plugs.engines.push({ path, memoryslot, version: engine_version });
    plugs.plugs = plugs.plugs.filter((p) => p.id !== plug.id);
    plugs.plugs.push({ id: plug.id, engine: path, samples: "", flags: plug.flags, version: plug.version });
    let track = slots.tracks.find((t) => t.index === e.track);
    if (!track) {
      track = { index: e.track, packs: [] };
      slots.tracks.push(track);
    }
    track.packs = [...track.packs.filter((p) => p.slot !== 2), { id: plug.id, slot: 2 }];
    project = setTrackPlug(project, e.track, plug.id);
    if (e.sound?.length === SOUND_BYTES) {
      project.set(e.sound, BANK_AT + PATTERN_LAYOUT.sounds + e.track * SOUND_BYTES);
    }
  }
  // A lock on lead step 4 (P1 40, filter 60) and notes there, for the held step.
  const lead = 5;
  const step = BANK_AT + PATTERN_LAYOUT.steps + (lead * 16 + 3) * PATTERN_LAYOUT.stepRecord;
  project[step + 18] = 40;
  project[step + 18 + 8] = 60;
  project[step + 36] = 0xff;
  project[step + 36 + 8] = 0xff;
  for (const s of [0, 3, 6, 10]) {
    const note = BANK_AT + PATTERN_LAYOUT.notes + (s * 55 + 12) * PATTERN_LAYOUT.noteRecord;
    project.set([0x30, 0x18, 0, 0, 60 + s, 100, 0, 0], note);
  }
  plugs.plugs.sort((a, b) => a.id - b.id);
  files.set(PLUGS, serializePlugs(plugs));
  files.set(SLOT_CONFIGURATION, serializeSlotMap(slots));
  files.set(projectPath(1), project);
  return state;
}

export interface DemoScene {
  track: number;
  seconds: number;
  /** Buttons held from `from` to `to` seconds into the scene. */
  holds?: { button: FakeButton; from: number; to: number }[];
  /** A step held from `from` to `to` seconds into the scene. */
  step?: { step: number; from: number; to: number };
}

/** Lead, tape, master, kick, FX 1, arp. */
export const DEMO_SCENES: readonly DemoScene[] = [
  { track: 5, seconds: 9, step: { step: 3, from: 6, to: 8 } },
  { track: 10, seconds: 6 },
  { track: 11, seconds: 7, holds: [{ button: "tempo", from: 4, to: 5.5 }] },
  { track: 0, seconds: 8, holds: [{ button: "mixer", from: 5.5, to: 7 }] },
  { track: 8, seconds: 6 },
  { track: 6, seconds: 6 },
];

/** Pages a track's dials have, and the first byte of each (dev/docs/host.md § Pages). */
function pagesOf(track: number): number[] {
  if (track < 8) return [0, 2, 13, 6];
  if (track < 10) return [0, 13];
  if (track === 10) return [0, 6];
  return [0, 2];
}

const BUTTONS: readonly FakeButton[] = ["shift", "tempo", "mixer", "screen", "stop", "record", "track", "project"];
const PAGE_SECONDS = 2;
const KNOB_PERIOD = 2.5;

export class LiveDemo {
  readonly fake: FakeOpz;
  readonly scenes: readonly DemoScene[];
  private last: { track: number; page: number; held: Set<FakeButton>; step: number | null; knob: number } | null = null;

  constructor(fake: FakeOpz, scenes: readonly DemoScene[] = DEMO_SCENES) {
    this.fake = fake;
    this.scenes = scenes;
  }

  get length(): number {
    return this.scenes.reduce((s, x) => s + x.seconds, 0);
  }

  /** The script's state at `t` seconds. */
  at(t: number): {
    track: number;
    page: number;
    held: Set<FakeButton>;
    step: number | null;
    knob: number;
    byte: number;
  } {
    let x = ((t % this.length) + this.length) % this.length;
    let scene = this.scenes[0]!;
    for (const s of this.scenes) {
      scene = s;
      if (x < s.seconds) break;
      x -= s.seconds;
    }
    const held = new Set<FakeButton>();
    for (const h of scene.holds ?? []) if (x >= h.from && x < h.to) held.add(h.button);
    const step = scene.step && x >= scene.step.from && x < scene.step.to ? scene.step.step : null;
    const pages = pagesOf(scene.track);
    const page = Math.floor(x / PAGE_SECONDS) % pages.length;
    const knob = Math.round(128 + 110 * Math.sin((2 * Math.PI * t) / KNOB_PERIOD));
    return { track: scene.track, page, held, step, knob, byte: pages[page]! };
  }

  /** Send what changed since the last update. */
  update(t: number): void {
    const next = this.at(t);
    const f = this.fake;
    const last = this.last;
    if (!last) f.livePlaying(true);
    if (last?.track !== next.track) f.liveTrack(next.track);
    if (last?.page !== next.page || last.step !== next.step) f.liveUi({ page: next.page, heldStep: next.step });
    for (const b of BUTTONS) {
      const was = last?.held.has(b) ?? false;
      if (was !== next.held.has(b)) f.liveHold(b, next.held.has(b));
    }
    // the knob turns only while nothing is held (a held button shows its own screen)
    if (!next.held.size && next.step === null && next.knob !== last?.knob) {
      f.liveParam(next.track, next.byte, next.knob);
    }
    this.last = { ...next };
  }
}
