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

export type Analysis = "levels" | "filter" | "envelope" | "lfo" | "fx" | "master";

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

  set(track: number, param: number, byte: number): void {
    const cc = PARAM_CC[param];
    if (cc === undefined) throw new Error(`parameter ${param} has no CC`);
    const v = ccValueFor(byte);
    if (ccByte(v) !== byte) throw new Error(`byte ${byte} (parameter ${param}) is not CC-reachable`);
    this.events.push({ t: this.t, msg: { type: "cc", channel: track + 1, cc, value: v } });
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

export const SEQUENCES: ReadonlyArray<() => AbSequence> = [levels, filter, envelope, lfo, fx, master];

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
