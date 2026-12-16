/**
 * The demo OP-Z for the live screen: the factory-like demo with zoon engines on some tracks of project 1, and a
 * script that plays it like a person would (tracks and pages switched, a knob turned, tempo and mixer held, a locked
 * step held), as a pure function of time: `update(t)` sends only what changed since the last call.
 */

import type { EngineManifest, Preset } from "../engine/manifest.ts";
import { NOTE_OFFSETS, PATTERN_LAYOUT, SLOTS_PER_STEP, SOUND_BYTES } from "../formats/pattern.ts";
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
/** The lights track's plug in every project seen. */
const LIGHTS_PLUG = 146;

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
  // A lock on lead step 4 (P1 40, filter 60) and notes there, for the held step, and three step components on it
  // (ramp up 3, random 5, glide 2) for its components panel.
  const lead = 5;
  const step = BANK_AT + PATTERN_LAYOUT.steps + (lead * 16 + 3) * PATTERN_LAYOUT.stepRecord;
  const components = (1 << 4) | (1 << 6) | (1 << 7);
  project.set([components & 0xff, components >> 8], step);
  project[step + 2 + 4] = 3;
  project[step + 2 + 6] = 5;
  project[step + 2 + 7] = 2;
  project[step + 18] = 40;
  project[step + 18 + 8] = 60;
  project[step + 36] = 0xff;
  project[step + 36 + 8] = 0xff;
  // the lead's C, E, G, B, marked on master: its chord's notes move it, C major's I, IV, vi, V in latch style
  const melody = [60, 64, 67, 71];
  [0, 3, 6, 10].forEach((s, i) => {
    const note =
      BANK_AT + PATTERN_LAYOUT.notes + (s * SLOTS_PER_STEP + NOTE_OFFSETS[lead]!) * PATTERN_LAYOUT.noteRecord;
    project.set([0x30, 0x18, 0, 0, melody[i]!, 100, 0, 0], note);
  });
  project.set([1 << lead, 0], BANK_AT + PATTERN_LAYOUT.masterSend);
  project[BANK_AT + PATTERN_LAYOUT.sounds + 11 * SOUND_BYTES + 17] = 0;
  for (const [s, note] of [
    [0, 60],
    [4, 65],
    [8, 57],
    [12, 67],
  ] as const) {
    const at = BANK_AT + PATTERN_LAYOUT.notes + (s * SLOTS_PER_STEP + NOTE_OFFSETS[11]!) * PATTERN_LAYOUT.noteRecord;
    project.set([0x30, 0x18, 0, 0, note, 100, 0, 0], at);
  }
  // The lights track: TE's lights plug and default sound (pattern 5 scrolling right), a flash (C4) on step 5, the note
  // follow (E4) for steps 9–12, a sweep (G4) on step 14.
  const lights = 14;
  project = setTrackPlug(project, lights, LIGHTS_PLUG);
  const sound = BANK_AT + PATTERN_LAYOUT.sounds + lights * SOUND_BYTES;
  project.fill(0, sound, sound + SOUND_BYTES);
  project.set([167, 119], sound);
  project[sound + 8] = 187;
  project[sound + 9] = 255;
  for (const [s, note, steps] of [
    [4, 60, 1],
    [8, 64, 4],
    [13, 67, 1],
  ] as const) {
    const at =
      BANK_AT + PATTERN_LAYOUT.notes + (s * SLOTS_PER_STEP + NOTE_OFFSETS[lights]!) * PATTERN_LAYOUT.noteRecord;
    const ticks = steps * 24 * 256;
    project.set([ticks & 0xff, (ticks >> 8) & 0xff, ticks >> 16, 0, note, 100, 0, 0], at);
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
  /** A step selected (shift held with it) from `from` to `to`: its components panel. */
  select?: { step: number; from: number; to: number };
  /** Punch-in notes (MIDI channel 13) played from `from` to `to`. */
  punch?: { note: number; from: number; to: number }[];
  /** Mic mode on from `from` to `to`, the mic into these FX (bit 0 FX1, bit 1 FX2). */
  mic?: { from: number; to: number; effect: number };
  /** The sampler open from `from` to `to` on a slice, its second page from `page[0]` to `page[1]`, a sampling in `record`. */
  sampler?: { from: number; to: number; slice: number; page: [number, number]; record: [number, number] };
  /** A module plugged in for the scene. */
  module?: string;
}

/** Punch-in note of key `key` (0–11) on octave `octave` (0–7 a track, 8 the drums, 9 the synths). */
const punch = (octave: number, key: number, from: number, to: number) => ({ note: 5 + octave * 12 + key, from, to });

/**
 * Lead (a held step, then its components), tape, master (tempo held), kick (mixer held, then shift held long: its
 * punch-in effects), FX 1 (project held), arp, the performance, module, lights and motion tracks, the mic.
 */
export const DEMO_SCENES: readonly DemoScene[] = [
  { track: 5, seconds: 11, step: { step: 3, from: 6, to: 8 }, select: { step: 3, from: 8.5, to: 10.5 } },
  { track: 10, seconds: 6 },
  { track: 11, seconds: 7, holds: [{ button: "tempo", from: 4, to: 5.5 }] },
  {
    track: 0,
    seconds: 10,
    holds: [
      { button: "mixer", from: 5.5, to: 7 },
      { button: "shift", from: 7.5, to: 9.7 },
    ],
    punch: [punch(0, 2, 8, 8.8), punch(0, 5, 8.9, 9.6)],
  },
  { track: 8, seconds: 7, holds: [{ button: "project", from: 4.5, to: 6 }] },
  { track: 6, seconds: 6 },
  { track: 12, seconds: 6, punch: [punch(8, 6, 1, 2.5), punch(9, 7, 3, 4.5)] },
  { track: 13, seconds: 6, module: "line", holds: [{ button: "shift", from: 3.5, to: 5.5 }] },
  { track: 14, seconds: 6 },
  { track: 15, seconds: 5 },
  { track: 3, seconds: 5, mic: { from: 0.5, to: 4.5, effect: 1 } },
  { track: 1, seconds: 8, sampler: { from: 0.5, to: 7.5, slice: 2, page: [3, 4.5], record: [5, 7] } },
];

