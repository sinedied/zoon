/**
 * The scripted A/B sequences: timed MIDI for the OP-Z, the same as an opzsim scenario, and the segments the report
 * measures. Parameters move by CC as the OP-Z's encoders would (CC value v → byte 2v + (v & 1)), so every byte here
 * is one a CC can reach (≡ 0 or 3 mod 4). Times are seconds from the start of the sequence; the scenario turns them
 * into steps at 120 BPM (8 per second).
 */

import { type AbMidi, CC_PARAM, ccByte, ccValueFor } from "./midi.ts";

export const TEMPO = 120;
const STEPS_PER_SECOND = TEMPO / 15;

/** OP-Z tracks (0-based) and their default MIDI channels (track + 1). */
export const TRACK = { bass: 4, lead: 5, fx1: 8, fx2: 9, master: 11 } as const;
const TRACK_NAMES = ["kick", "snare", "perc", "sample", "bass", "lead", "arp", "chord", "fx1", "fx2", "tape", "master"];
const PARAM_NAMES = [
  "p1",
  "p2",
  "attack",
  "decay",
  "sustain",
  "release",
  "fx1",
  "fx2",
  "filter",
  "resonance",
  "pan",
  "level",
  "portamento",
  "lfo_depth",
  "lfo_speed",
  "lfo_target",
  "lfo_shape",
  "note_style",
];
const PARAM_CC: Record<number, number> = Object.fromEntries(Object.entries(CC_PARAM).map(([cc, p]) => [p, Number(cc)]));

/** What the report measures; `timeline` is playback and recording only (levels per segment, no checks). */
export type Analysis = "levels" | "filter" | "envelope" | "lfo" | "fx" | "master" | "timeline";

export interface AbEvent {
  t: number;
  msg: AbMidi;
}

/** A stretch of the recording the report measures; `meta` says what was set (byte values, the note…). */
export interface Segment {
  name: string;
  from: number;
  to: number;
  /** a held note's start, for attack and decay measurements */
  noteOn?: number;
  noteOff?: number;
  meta: Record<string, number | string>;
}

export interface AbSequence {
  id: string;
  title: string;
  /** Hardware A/B checklist items (dev/docs/open-questions.md) and questions it settles. */
  settles: string;
  analysis: Analysis;
  seconds: number;
  /** OP-Z tracks whose MIDI channel must be enabled (Settings → MIDI, or config/midi.json track_enable). */
  tracks: number[];
  events: AbEvent[];
  segments: Segment[];
}

/** The bytes every sequence starts from on its track (all CC-reachable): P1/P2 0 (host_probe's sine), filter flat,
 * no resonance, instant attack, full sustain, short release, LFO off (depth 128, TE's speed 100, target 255, shape
 * 0), no sends, pan centre, level 255. */
export const REFERENCE: Readonly<Record<number, number>> = Object.freeze({
  0: 0,
  1: 0,
  2: 0,
  3: 64,
  4: 255,
  5: 32,
  6: 0,
  7: 0,
  8: 127,
  9: 0,
  10: 128,
  11: 255,
  13: 128,
  14: 100,
  15: 255,
  16: 0,
});

/** Builds a sequence's timeline. */
class Timeline {
  t = 1; /* a second of silence first: the capture's start and the noise floor */
  events: AbEvent[] = [];
  segments: Segment[] = [];

  set(track: number, param: number, byte: number, at = this.t): void {
    const cc = PARAM_CC[param];
    if (cc === undefined) throw new Error(`parameter ${param} has no CC`);
    const v = ccValueFor(byte);
    if (ccByte(v) !== byte) throw new Error(`byte ${byte} (parameter ${param}) is not CC-reachable`);
    this.events.push({ t: at, msg: { type: "cc", channel: track + 1, cc, value: v } });
  }

  send(msg: AbMidi, at = this.t): void {
    this.events.push({ t: at, msg });
  }

  /** A segment of `seconds` from now; `fill` adds its events (absolute times, from `t0`). */
  span(name: string, seconds: number, meta: Segment["meta"], fill: (t0: number) => void): void {
    const t0 = this.t;
    fill(t0);
    this.segments.push({ name, from: t0, to: t0 + seconds, meta });
    this.t = t0 + seconds;
  }

  reference(track: number, over: Record<number, number> = {}): void {
    for (const [p, b] of Object.entries({ ...REFERENCE, ...over })) this.set(track, Number(p), b);
  }

