/**
 * The active track's overview, as TE's app shows it (UIOverviewPanel, UIFxPanel): every parameter of the track at
 * once, grouped by page, the page the dials are on lit in the encoders' colours, the others grey. zoon's names
 * throughout (an engine's own names, zones and lines), the held step's locks over the values, the sequencer under it.
 * Per kind: instruments sound, envelope, LFO or arp, mix and track. FX1/FX2 sound, LFO, the sends into them and their
 * timing and dry level. The tape and master every page they have, with the tracks marked into the tape or transposed
 * by master's notes, and master's mixer. Pure helpers over the store.
 */

import { TRACKS } from "@zoon/core";
import {
  type KnobView,
  knobView,
  type PageKey,
  type PlugInfo,
  pageFor,
  type TrackKindName,
  type TrackView,
  trackKind,
  trackPages,
} from "@zoon/core/play/naming.ts";
import { P } from "@zoon/core/play/params.ts";
import type { LiveStore } from "../../state/live.ts";
import { DIALS, type Dial, GROUPS } from "./screen-state.ts";

export interface Section {
  key: PageKey;
  /** TE's word for it: sound, envelope, lfo, arp, mix, track. */
  title: string;
  /** The dials turn this page now (the track section: track is held). */
  lit: boolean;
  knobs: KnobView[];
}

/** A level drawn as a meter: a send, a mixer group. */
export interface Meter {
  /** The track it comes from, null for a mixer group or the volume. */
  track: number | null;
  /** The parameter byte it reads, for the fresh flash. */
  index: number | null;
  label: string;
  value: number;
  display: string;
}

export interface Marked {
  track: number;
  label: string;
  on: boolean;
}

export interface HeldStep {
  step: number;
  /** Its first note's length in steps, TE's way: `(duration >> 8) / 24`. */
  length: string | null;
  /** Its first note's start, in ticks from the step. */
  timing: string | null;
  notes: number[];
  /** How many parameters it locks. */
  locks: number;
}

export interface Sequencer {
  trigs: boolean[];
  count: number;
  /** Step length as TE's app shows it (9 is 16, 10 steps on each trig). */
  stepLength: string;
  /** Steps × step length, the track's length in sixteenths. */
  trackLength: number;
  /** The playhead, while playing. */
  head: number | null;
  held: number | null;
}

export interface Overview {
  track: number;
  kind: TrackKindName;
  view: TrackView;
  plug: PlugInfo;
  /** What the dials turn now. */
  lit: PageKey | null;
  sections: Partial<Record<PageKey, Section>>;
  held: HeldStep | null;
  seq: Sequencer;
  /** FX1/FX2: each instrument track's send into it, then the tape's. */
  sends: Meter[] | null;
  /** The tape: the tracks marked into it. Master: the tracks its notes transpose. */
  marked: Marked[] | null;
  /** Master: the mixer's groups and the volume knob. */
  mixer: Meter[] | null;
}

const TITLES: Record<PageKey, string> = {
  sound: "sound",
  envelope: "envelope",
  lfo: "lfo",
  arp: "arp",
  mix: "mix",
  track: "track",
};

/** TE's step length: 9 shows 16, 10 steps on each trig. */
export function stepLengthText(length: number): string {
  if (length === 9) return "16";
  if (length === 10) return "1 (step on trig)";
  return String(Math.max(1, length));
}

function stepTimes(length: number): number {
  if (length === 9) return 16;
  return length === 10 || length < 1 ? 1 : length;
}

function heldStep(store: LiveStore, track: number, step: number): HeldStep {
  const notes = store.model.notes(track, step) ?? [];
  const first = notes[0];
  let length: string | null = null;
  if (first) {
    const steps = (first.duration >> 8) / 24;
    length = steps < 1 ? steps.toFixed(1) : String(Math.round(steps));
  }
  const timing = first ? (first.micro > 0 ? `+${first.micro}` : String(first.micro)) : null;
  const locks = store.model.step(track, step)?.locked.filter(Boolean).length ?? 0;
  return { step, length, timing, notes: notes.map((n) => n.note), locks };
}

