/**
 * An A/B run's report: the OP-Z's recording and the simulator's render of the same sequence, aligned, measured per
 * segment (sequences.ts) and compared, as report.md with PNG plots in the run folder.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunInfo } from "../commands/ab.ts";
import {
  alignLag,
  balanceDb,
  blockRms,
  cents,
  decayT60,
  edcDb,
  lfoRate,
  peak,
  pitchTrack,
  rms,
  thirdOctaveBands,
  toDb,
} from "./analyze.ts";
import { linePlot, type Series } from "./plot.ts";
import { type AbSequence, metaText, type Segment, sequence } from "./sequences.ts";
import { type Audio, readWav, resample } from "./wav.ts";

export const RATE = 44100;
const BLOCK = 64;

interface Side {
  l: Float64Array;
  r: Float64Array;
  mono: Float64Array;
}

function load(path: string): { side: Side; rate: number } {
  const a: Audio = readWav(new Uint8Array(readFileSync(path)));
  const ch = a.channels.map((c) => resample(c, a.rate, RATE));
  const l = ch[0]!;
  const r = ch[1] ?? l;
  const mono = new Float64Array(l.length);
  for (let i = 0; i < l.length; i++) mono[i] = 0.5 * (l[i]! + r[i]!);
  return { side: { l, r, mono }, rate: a.rate };
}

function silence(frames: number): Side {
  const z = new Float64Array(frames);
  return { l: z, r: z, mono: z };
}

function shift(s: Side, lag: number): Side {
  const cut = (x: Float64Array) => {
    const y = new Float64Array(x.length);
    for (let i = 0; i < y.length; i++) {
      const j = i + lag;
      y[i] = j >= 0 && j < x.length ? x[j]! : 0;
    }
    return y;
  };
  return { l: cut(s.l), r: cut(s.r), mono: cut(s.mono) };
}

const idx = (t: number) => Math.max(0, Math.round(t * RATE));
const fmt = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : "—");
const sgn = (x: number, d = 1) => (Number.isFinite(x) ? `${x >= 0 ? "+" : ""}${x.toFixed(d)}` : "—");

/** The steady part of a held note: from 0.5 s after its start to 0.2 s before its end (or the segment's end). */
function steady(s: Segment): [number, number] {
  const from = (s.noteOn ?? s.from) + Math.min(0.5, ((s.noteOff ?? s.to) - (s.noteOn ?? s.from)) / 3);
  const to = (s.noteOff ?? s.to) - 0.2;
  return [idx(from), idx(Math.max(to, from + 0.05))];
}

interface Row {
  what: string;
  device: string;
  sim: string;
  diff: string;
  ok: boolean | null;
}

function table(rows: Row[]): string {
  const head = "| | OP-Z | simulator | difference | |\n|---|---|---|---|---|";
  const mark = (ok: boolean | null) => (ok === null ? "" : ok ? "ok" : "**differs**");
  return `${head}\n${rows.map((r) => `| ${r.what} | ${r.device} | ${r.sim} | ${r.diff} | ${mark(r.ok)} |`).join("\n")}`;
}

function envelopePlot(dev: Side, sim: Side, title: string, from = 0, to = dev.mono.length): Uint8Array {
  const series: Series[] = [];
  for (const [name, x, color] of [
    ["OP-Z", dev.mono, "#d0342c"],
    ["simulator", sim.mono, "#2a6fdb"],
  ] as const) {
    const env = blockRms(x.subarray(from, Math.min(to, x.length)), BLOCK);
    series.push({
      name,
      color,
      x: Array.from(env, (_, i) => (from + i * BLOCK) / RATE),
      y: Array.from(env, (v) => toDb(v)),
    });
  }
  return linePlot({ title, xLabel: "time (s)", yLabel: "RMS (dBFS)", series, yRange: [-90, 0] });
}

type Section = { md: string; plots: Record<string, Uint8Array>; rows: Row[] };