/** Pages a track's dials have, and the first byte of each (dev/docs/host.md § Pages): none on the performance and lights tracks. */
function pagesOf(track: number): number[] {
  if (track < 8 || track === 13 || track === 15) return [0, 2, 13, 6];
  if (track < 10) return [0, 13];
  if (track === 10) return [0, 6];
  if (track === 11) return [0];
  return [];
}

const BUTTONS: readonly FakeButton[] = ["shift", "tempo", "mixer", "screen", "stop", "record", "track", "project"];
const PAGE_SECONDS = 2;
const KNOB_PERIOD = 2.5;

export class LiveDemo {
  readonly fake: FakeOpz;
  readonly scenes: readonly DemoScene[];
  /** Where the punch-in notes go (a link's channel messages). */
  readonly midi: (message: Uint8Array) => void;
  private last: ReturnType<LiveDemo["at"]> | null = null;

  constructor(
    fake: FakeOpz,
    scenes: readonly DemoScene[] = DEMO_SCENES,
    midi: (message: Uint8Array) => void = () => {},
  ) {
    this.fake = fake;
    this.scenes = scenes;
    this.midi = midi;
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
    selected: number | null;
    knob: number;
    byte: number | null;
    notes: number[];
    mic: { mode: boolean; level: number; effect: number };
    sampler: { open: boolean; slice: number | null; page: number; record: number; level: number };
    module: string | null;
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
    const sel = scene.select;
    const selected = sel && x >= sel.from && x < sel.to ? sel.step : null;
    if (selected !== null) held.add("shift");
    const notes = (scene.punch ?? []).filter((n) => x >= n.from && x < n.to).map((n) => n.note);
    const m = scene.mic && x >= scene.mic.from && x < scene.mic.to ? scene.mic : null;
    // the mic's level follows a voice: up and down twice a second
    const level = m ? 1 + Math.round(11 * Math.abs(Math.sin(2 * Math.PI * t))) : 1;
    const mic = { mode: m !== null, level, effect: m?.effect ?? 0 };
    const sm = scene.sampler && x >= scene.sampler.from && x < scene.sampler.to ? scene.sampler : null;
    const rec = sm && x >= sm.record[0] && x < sm.record[1] ? sm.record : null;
    const sampler = {
      open: sm !== null,
      slice: sm ? sm.slice : null,
      page: sm && x >= sm.page[0] && x < sm.page[1] ? 1 : 0,
      record: rec ? 1 + Math.floor((16 * (x - rec[0])) / (rec[1] - rec[0])) : 0,
      level: sm ? Math.round(13 * Math.abs(Math.sin(3 * Math.PI * t))) : 0,
    };
    const pages = pagesOf(scene.track);
    const page = pages.length ? Math.floor(x / PAGE_SECONDS) % pages.length : 0;
    const knob = Math.round(128 + 110 * Math.sin((2 * Math.PI * t) / KNOB_PERIOD));
    const byte = sm ? null : (pages[page] ?? null);
    return {
      track: scene.track,
      page,
      held,
      step,
      selected,
      knob,
      byte,
      notes,
      mic,
      sampler,
      module: scene.module ?? null,
    };
  }

  /** Send what changed since the last update. */
  update(t: number): void {
    const next = this.at(t);
    const f = this.fake;
    const last = this.last;
    if (!last) f.livePlaying(true);
    if (last?.track !== next.track) f.liveTrack(next.track);
    if (last?.page !== next.page || last.step !== next.step || last.selected !== next.selected) {
      f.liveUi({ page: next.page, heldStep: next.step, selectedStep: next.selected });
    }
    for (const b of BUTTONS) {
      const was = last?.held.has(b) ?? false;
      if (was !== next.held.has(b)) f.liveHold(b, next.held.has(b));
    }
    for (const n of last?.notes ?? []) if (!next.notes.includes(n)) this.midi(Uint8Array.of(0x8c, n, 0));
    for (const n of next.notes) if (!last?.notes.includes(n)) this.midi(Uint8Array.of(0x9c, n, 100));
    const lm = last?.mic;
    if (!lm || lm.mode !== next.mic.mode || lm.level !== next.mic.level || lm.effect !== next.mic.effect) {
      f.liveMic(next.mic);
    }
    const ls = last?.sampler;
    const ns = next.sampler;
    if (!ls || ls.open !== ns.open || ls.slice !== ns.slice || ls.page !== ns.page || ls.record !== ns.record) {
      f.liveSampler(
        { open: ns.open, slice: ns.slice, page: ns.page, record: ns.record },
        { pitch: -250, gain: 4, playMode: 1 },
      );
    }
    if (ls?.level !== ns.level) f.liveAudio({ level: ns.level });
    if (last?.module !== next.module) {
      f.liveModule(
        next.module
          ? { name: next.module, connected: true, status: 1 << 22 }
          : { name: "", connected: false, status: 0 },
      );
    }
    // the knob turns only while nothing is held (a held button shows its own screen)
    if (!next.held.size && next.step === null && next.byte !== null && next.knob !== last?.knob) {
      f.liveParam(next.track, next.byte, next.knob);
    }
    this.last = { ...next };
  }
}