  /** A note held `hold` seconds, then `after` seconds of release; one segment over both. */
  note(track: number, name: string, note: number, hold: number, after: number, meta: Segment["meta"] = {}, vel = 127) {
    const on = this.t;
    this.events.push({ t: on, msg: { type: "noteOn", channel: track + 1, note, velocity: vel } });
    this.events.push({ t: on + hold, msg: { type: "noteOff", channel: track + 1, note } });
    this.segments.push({
      name,
      from: on,
      to: on + hold + after,
      noteOn: on,
      noteOff: on + hold,
      meta: { note, velocity: vel, ...meta },
    });
    this.t = on + hold + after;
  }

  wait(s: number): void {
    this.t += s;
  }

  done(id: string, title: string, settles: string, analysis: Analysis, tracks: number[]): AbSequence {
    const end = this.t + 1;
    for (const tr of tracks)
      if (tr < 8) this.events.push({ t: end - 0.5, msg: { type: "allNotesOff", channel: tr + 1 } });
    this.events.sort((a, b) => a.t - b.t);
    return { id, title, settles, analysis, seconds: end, tracks, events: this.events, segments: this.segments };
  }
}

const A4 = 69;
const C2 = 36;
const C4 = 60;
const C6 = 84;

function levels(): AbSequence {
  const L = new Timeline();
  L.reference(TRACK.lead);
  L.wait(0.5);
  for (const vel of [127, 64, 1]) L.note(TRACK.lead, `velocity ${vel}`, A4, 2, 1, { level: 255 }, vel);
  for (const level of [128, 0]) {
    L.set(TRACK.lead, 11, level);
    L.wait(0.5);
    L.note(TRACK.lead, `level ${level}`, A4, 2, 1, { level });
  }
  L.set(TRACK.lead, 11, 255);
  for (const pan of [0, 64, 192, 255]) {
    L.set(TRACK.lead, 10, pan);
    L.wait(0.5);
    L.note(TRACK.lead, `pan ${pan}`, A4, 2, 1, { pan });
  }
  return L.done("levels", "velocity, level and pan laws on the lead track", "#1, #4 (OS side), Q-Z1", "levels", [
    TRACK.lead,
  ]);
}

function filter(): AbSequence {
  const L = new Timeline();
  const run = (track: number, label: string, cuts: number[], res: number) => {
    L.reference(track, { 0: 224, 9: res }); /* P1 224: host_probe's noise */
    L.wait(0.5);
    for (const f of cuts) {
      L.set(track, 8, f);
      L.wait(0.4); /* the parameter smoothing settles (~0.1 s time constant) */
      L.note(track, `${label} filter ${f}${res ? ` res ${res}` : ""}`, C2, 1.6, 0.4, {
        filter: f,
        resonance: res,
        track,
      });
    }
  };
  run(TRACK.lead, "lead", [127, 0, 24, 48, 72, 96, 112, 120, 136, 160, 184, 208, 232, 255], 0);
  run(TRACK.lead, "lead", [127, 72, 184], 112);
  run(TRACK.bass, "bass", [127, 72, 112, 184], 0);
  return L.done(
    "filter",
    "the track filter's response (filter ÷ flat), resonance, the bass track",
    "#2, Q-Z1",
    "filter",
    [TRACK.lead, TRACK.bass],
  );
}

function envelope(): AbSequence {
  const L = new Timeline();
  L.reference(TRACK.lead, { 5: 0 });
  L.wait(0.5);
  for (const a of [0, 32, 64, 128]) {
    L.set(TRACK.lead, 2, a);
    L.wait(0.3);
    L.note(TRACK.lead, `attack ${a}`, C4, a >= 128 ? 4 : 2, 0.7, { attack: a });
  }
  L.set(TRACK.lead, 2, 0);
  for (const r of [32, 64, 128]) {
    L.set(TRACK.lead, 5, r);
    L.wait(0.3);
    L.note(TRACK.lead, `release ${r}`, C4, 1, r >= 128 ? 5 : 3, { release: r });
  }
  L.set(TRACK.lead, 5, 0);
  L.set(TRACK.lead, 4, 0);
  for (const d of [32, 64]) {
    L.set(TRACK.lead, 3, d);
    L.wait(0.3);
    L.note(TRACK.lead, `decay ${d}`, C4, 4, 0.5, { decay: d });
  }
  return L.done("envelope", "attack, release and decay times", "#5, Q-Z3", "envelope", [TRACK.lead]);
}