function levels(seq: AbSequence, dev: Side, sim: Side): Section {
  const rows: Row[] = [];
  const level = (s: Side, seg: Segment) => {
    const [a, b] = steady(seg);
    return { db: toDb(rms(s.mono, a, b)), bal: balanceDb(s.l, s.r, a, b) };
  };
  const ref = seq.segments[0]!;
  const d0 = level(dev, ref);
  const s0 = level(sim, ref);
  rows.push({
    what: `${ref.name}: level (absolute)`,
    device: `${fmt(d0.db)} dBFS`,
    sim: `${fmt(s0.db)} dBFS`,
    diff: `${sgn(d0.db - s0.db)} dB`,
    ok: null,
  });
  for (const seg of seq.segments.slice(1)) {
    const d = level(dev, seg);
    const s = level(sim, seg);
    const dd = d.db - d0.db;
    const ds = s.db - s0.db;
    rows.push({
      what: `${seg.name}: level re ${ref.name}`,
      device: `${sgn(dd)} dB`,
      sim: `${sgn(ds)} dB`,
      diff: `${sgn(dd - ds)} dB`,
      ok: Math.abs(dd - ds) <= 0.5 || (dd < -60 && ds < -60),
    });
    if (seg.meta.pan !== undefined)
      rows.push({
        what: `${seg.name}: balance L/R`,
        device: `${sgn(d.bal)} dB`,
        sim: `${sgn(s.bal)} dB`,
        diff: `${sgn(d.bal - s.bal)} dB`,
        ok: Math.abs(d.bal - s.bal) <= 0.5 || (Math.abs(d.bal) > 40 && Math.abs(s.bal) > 40),
      });
  }
  return {
    md: "Steady RMS of each held A4 (0.5 s after the note-on to 0.2 s before the note-off), relative to the first note; the absolute level includes the volume knob and the USB gain.",
    plots: {},
    rows,
  };
}

function filter(seq: AbSequence, dev: Side, sim: Side): Section {
  const rows: Row[] = [];
  const plots: Record<string, Uint8Array> = {};
  const groups = new Map<string, { ref: Segment; segs: Segment[] }>();
  for (const seg of seq.segments) {
    const key = `${seg.meta.track === 4 ? "bass" : "lead"} res ${seg.meta.resonance}`;
    if (seg.meta.filter === 127) groups.set(key, { ref: seg, segs: [] });
    else groups.get(key)?.segs.push(seg);
  }
  let n = 0;
  for (const [key, g] of groups) {
    const bands = (s: Side, seg: Segment) => {
      const [a, b] = steady(seg);
      return thirdOctaveBands(s.mono.subarray(a, b), RATE);
    };
    const dRef = bands(dev, g.ref);
    const sRef = bands(sim, g.ref);
    const floor = Math.max(...dRef.map((x) => x.db)) - 45;
    const series: Series[] = [];
    const palette = ["#d0342c", "#e08a1e", "#3a9b46", "#2a6fdb", "#7b4bc4", "#888888"];
    g.segs.forEach((seg, k) => {
      const d = bands(dev, seg);
      const s = bands(sim, seg);
      const used = d.map((_, i) => dRef[i]!.db > floor && sRef[i]!.db > floor - 10);
      const dr = d.map((x, i) => x.db - dRef[i]!.db);
      const sr = s.map((x, i) => x.db - sRef[i]!.db);
      const diffs = dr.map((x, i) => (used[i] ? Math.abs(x - sr[i]!) : Number.NaN)).filter((x) => Number.isFinite(x));
      const worst = diffs.length ? Math.max(...diffs) : Number.NaN;
      const mean = diffs.length ? diffs.reduce((a, b) => a + b, 0) / diffs.length : Number.NaN;
      rows.push({
        what: `${seg.name}: response vs flat`,
        device: `${diffs.length} bands`,
        sim: "",
        diff: `mean ${fmt(mean)} dB, worst ${fmt(worst)} dB`,
        ok: Number.isFinite(mean) ? mean <= 1.5 && worst <= 4 : null,
      });
      const color = palette[k % palette.length]!;
      const hz = d.map((x) => x.hz);
      series.push({ name: `OP-Z ${seg.meta.filter}`, color, x: hz, y: dr.map((x, i) => (used[i] ? x : Number.NaN)) });
      series.push({
        name: `sim ${seg.meta.filter}`,
        color,
        dashed: true,
        x: hz,
        y: sr.map((x, i) => (used[i] ? x : Number.NaN)),
      });
    });
    for (let i = 0; i < series.length; i += 10) {
      plots[`filter-${++n}.png`] = linePlot({
        title: `track filter, ${key}: level ÷ flat (third octaves)`,
        xLabel: "Hz",
        yLabel: "dB",
        xLog: true,
        xRange: [25, 20000],
        yRange: [-60, 24],
        series: series.slice(i, i + 10),
      });
    }
  }
  return {
    md: "Third-octave levels of a held C2 with the filter at each byte, minus the same note with the filter flat (byte 127), so the synth cancels out. Bands more than 45 dB under the loudest are skipped.",
    plots,
    rows,
  };
}