function meter(store: LiveStore, track: number, index: number, label: string): Meter {
  const value = store.model.sound(track)?.bytes[index] ?? 0;
  return { track, index, label, value, display: `${Math.round((value * 100) / 255)}` };
}

function marks(mask: number, tracks: readonly number[]): Marked[] {
  return tracks.map((t) => ({ track: t, label: TRACKS[t]!.label, on: ((mask >> t) & 1) === 1 }));
}

/** The active track's overview, null before the bank or on no track. */
export function overviewOf(store: LiveStore): Overview | null {
  const m = store.model;
  const track = m.activeTrack;
  if (track === null) return null;
  const view = store.view(track);
  if (!view) return null;
  const kind = trackKind(track);
  const ui = m.ui;
  const pages = trackPages(view);
  const dial = ui?.track ? "track" : (pageFor(view, ui?.page ?? 0)?.key ?? null);
  const sections: Partial<Record<PageKey, Section>> = {};
  for (const p of pages) {
    sections[p.key] = { key: p.key, title: TITLES[p.key], lit: p.key === dial, knobs: p.knobs };
  }
  const rec = view.record;
  const count = rec && rec.stepCount > 0 ? rec.stepCount : 16;
  const stepLength = rec?.stepLength ?? 1;
  const held = ui?.heldStep ?? null;
  const playing = m.play?.playing ?? false;
  const seq: Sequencer = {
    trigs: m.trigs(track) ?? new Array<boolean>(16).fill(false),
    count,
    stepLength: stepLengthText(stepLength),
    trackLength: count * stepTimes(stepLength),
    head: playing ? (m.playhead(store.now())?.[track] ?? null) : null,
    held,
  };
  let sends: Meter[] | null = null;
  let marked: Marked[] | null = null;
  let mixer: Meter[] | null = null;
  if (kind === "fx") {
    const index = track === 8 ? P.fx1 : P.fx2;
    sends = [...TRACKS.slice(0, 8).map((t) => meter(store, t.index, index, t.label)), meter(store, 10, index, "tape")];
  }
  const masks = m.sends();
  if (kind === "tape" && masks) marked = marks(masks.tape, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  if (kind === "master") {
    if (masks) marked = marks(masks.master, [0, 1, 2, 3, 4, 5, 6, 7]);
    const g = m.global?.block;
    mixer = [
      ...(g
        ? GROUPS.map((label, i) => ({
            track: null,
            index: null,
            label,
            value: g.groups[i]!,
            display: `${Math.round((g.groups[i]! * 100) / 255)}`,
          }))
        : []),
      ...(m.synth
        ? [
            {
              track: null,
              index: null,
              label: "volume",
              value: m.synth.volume,
              display: `${Math.round((m.synth.volume * 100) / 255)}`,
            },
          ]
        : []),
    ];
  }
  return {
    track,
    kind,
    view,
    plug: view.plug,
    lit: dial,
    sections,
    held: held === null ? null : heldStep(store, track, held),
    seq,
    sends,
    marked,
    mixer,
  };
}

/** A knob's encoder colour: its place on its page (all four turn something, the track page's included). */
export function dialOf(_section: Section, i: number): Dial | null {
  return DIALS[i] ?? null;
}

/** The FX tracks' track section without the timing and dry level their sound row already shows. */
export function fxTrackKnobs(o: Overview): KnobView[] {
  return (o.sections.track?.knobs ?? []).filter((k) => k.label !== "timing" && k.index !== P.portamento);
}

/** One FX knob of the track section by its label or byte (timing, the dry level). */
export function trackKnob(o: Overview, pick: (k: KnobView) => boolean): KnobView | null {
  return o.sections.track?.knobs.find(pick) ?? null;
}

/** The most recently turned byte of the active track and how long ago (ms), Infinity when none. */
export function lastTurned(store: LiveStore, o: Overview): { knob: KnobView; age: number } | null {
  let best: { index: number; age: number } | null = null;
  for (let i = 0; i < 18; i++) {
    const age = store.age(o.track, i);
    if (age !== Number.POSITIVE_INFINITY && (best === null || age < best.age)) best = { index: i, age };
  }
  if (best === null) return null;
  return { knob: knobView(o.view, best.index), age: best.age };
}