function lfo(): AbSequence {
  const L = new Timeline();
  L.reference(TRACK.lead, { 11: 128, 13: 192, 15: 224, 16: 0 }); /* level 128 ± half, on level, sine */
  L.wait(0.5);
  for (const speed of [0, 64, 127, 192, 255]) {
    L.set(TRACK.lead, 14, speed);
    L.wait(0.3);
    L.note(TRACK.lead, `level, sine, speed ${speed}`, C6, speed === 127 ? 13 : 4, 0.5, {
      speed,
      target: "level",
      shape: "sine",
    });
  }
  L.set(TRACK.lead, 15, 160); /* pitch */
  L.set(TRACK.lead, 16, 48); /* square */
  L.set(TRACK.lead, 13, 255); /* full depth */
  L.set(TRACK.lead, 14, 64); /* a cycle per beat */
  L.wait(0.3);
  L.note(TRACK.lead, "pitch, square, full depth", C4, 4, 0.5, { speed: 64, target: "pitch", shape: "square" });
  return L.done("lfo", "LFO rates (synced and free) on level, depth on pitch", "#3, Q-Z1", "lfo", [TRACK.lead]);
}

function fx(): AbSequence {
  const L = new Timeline();
  L.reference(TRACK.lead, { 5: 0 });
  L.wait(0.5);
  L.set(TRACK.lead, 6, 128);
  L.wait(0.3);
  L.note(TRACK.lead, "fx1 send 128", C4, 0.12, 3.5, { fx1: 128 });
  L.set(TRACK.lead, 6, 0);
  L.set(TRACK.lead, 7, 128);
  L.wait(0.3);
  L.note(TRACK.lead, "fx2 send 128", C4, 0.12, 7, { fx2: 128 });
  L.set(TRACK.lead, 7, 255);
  L.wait(0.3);
  L.note(TRACK.lead, "fx2 send 255", C4, 0.12, 7, { fx2: 255 });
  return L.done("fx", "FX1 delay repeats and FX2 reverb decay, through the sends", "#8 (sends, delay, reverb)", "fx", [
    TRACK.lead,
  ]);
}

function master(): AbSequence {
  const L = new Timeline();
  L.reference(TRACK.lead, { 5: 0, 11: 255 });
  L.wait(0.5);
  for (const vel of [127, 32]) {
    for (let i = 0; i < 4; i++) L.note(TRACK.lead, `burst vel ${vel} #${i + 1}`, C2, 0.25, 0.25, { velocity: vel });
    L.wait(1);
  }
  L.note(TRACK.lead, "held loud note", C2, 3, 1, {});
  return L.done(
    "master",
    "the master stage on bursts (compressor with the project's punch, drive)",
    "#8 (punch, drive)",
    "master",
    [TRACK.lead],
  );
}

/** What a stress run starts from and leaves on the lead track: the reference with P1 and P2 centred. */
export const STRESS_REST: Readonly<Record<number, number>> = Object.freeze({ ...REFERENCE, 0: 128, 1: 128 });

/** A hang repro for a synth engine on the lead track: every risky dimension in its own labelled segment, one at a
 * time, with a short silence between them; the log and the report name the segment playing when the OP-Z froze. */