function envelope(seq: AbSequence, dev: Side, sim: Side): Section {
  const rows: Row[] = [];
  const pct = (d: number, s: number) => `${sgn(((d - s) / s) * 100, 0)} %`;
  for (const seg of seq.segments) {
    const b = idx(seg.to);
    if (seg.meta.attack !== undefined) {
      /* from the note-on to 1 dB under the level the note holds over its last 40 % */
      const t = (s: Side) => {
        const env = Array.from(amEnvelope(s.mono.subarray(idx(seg.noteOn!), idx(seg.noteOff!))), (v) => toDb(v));
        const tail = env.slice(Math.floor(env.length * 0.6)).sort((x, y) => x - y);
        const ref = tail[Math.floor(tail.length / 2)] ?? Number.NaN;
        const i = env.findIndex((v) => v >= ref - 1);
        return i < 0 ? Number.NaN : (i * 16) / RATE;
      };
      const d = t(dev);
      const s = t(sim);
      rows.push({
        what: `${seg.name}: to −1 dB`,
        device: `${fmt(d * 1000, 0)} ms`,
        sim: `${fmt(s * 1000, 0)} ms`,
        diff: pct(d, s),
        ok: Math.abs(d - s) <= Math.max(0.005, 0.1 * s),
      });
    }
    const from =
      seg.meta.release !== undefined ? idx(seg.noteOff!) : seg.meta.decay !== undefined ? idx(seg.noteOn! + 0.01) : -1;
    if (from >= 0) {
      const d = decayT60(dev.mono, RATE, from, b).t60;
      const s = decayT60(sim.mono, RATE, from, b).t60;
      rows.push({
        what: `${seg.name}: T60`,
        device: `${fmt(d, 2)} s`,
        sim: `${fmt(s, 2)} s`,
        diff: pct(d, s),
        ok: Math.abs(d - s) <= 0.15 * s,
      });
    }
  }
  return {
    md: "Attack: time from the note-on to 1 dB under the level the note holds (its last 40 %), on a 150 Hz-smoothed envelope. Release and decay: T60 from the Schroeder curve (−5…−25 dB).",
    plots: {},
    rows,
  };
}

/** An amplitude envelope for modulation rates up to ~100 Hz: x² through two one-poles at 150 Hz, every 16th sample
 * (block RMS of a tone ripples at twice its frequency, aliased). */
function amEnvelope(x: Float64Array): Float64Array {
  const a = 1 - Math.exp((-2 * Math.PI * 150) / RATE);
  const out = new Float64Array(Math.floor(x.length / 16));
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < out.length * 16; i++) {
    y1 += a * (x[i]! * x[i]! - y1);
    y2 += a * (y1 - y2);
    if ((i & 15) === 15) out[i >> 4] = Math.sqrt(Math.max(0, y2));
  }
  return out;
}

function lfo(seq: AbSequence, dev: Side, sim: Side): Section {
  const rows: Row[] = [];
  const plots: Record<string, Uint8Array> = {};
  for (const seg of seq.segments) {
    const [a, b] = steady(seg);
    if (seg.meta.target === "level") {
      const rate = (s: Side) => lfoRate(amEnvelope(s.mono.subarray(a, b)), RATE / 16);
      const d = rate(dev);
      const s = rate(sim);
      rows.push({
        what: `${seg.name}: rate`,
        device: `${fmt(d, 3)} Hz`,
        sim: `${fmt(s, 3)} Hz`,
        diff: `${sgn(((d - s) / s) * 100, 2)} %`,
        ok: Math.abs(d - s) <= 0.01 * s + 0.02,
      });
    } else {
      const depth = (s: Side) => {
        const p = pitchTrack(s.mono.subarray(a, b), RATE, 256).filter((x) => Number.isFinite(x.hz));
        const hz = p.map((x) => x.hz).sort((x, y) => x - y);
        const mid = hz[Math.floor(hz.length / 2)] ?? Number.NaN;
        const c = hz.map((x) => cents(x, mid));
        return {
          lo: c[Math.floor(c.length * 0.05)] ?? Number.NaN,
          hi: c[Math.floor(c.length * 0.95)] ?? Number.NaN,
          track: p,
        };
      };
      const d = depth(dev);
      const s = depth(sim);
      rows.push({
        what: `${seg.name}: pitch swing`,
        device: `${fmt(d.hi - d.lo, 0)} cents`,
        sim: `${fmt(s.hi - s.lo, 0)} cents`,
        diff: `${sgn(d.hi - d.lo - (s.hi - s.lo), 0)} cents`,
        ok: Math.abs(d.hi - d.lo - (s.hi - s.lo)) <= 10,
      });
      plots["lfo-pitch.png"] = linePlot({
        title: "LFO on pitch (square): pitch track",
        xLabel: "time (s)",
        yLabel: "Hz",
        series: [
          { name: "OP-Z", color: "#d0342c", x: d.track.map((x) => x.t), y: d.track.map((x) => x.hz) },
          { name: "simulator", color: "#2a6fdb", x: s.track.map((x) => x.t), y: s.track.map((x) => x.hz) },
        ],
      });
    }
  }
  return {
    md: "Level LFO: the dominant frequency of the RMS envelope. Pitch LFO: the 5–95 % range of the pitch track.",
    plots,
    rows,
  };
}