function stress(): AbSequence {
  const L = new Timeline();
  const tr = TRACK.lead;
  const ch = tr + 1;
  const hold = (notes: readonly number[], on: number, off: number) => {
    for (const note of notes) {
      L.send({ type: "noteOn", channel: ch, note, velocity: 100 }, on);
      L.send({ type: "noteOff", channel: ch, note }, off);
    }
  };
  /** A hit every `every` s for `seconds`, each held `len` s, cycling through `hits` (a note or a chord each). */
  const strike = (
    hits: readonly (number | readonly number[])[],
    t0: number,
    seconds: number,
    every: number,
    len = 0,
  ) => {
    for (let k = 0; k < Math.round(seconds / every); k++) {
      const hit = hits[k % hits.length]!;
      hold(typeof hit === "number" ? [hit] : hit, t0 + k * every, t0 + k * every + len);
    }
  };
  /** A parameter's CC value moved linearly through `values`, a step every 20 ms. */
  const sweep = (param: number, values: readonly number[], t0: number, seconds: number) => {
    const steps = Math.round(seconds / 0.02);
    const legs = values.length - 1;
    let last = -1;
    for (let k = 0; k <= steps; k++) {
      const x = (k / steps) * legs;
      const i = Math.min(legs - 1, Math.floor(x));
      const v = Math.round(values[i]! + (values[i + 1]! - values[i]!) * (x - i));
      if (v !== last) L.set(tr, param, ccByte(v), t0 + k * 0.02);
      last = v;
    }
  };
  const bend = (value: number, at: number) => L.send({ type: "bend", channel: ch, value }, at);
  const seg = (name: string, seconds: number, meta: Segment["meta"], fill: (t0: number) => void, gap = 0.5) => {
    L.span(name, seconds, meta, fill);
    L.wait(gap);
  };
  /* in the silence before the next segment, so the log shows them before its start */
  const restore = (...params: number[]) => {
    for (const p of params) L.set(tr, p, STRESS_REST[p]!, L.t - 0.25);
  };

  L.reference(tr, STRESS_REST);
  L.wait(0.5);

  for (let note = 24; note <= 127; note = note === 126 ? 127 : note + 6)
    seg(`range: note ${note}`, 0.6, { group: "range", note }, (t) => hold([note], t, t + 0.4), 0.15);
  L.wait(0.35);

  const low = [36, 40, 43, 48];
  const high = [96, 100, 103, 108];
  seg("poly: 4-note chord, low", 2.6, { group: "poly", notes: low.join(" ") }, (t) => hold(low, t, t + 2));
  seg("poly: 4-note chord, high", 2.6, { group: "poly", notes: high.join(" ") }, (t) => hold(high, t, t + 2));
  const six = [36, 48, 60, 72, 84, 96];
  seg("poly: 6 notes, twice the lead's 3 voices", 3, { group: "poly", notes: six.join(" ") }, (t) => {
    six.forEach((n, i) => {
      hold([n], t + 0.05 * i, t + 2.5);
    });
  });

  const hits = (every: string, len: number, notes: readonly (number | readonly number[])[]) => ({
    every,
    held: `${len} s`,
    notes: notes.map((h) => (typeof h === "number" ? h : h.join("+"))).join(" "),
  });
  const r16 = [60, 64, 67, 72];
  const r32 = [96, 100, 103, 108, 115, 120];
  const chords = [
    [48, 55, 60, 64],
    [84, 91, 96, 100],
  ];
  seg("retrigger: 16ths, overlapping", 3.3, { group: "retrigger", ...hits("1/16", 0.3, r16) }, (t) =>
    strike(r16, t, 3, 0.125, 0.3),
  );
  seg("retrigger: 32nds, overlapping, high", 3.3, { group: "retrigger", ...hits("1/32", 0.2, r32) }, (t) =>
    strike(r32, t, 3, 0.0625, 0.2),
  );
  seg("retrigger: same note, 64ths", 2.3, { group: "retrigger", ...hits("1/64", 0.02, [72]) }, (t) =>
    strike([72], t, 2, 0.03125, 0.02),
  );
  seg("retrigger: 4-note chords every 16th", 3.3, { group: "retrigger", ...hits("1/16", 0.1, chords) }, (t) =>
    strike(chords, t, 3, 0.125, 0.1),
  );

  for (const [where, note] of [
    ["low", 36],
    ["high", 108],
  ] as const) {
    const corners = [
      [0, 0],
      [255, 0],
      [0, 255],
      [255, 255],
    ] as const;
    seg(`p1/p2: 0 and 255, ${where} note`, 3.6, { group: "p1/p2", note, "p1/p2": "0/0 255/0 0/255 255/255" }, (t) => {
      corners.forEach(([p1, p2], i) => {
        L.set(tr, 0, p1, t + 0.8 * i);
        L.set(tr, 1, p2, t + 0.8 * i);
      });
      hold([note], t, t + 3.2);
    });
    seg(`p1/p2: swept, ${where} note`, 4.4, { group: "p1/p2", note, p1: "0→255→0", p2: "255→0→255" }, (t) => {
      sweep(0, [0, 127, 0], t, 4);
      sweep(1, [127, 0, 127], t, 4);
      hold([note], t, t + 4);
    });
  }
  restore(0, 1);

  seg("adsr: attack 255 (slowest), held", 2.4, { group: "adsr", attack: 255, note: 60 }, (t) => {
    L.set(tr, 2, 255, t);
    hold([60], t, t + 2);
  });
  const quick = [60, 64, 67, 72];
  seg(
    "adsr: attack, decay, sustain, release 0, 32nds",
    2.3,
    { group: "adsr", adsr: "0 0 0 0", ...hits("1/32", 0.04, quick) },
    (t) => {
      for (const p of [2, 3, 4, 5]) L.set(tr, p, 0, t);
      strike(quick, t, 2, 0.0625, 0.04);
    },
  );
  const spread = [36, 43, 50, 57, 64, 71, 78, 85, 92, 99, 106, 113];
  seg(
    "adsr: release 255, 16ths across the range, then their tails",
    6,
    { group: "adsr", release: 255, ...hits("1/16", 0.06, spread) },
    (t) => {
      L.set(tr, 3, 64, t);
      L.set(tr, 4, 255, t);
      L.set(tr, 5, 255, t);
      strike(spread, t, 4, 0.125, 0.06);
    },
  );
  restore(5);
  L.wait(1); /* the release tails fade */
  restore(2, 3, 4);

  /* LFO bytes: target P1 0–31, P2 32–63, pitch 160–191; shape sine 0, square 48, saw (single) 255; depth 128 = off */
  const lfo = (
    name: string,
    target: number,
    shape: number,
    depth: number,
    extra: Segment["meta"],
    fill: (t: number) => void,
  ) =>
    seg(`lfo: ${name}`, 3, { group: "lfo", target, shape, depth, speed: 255, ...extra }, (t) => {
      L.set(tr, 15, target, t);
      L.set(tr, 16, shape, t);
      L.set(tr, 14, 255, t);
      L.set(tr, 13, depth, t);
      fill(t);
    });
  lfo("pitch, sine, depth 255, speed 255", 160, 0, 255, { note: 60 }, (t) => hold([60], t, t + 2.5));
  lfo("pitch, square, high note", 160, 48, 255, { note: 120 }, (t) => hold([120], t, t + 2.5));
  lfo("pitch, depth 0 (full down), low note", 160, 0, 0, { note: 36 }, (t) => hold([36], t, t + 2.5));
  const saws = [60, 67, 72, 79];
  lfo("pitch, saw (single) restarted by 16ths", 160, 255, 255, { notes: saws.join(" ") }, (t) =>
    strike(saws, t, 2.5, 0.125, 0.1),
  );
  lfo("p1, sine, depth 255, speed 255", 0, 0, 255, { note: 60 }, (t) => hold([60], t, t + 2.5));
  lfo("p2, sine, depth 255, speed 255", 32, 0, 255, { note: 60 }, (t) => hold([60], t, t + 2.5));
  restore(13, 14, 15, 16);

  for (const note of [36, 127])
    seg(`bend: -8192 then +8191, note ${note}`, 2.8, { group: "bend", note, bend: "-8192 / +8191" }, (t) => {
      bend(-8192, t);
      hold([note], t, t + 2.4);
      bend(8191, t + 1);
      bend(0, t + 2);
    });
  for (const note of [36, 120])
    seg(`bend: jumps every 5 ms, note ${note}`, 2.3, { group: "bend", note, bend: "±max every 5 ms" }, (t) => {
      hold([note], t, t + 2);
      for (let k = 0; k < 400; k++) bend(k % 2 ? 8191 : -8192, t + k * 0.005);
      bend(0, t + 2);
    });

  const pad = [48, 55, 60, 64];
  seg("mix: level 255 → 0 → 255", 3.4, { group: "mix", level: "255→0→255", notes: pad.join(" ") }, (t) => {
    hold(pad, t, t + 3);
    sweep(11, [127, 0, 127], t, 3);
  });
  seg("mix: pan 0 → 255 → 0", 3.4, { group: "mix", pan: "0→255→0", notes: pad.join(" ") }, (t) => {
    hold(pad, t, t + 3);
    sweep(10, [0, 127, 0], t, 3);
  });
  restore(10, 11);

  seg("combo: note 127, bend +8191, LFO on pitch at full, P1/P2 255", 3.4, { group: "combo", note: 127 }, (t) => {
    for (const [p, b] of [
      [0, 255],
      [1, 255],
      [15, 160],
      [16, 0],
      [14, 255],
      [13, 255],
    ] as const)
      L.set(tr, p, b, t);
    bend(8191, t);
    hold([127], t, t + 3);
    bend(0, t + 3);
  });

  seg(
    "end: all notes off, every CC restored, bend 0",
    1,
    { group: "end" },
    (t) => {
      L.send({ type: "allNotesOff", channel: ch }, t);
      bend(0, t);
      L.reference(tr, STRESS_REST);
    },
    0,
  );
  return L.done(
    "stress",
    "a synth on the lead track through every risky dimension, one labelled segment at a time",
    "hang repro; playback and recording only (levels per segment, no checks)",
    "timeline",
    [tr],
  );
}