function fx(seq: AbSequence, dev: Side, sim: Side): Section {
  const rows: Row[] = [];
  const plots: Record<string, Uint8Array> = {};
  for (const seg of seq.segments) {
    const from = idx(seg.noteOff! + 0.05);
    const to = idx(seg.to);
    if (seg.meta.fx1 !== undefined) {
      /* the delay: echo spacing and the level lost per repeat, from the peaks of the smoothed envelope */
      const echoes = (s: Side) => {
        /* 5 ms RMS frames; an echo starts where the level rises 15 dB within 30 ms */
        const x = s.mono.subarray(idx(seg.noteOn!), to);
        const f = 220;
        const db = Array.from({ length: Math.floor(x.length / f) }, (_, k) => toDb(rms(x, k * f, (k + 1) * f)));
        const top = Math.max(...db);
        const hits: { t: number; db: number }[] = [];
        for (let k = 6; k < db.length; k++) {
          const before = Math.min(...db.slice(k - 6, k));
          if (
            db[k]! - before >= 15 &&
            db[k]! > top - 70 &&
            (!hits.length || k * f > hits.at(-1)!.t * RATE + 0.05 * RATE)
          )
            hits.push({ t: (k * f) / RATE, db: Math.max(...db.slice(k, k + 20)) });
        }
        const gaps = hits.slice(1, 6).map((p, k) => p.t - hits[k]!.t);
        const drops = hits.slice(1, 6).map((p, k) => hits[k]!.db - p.db);
        const med = (v: number[]) => [...v].sort((m, n) => m - n)[Math.floor(v.length / 2)] ?? Number.NaN;
        return { gap: med(gaps), drop: med(drops) };
      };
      const d = echoes(dev);
      const s = echoes(sim);
      rows.push({
        what: `${seg.name}: echo spacing`,
        device: `${fmt(d.gap * 1000, 0)} ms`,
        sim: `${fmt(s.gap * 1000, 0)} ms`,
        diff: `${sgn((d.gap - s.gap) * 1000, 0)} ms`,
        ok: Math.abs(d.gap - s.gap) <= 0.005,
      });
      rows.push({
        what: `${seg.name}: level lost per repeat`,
        device: `${fmt(d.drop)} dB`,
        sim: `${fmt(s.drop)} dB`,
        diff: `${sgn(d.drop - s.drop)} dB`,
        ok: Math.abs(d.drop - s.drop) <= 1,
      });
      continue;
    }
    const d = decayT60(dev.mono, RATE, from, to);
    const s = decayT60(sim.mono, RATE, from, to);
    rows.push({
      what: `${seg.name}: tail T60`,
      device: `${fmt(d.t60, 2)} s`,
      sim: `${fmt(s.t60, 2)} s`,
      diff: `${sgn(((d.t60 - s.t60) / s.t60) * 100, 0)} %`,
      ok: Math.abs(d.t60 - s.t60) <= 0.2 * s.t60,
    });
    const tail = (x: Side) => {
      const [a, b] = [from, to];
      return { l: x.l.subarray(a, b), r: x.r.subarray(a, b) };
    };
    const dt = tail(dev);
    const st = tail(sim);
    rows.push({
      what: `${seg.name}: tail balance L/R`,
      device: `${sgn(balanceDb(dt.l, dt.r))} dB`,
      sim: `${sgn(balanceDb(st.l, st.r))} dB`,
      diff: `${sgn(balanceDb(dt.l, dt.r) - balanceDb(st.l, st.r))} dB`,
      ok: Math.abs(balanceDb(dt.l, dt.r) - balanceDb(st.l, st.r)) <= 1,
    });
    const curve = (x: Side) => edcDb(x.mono, RATE, from, to);
    const dc = curve(dev);
    const sc = curve(sim);
    plots[`fx-${seg.name.replace(/\W+/g, "-")}.png`] = linePlot({
      title: `${seg.name}: energy decay after the note`,
      xLabel: "time after the note (s)",
      yLabel: "dB",
      yRange: [-70, 0],
      series: [
        { name: "OP-Z", color: "#d0342c", x: Array.from(dc, (_, i) => i / RATE), y: dc },
        { name: "simulator", color: "#2a6fdb", x: Array.from(sc, (_, i) => i / RATE), y: sc },
      ],
    });
  }
  return {
    md: "Each note is short and goes only to the FX through its send (dry stays); T60 of the whole output after the note-off.",
    plots,
    rows,
  };
}

function master(seq: AbSequence, dev: Side, sim: Side): Section {
  const rows: Row[] = [];
  const first = seq.segments[0]!;
  const lvl = (s: Side, seg: Segment) => toDb(rms(s.mono, idx(seg.noteOn!), idx(seg.noteOff!)));
  const d0 = lvl(dev, first);
  const s0 = lvl(sim, first);
  for (const seg of seq.segments.slice(1)) {
    const d = lvl(dev, seg) - d0;
    const s = lvl(sim, seg) - s0;
    rows.push({
      what: `${seg.name} re the first burst`,
      device: `${sgn(d)} dB`,
      sim: `${sgn(s)} dB`,
      diff: `${sgn(d - s)} dB`,
      ok: Math.abs(d - s) <= 1,
    });
  }
  return {
    md: "Bursts at two velocities and a held note: how the master stage (compressor at the project's punch, drive) moves the level over time.",
    plots: {},
    rows,
  };
}