export const SEQUENCES: ReadonlyArray<() => AbSequence> = [levels, filter, envelope, lfo, fx, master, stress];

/** A segment's meta as `key value, …` (its group left out: the name starts with it). */
export function metaText(meta: Segment["meta"]): string {
  return Object.entries(meta)
    .filter(([k]) => k !== "group")
    .map(([k, v]) => `${k} ${v}`)
    .join(", ");
}

/** One log line naming segment `i`: number, times, name and meta. */
export function segmentLine(seq: AbSequence, i: number): string {
  const s = seq.segments[i]!;
  const meta = metaText(s.meta);
  return `── segment ${i + 1}/${seq.segments.length} (${s.from.toFixed(2)}–${s.to.toFixed(2)} s): ${s.name}${meta ? ` · ${meta}` : ""}`;
}

/** A sequence's messages and segment starts in time order (a segment's start before the messages at its time). */
export type Cue = { t: number; msg: AbMidi } | { t: number; segment: number };

export function cues(seq: AbSequence): Cue[] {
  const starts: Cue[] = seq.segments.map((s, segment) => ({ t: s.from, segment }));
  return [...starts, ...seq.events].sort((a, b) => a.t - b.t);
}

export function sequence(id: string): AbSequence {
  for (const make of SEQUENCES) {
    const s = make();
    if (s.id === id) return s;
  }
  throw new Error(`no sequence ${id} (${SEQUENCES.map((m) => m().id).join(", ")})`);
}