/** One segment of a timeline run (no checks): levels in dBFS on each side, during it and in the silence after it. */
export interface SegmentLevels {
  index: number;
  segment: Segment;
  /** false when the recording (or the run) ended before the segment started */
  recorded: boolean;
  device: { rms: number; peak: number };
  /** NaN without a simulator render */
  sim: { rms: number; peak: number };
  /** the silence until the next segment (or the end), when it lasts 0.1 s or more */
  after: { device: number; sim: number } | null;
  /** what stands out: "not recorded", and against the render: "silent on the OP-Z", "sounds after its end" */
  flag: string;
}

/** Levels per segment of a timeline run; `end` is where the usable recording stops (seconds into the sequence),
 * `sim` null without a simulator render. */
export function segmentLevels(
  seq: AbSequence,
  dev: Float64Array,
  sim: Float64Array | null,
  end: number,
): SegmentLevels[] {
  const db = (x: Float64Array | null, a: number, b: number, f: typeof rms) =>
    x ? toDb(f(x, idx(a), idx(b))) : Number.NaN;
  return seq.segments.map((segment, index) => {
    const next = seq.segments[index + 1]?.from ?? seq.seconds;
    const recorded = segment.from < end;
    const to = Math.min(segment.to, end);
    const device = { rms: db(dev, segment.from, to, rms), peak: db(dev, segment.from, to, peak) };
    const s = { rms: db(sim, segment.from, segment.to, rms), peak: db(sim, segment.from, segment.to, peak) };
    const gapEnd = Math.min(next, end);
    const after =
      gapEnd - segment.to >= 0.1
        ? { device: db(dev, segment.to, gapEnd, rms), sim: db(sim, segment.to, gapEnd, rms) }
        : null;
    let flag = "";
    if (!recorded) flag = "not recorded";
    else if (!sim) flag = "";
    else if (device.rms < -70 && s.rms > -50) flag = "silent on the OP-Z";
    else if (after && after.device > -50 && after.sim < -70) flag = "sounds after its end";
    return { index, segment, recorded, device, sim: s, after, flag };
  });
}

function timeline(seq: AbSequence, dev: Side, sim: Side, run: RunSpan): Section {
  const per = segmentLevels(seq, dev.mono, run.noSim ? null : sim.mono, run.end);
  const pair = (r: number, p: number) => `${fmt(r)} / ${fmt(p)}`;
  const rows = per.map(
    (l) =>
      `| ${l.index + 1} | ${l.segment.from.toFixed(2)} | ${l.segment.name}${metaText(l.segment.meta) ? ` · ${metaText(l.segment.meta)}` : ""} | ${l.recorded ? pair(l.device.rms, l.device.peak) : "—"} | ${pair(l.sim.rms, l.sim.peak)} | ${l.after && l.recorded ? `${fmt(l.after.device)} / ${fmt(l.after.sim)}` : "—"} | ${l.flag ? `**${l.flag}**` : ""} |`,
  );
  const last = per.filter((l) => l.recorded).at(-1);
  const flagged = per.find((l) => l.flag && l.flag !== "not recorded");
  const notes = [
    run.stopped !== undefined || per.some((l) => !l.recorded)
      ? `The run or the recording stopped at ${fmt(Math.min(run.end, run.stopped ?? run.end), 1)} s, in segment ${last ? `${last.index + 1} (${last.segment.name})` : "—"}.`
      : "",
    flagged
      ? `First flag: segment ${flagged.index + 1} (${flagged.segment.name}): ${flagged.flag}; the trigger is this segment or the one before.`
      : "",
  ].filter(Boolean);
  return {
    md: [
      "Playback and recording only, no checks: each segment's RMS and peak (dBFS) on the OP-Z and in the simulator, then the RMS of the silence after it. A freeze shows from the segment that triggered it on: the OP-Z silent, or sounding through the silences (a stuck note). `midi.log` has every message and segment start with its time.",
      ...notes,
      "",
      "| # | start (s) | segment | OP-Z RMS / peak | simulator RMS / peak | silence after: OP-Z / sim | |",
      "|---|---|---|---|---|---|---|",
      ...rows,
    ].join("\n"),
    plots: {},
    rows: [],
  };
}