/** What the OP-Z holds that MIDI can't set, written down at the run: the simulator renders with the same. */
export interface ReferenceState {
  tempo: number;
  mixer: { drum: number; synth: number; punch: number; master: number };
  /** FX1, FX2 and master tracks' 18 bytes (from the spare project), when known */
  tracks: Partial<Record<number, number[]>>;
  fx2: "fdnreverb" | "reverb";
  fxTiming: number;
}

export const DEFAULT_REFERENCE: ReferenceState = {
  tempo: TEMPO,
  mixer: { drum: 128, synth: 128, punch: 0, master: 128 },
  tracks: {},
  fx2: "fdnreverb",
  fxTiming: 5,
};

const step = (t: number) => Number((t * STEPS_PER_SECOND).toFixed(4));

/** The sequence as an opzsim scenario with the OS chain on (engine on the lead and bass tracks). */
export function toScenario(seq: AbSequence, ref: ReferenceState = DEFAULT_REFERENCE): string {
  const out = [
    `# opz ab ${seq.id}: ${seq.title} (generated)`,
    `tempo ${ref.tempo}`,
    `steps ${step(seq.seconds)}`,
    "tail 0",
    "chain on",
    `fx2 ${ref.fx2}`,
    ...Object.entries(ref.mixer).map(([g, b]) => `mixer ${g} ${b}`),
    "allow p1 p2 level pan pitch velocity filter host env",
  ];
  if (ref.fxTiming !== 5) out.push(`seq 2 ${ref.fxTiming}`);
  for (const [t, bytes] of Object.entries(ref.tracks)) {
    if (bytes) out.push(`track ${TRACK_NAMES[Number(t)]}`, `preset ${bytes.join(" ")}`);
  }
  const used = new Set(seq.events.map((e) => e.msg.channel - 1));
  for (const tr of [...used].sort((a, b) => a - b)) {
    out.push(`track ${TRACK_NAMES[tr]}`);
    const open = new Map<number, AbEvent>();
    for (const e of seq.events.filter((x) => x.msg.channel - 1 === tr)) {
      const m = e.msg;
      if (m.type === "cc") {
        const p = CC_PARAM[m.cc]!;
        const s = step(e.t);
        out.push(`param ${PARAM_NAMES[p]} ${ccByte(m.value)}${s > step(1) ? ` ${s}` : ""}`);
      } else if (m.type === "noteOn") open.set(m.note, e);
      else if (m.type === "noteOff") {
        const on = open.get(m.note);
        if (on && on.msg.type === "noteOn") {
          out.push(`note ${step(on.t)} ${m.note} ${step(e.t - on.t)} ${on.msg.velocity}`);
          open.delete(m.note);
        }
      } else if (m.type === "bend") out.push(`bend ${step(e.t)} ${Math.round((m.value / 8192) * 200)}`);
    }
  }
  return `${out.join("\n")}\n`;
}