/** What a run covered: the usable recording's end and where the run stopped (seconds into the sequence). */
interface RunSpan {
  end: number;
  stopped?: number;
  noSim: boolean;
}

const ANALYSES = { levels, filter, envelope, lfo, fx, master, timeline } as const;

/** Measures a run folder (device.wav, sim.wav, run.json) and writes report.md and its plots; returns the report's path. */
export function compareRun(dir: string, info: RunInfo): string {
  const seq = sequence(info.sequence);
  const dev0 = load(join(dir, "device.wav"));
  const simPath = join(dir, "sim.wav");
  /* a timeline run has no checks: without a render it reports the recording alone, aligned by the run's lead-in */
  const noSim = seq.analysis === "timeline" && !existsSync(simPath);
  const sim = noSim ? silence(Math.round(seq.seconds * RATE)) : load(simPath).side;
  /* alignLag's lag is −d when the recording runs d frames behind the render (smoothed envelopes, 16 samples apart) */
  const lagFrames = noSim
    ? Math.round((info.leadIn * RATE) / 16)
    : -alignLag(amEnvelope(sim.mono), amEnvelope(dev0.side.mono), Math.round((1.5 * RATE) / 16)).lag;
  const dev = shift(dev0.side, lagFrames * 16);
  const recorded = Math.min(seq.seconds, (dev0.side.mono.length - Math.max(0, lagFrames * 16)) / RATE);
  const end = Math.min(recorded, info.stopped ?? recorded);
  const section = ANALYSES[seq.analysis](seq, dev, sim, { end, stopped: info.stopped, noSim });
  const plots: Record<string, Uint8Array> = {
    "overview.png": envelopePlot(dev, sim, `${seq.id}: RMS envelope`),
    ...section.plots,
  };
  for (const [name, png] of Object.entries(plots)) writeFileSync(join(dir, name), png);
  const ref = info.reference;
  const fails = section.rows.filter((r) => r.ok === false).length;
  const checked = section.rows.filter((r) => r.ok !== null).length;
  const md = [
    `# opz ab ${seq.id}: ${seq.title}`,
    "",
    `${info.started} · ${info.live ? `OP-Z "${info.audio}" / "${info.midi}"` : "dry run"} · settles ${seq.settles}`,
    "",
    `Device recorded at ${dev0.rate} Hz (resampled to 44.1 kHz), aligned by ${fmt((lagFrames * 16 * 1000) / RATE, 1)} ms${noSim ? " (the run's lead-in). No simulator render." : `. Simulator: \`${info.engine.replace(/^.*\/(engines|dev)\//, "$1/")}\` with the OS chain.`}`,
    "",
    `Reference: tempo ${ref.tempo}, mixer drum ${ref.mixer.drum} / synth ${ref.mixer.synth} / punch ${ref.mixer.punch} / master ${ref.mixer.master}, FX2 ${ref.fx2}, FX timing ${ref.fxTiming}${info.project ? `, from ${info.project.split("/").pop()} pattern ${info.pattern}` : " (defaults)"}${
      info.plugs
        ? `; plugs ${Object.entries(info.plugs)
            .map(([k, v]) => `${k} ${v}`)
            .join(", ")}`
        : ""
    }.`,
    ...info.warnings.map((w) => `\n> warning: ${w}`),
    "",
    checked
      ? `**${section.rows.filter((r) => r.ok === true).length} of ${checked} checks within tolerance${fails ? `, ${fails} differ` : ""}.** ${section.md}`
      : section.md,
    "",
    ...(section.rows.length ? [table(section.rows), ""] : []),
    ...Object.keys(plots).map((p) => `![${p}](${p})`),
    "",
  ].join("\n");
  const path = join(dir, "report.md");
  writeFileSync(path, md);
  return path;
}
