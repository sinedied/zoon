/**
 * The lights track's 16 units in the colours the OP-Z's lights engine gives them ([host.md § Lights](../../../../dev/docs/host.md#lights)).
 * The OP-Z doesn't send them: TE's app runs its own copy of the sequencer and lights engine on the synced pattern, and
 * so does zoon. `LightsEngine` is the engine (a tick, a 50 Hz update, a note on another track), `LightsPlayer` plays a
 * `LiveModel`'s pattern through it.
 */

import type { LiveModel } from "./model.ts";

export const LIGHTS_TRACK = 14;
export const LIGHT_UNITS = 16;
/** Sequencer ticks a step (96 a quarter note). */
export const TICKS_PER_STEP = 24;
/** The engine's second clock: note decay, sweeps, strobes, colour cycling. */
export const LIGHTS_UPDATE = 0.02;

/** The 10 light patterns, unit 0 the most significant bit. */
const MASKS = [0xffff, 0xff00, 0xf0f0, 0xcccc, 0xaaaa, 0x8888, 0x8080, 0x0180, 0x0240, 0x0000];
/** Ticks a scroll step, slowest first. */
const DIVS = [768, 384, 192, 96, 48, 48, 24, 12, 6, 3];
/** A note's length in ticks at the track's default note length (its record's byte +9 >> 5). */
const NOTE_LENGTHS = [3, 6, 10, 24, 48, 96, 192, 384];
const DEFAULT_LENGTH = 2560;
const FOREVER = 0x7fffffff;
/** The black keys, F♯3 to D♯5: they select a light pattern. */
const BLACK_KEYS = [54, 56, 58, 61, 63, 66, 68, 70, 73, 75];
/** The white keys, F3 to E5: the 14 animations. */
const WHITE_KEYS = [53, 55, 57, 59, 60, 62, 64, 65, 67, 69, 71, 72, 74, 76];

/** The animations, by their key's place among the white keys (0 is F3). */
export const LIGHT_ANIMATIONS = [
  "mirror",
  "invert",
  "alternate colour",
  "colour cycle",
  "flash",
  "random",
  "note follow",
  "none",
  "sweep left",
  "sweep right",
  "strobe",
  "fast strobe",
  "none",
  "fog",
] as const;

const FLASH = 4;
const RANDOM = 5;
const FOLLOW = 6;
/** Animations that run their course after their key is up: the flash's release, the sweeps. */
const RUN_ON = new Set([FLASH, 8, 9]);

/** A light pattern's index (0–9) for a black key, null for another note. */
export function lightPatternOf(note: number): number | null {
  const i = BLACK_KEYS.indexOf(note);
  return i < 0 ? null : i;
}

/** The animation (0–13) a lights note plays: notes outside the two octaves play the last one. */
export function lightAnimationOf(note: number): number | null {
  if (BLACK_KEYS.includes(note)) return null;
  const i = WHITE_KEYS.indexOf(note);
  return i < 0 ? WHITE_KEYS.length - 1 : i;
}

/** The engine's hue byte as RGB: red, yellow, green, cyan, blue, magenta, red, pale pink, then white. */
export function hueToRgb(h: number): [number, number, number] {
  const x = (h & 31) * 8;
  switch ((h >> 5) & 7) {
    case 0:
      return [255, x, 0];
    case 1:
      return [255 - x, 255, 0];
    case 2:
      return [0, 255, x];
    case 3:
      return [0, 255 - x, 255];
    case 4:
      return [x, 0, 255];
    case 5:
      return [255, 0, 255 - x];
    case 6:
      return [255, x, x];
    default:
      return [255, 255, 255];
  }
}

function rotl16(m: number, n: number): number {
  return n === 0 ? m : ((m << n) | (m >>> (16 - n))) & 0xffff;
}

function rotr16(m: number, n: number): number {
  return n === 0 ? m : ((m >>> n) | (m << (16 - n))) & 0xffff;
}

function reverse16(m: number): number {
  let r = 0;
  for (let i = 0; i < 16; i++) if ((m >> i) & 1) r |= 1 << (15 - i);
  return r;
}

interface Animation {
  /** The flash's envelope, 0–32767. */
  level: number;
  /** 50 Hz updates since it started. */
  frame: number;
  /** Its key was down on the last tick. */
  gate: boolean;
  running: boolean;
  /** The random animation's mask, drawn at its start. */
  rnd: number;
}

export interface LightsTick {
  /** The lights track's current 18 parameter bytes: 0 main colour, 1 alternate colour, 8 pattern speed, 9 intensity. */
  bytes: readonly number[];
  /** The light pattern, 0–9. */
  pattern: number;
  /** Which animations have their key down (a note active on the lights track). */
  held: readonly boolean[];
}

/** The OP-Z's lights engine. */
export class LightsEngine {
  /** Ticks since the last play start. */
  counter = 0;
  seed = 0x56ce;
  readonly anims: Animation[] = Array.from({ length: 14 }, () => ({
    level: 0,
    frame: 0,
    gate: false,
    running: false,
    rnd: 0,
  }));
  /** The note follow's hue and level (0–32767) per unit. */
  readonly noteColors: number[] = new Array(LIGHT_UNITS).fill(0);
  readonly noteValues: number[] = new Array(LIGHT_UNITS).fill(0);
  /** The units' RGB, 0–254, as TE's lights panel and the OP-Z's step keys show them. */
  readonly leds = new Uint8Array(LIGHT_UNITS * 3);

  /** Play pressed: the patterns scroll from their start again. */
  restart(): void {
    this.counter = 0;
  }

  /** A note started on another track: the note follow lights unit `note % 16` in its colour (drums the main one). */
  otherNote(track: number, note: number, bytes: readonly number[]): void {
    const unit = note % LIGHT_UNITS;
    this.noteColors[unit] = track < 4 ? bytes[0]! : bytes[1]!;
    this.noteValues[unit] = 0x7fff;
  }

  /** One sequencer tick: the units' colours from the pattern, its scroll and the animations. */
  tick(input: LightsTick): Uint8Array {
    this.counter = (this.counter + 1) >>> 0;
    this.anims.forEach((a, type) => {
      const held = input.held[type] ?? false;
      if (!held && a.gate) {
        if (!RUN_ON.has(type)) a.running = false;
      } else if (held && !a.gate) {
        a.frame = 0;
        a.running = true;
        if (type === RANDOM) {
          this.seed = (Math.imul(this.seed, 0x0bb38435) + 0x3619636b) >>> 0;
          a.rnd = this.seed >>> 16;
        }
      }
      a.gate = held;
    });

    const b = input.bytes;
    let mask = MASKS[Math.min(input.pattern & 0x1f, 9)]!;
    const u = b[8]! * 11;
    const k = u < 1280 ? 10 - (u >> 7) : u >= 1408 ? (u >> 7) - 11 : 0;
    if (k > 0) {
      const n = Math.floor(this.counter / DIVS[k - 1]!) & 15;
      mask = u < 1280 ? rotl16(mask, n) : rotr16(mask, n);
    }
    let hue = b[0]!;
    this.anims.forEach((a, type) => {
      if (!a.running) return;
      const f = a.frame;
      if (type === 0) mask = reverse16(mask);
      else if (type === 1) mask = ~mask & 0xffff;
      else if (type === 2) hue = b[1]!;
      else if (type === 3) hue = (hue + 2 * (f & 0xffff)) & 0xbfff;
      else if (type === RANDOM) mask = a.rnd;
      else if (type === 8 || type === 9) {
        if (f < 32) mask = type === 8 ? 1 << (f >> 1) : 1 << (15 - (f >> 1));
        else a.running = false;
      } else if (type === 10) mask = (f >> 2) & 1 ? 0xffff : 0;
      else if (type === 11) mask = (f >> 1) & 1 ? 0xffff : 0;
    });

    const [r, g, bl] = hueToRgb(hue & 0xff);
    const intensity = Array.from({ length: LIGHT_UNITS }, (_, i): number => ((mask >> (15 - i)) & 1 ? 0xffff : 0));
    const rgb: [number, number, number][] = intensity.map(() => [r, g, bl]);
    this.anims.forEach((a, type) => {
      if (!a.running) return;
      if (type === FLASH) {
        for (let i = 0; i < LIGHT_UNITS; i++) intensity[i] = Math.min(intensity[i]! + 2 * a.level, 0xffff);
        a.level = a.gate ? Math.min(a.level + 0x7fff, 0x7fff) : (a.level * 0x7999) >> 15;
        if (a.level < 16) a.running = false;
      } else if (type === FOLLOW) {
        for (let i = 0; i < LIGHT_UNITS; i++) {
          rgb[i] = hueToRgb(this.noteColors[i]!);
          intensity[i] = this.noteValues[i]! * 2;
        }
      }
    });

    const bright = b[9]! * 257;
    for (let i = 0; i < LIGHT_UNITS; i++) {
      const v = Math.floor((intensity[i]! * bright) / 2 ** 24);
      const [cr, cg, cb] = rgb[i]!;
      this.leds[3 * i] = (v * cr) >> 8;
      this.leds[3 * i + 1] = (v * cg) >> 8;
      this.leds[3 * i + 2] = (v * cb) >> 8;
    }
    return this.leds;
  }

  /** The 50 Hz update: the note follow's levels fade, the running animations count their frames. */
  update(): void {
    for (let i = 0; i < LIGHT_UNITS; i++) this.noteValues[i] = (this.noteValues[i]! * 0x7999) >> 15;
    for (const a of this.anims) if (a.running) a.frame += 1;
  }
}

/** A track's step length as the sequencer stretches a step: 0 and 10 count as 1, 9 as 16. */
function stepMultiplier(length: number): number {
  return length === 0 || length === 10 ? 1 : length === 9 ? 16 : length;
}

interface Scheduled {
  note: number;
  /** Ticks it stays down (Infinity: held). */
  length: number;
}

interface TrackSchedule {
  /** Ticks in the track's loop. */
  loop: number;
  /** Ticks a step. */
  step: number;
  /** Notes by the tick of the loop they start on. */
  starts: Map<number, Scheduled[]>;
}

/** Seconds behind past which the player skips ahead instead of catching up. */
const BACKLOG = 1;

/**
 * The lights engine fed by its own copy of the sequencer: the model's pattern played from its last position at its
 * tempo, the lights track's notes, its step locks and the notes of the others.
 */
export class LightsPlayer {
  readonly engine = new LightsEngine();
  private schedule: TrackSchedule[] | null = null;
  /** The lights notes down: note → ticks left. */
  private readonly down = new Map<number, number>();
  private nextTick: number | null = null;
  private nextUpdate = 0;
  private playing = false;
  /** The lights track's current bytes and the pattern's bytes they follow. */
  private current: number[] | null = null;
  private sound: number[] | null = null;
  /** A black key's pattern, over the record's until the record changes. */
  private picked: { pattern: number; record: number } | null = null;

  /** The pattern's notes changed: rebuild the schedule. */
  invalidate(): void {
    this.schedule = null;
  }

  /** The 16 units' RGB at `now` seconds. */
  advance(model: LiveModel, now: number): Uint8Array {
    const tempo = Math.min(200, Math.max(40, model.global?.block.tempo ?? 120));
    const period = 60 / (tempo * 96);
    const playing = model.play?.playing ?? false;
    if (playing && !this.playing) {
      this.engine.restart();
      this.down.clear();
      this.nextTick = now;
    }
    this.playing = playing;
    this.follow(model);
    if (this.nextTick === null || now - this.nextTick > BACKLOG) {
      if (this.nextTick !== null) this.engine.counter += Math.floor((now - this.nextTick) / period);
      this.nextTick = now;
      this.nextUpdate = now;
    }
    while (this.nextTick <= now || this.nextUpdate <= now) {
      if (this.nextTick <= this.nextUpdate) {
        this.tick(model, this.nextTick, period);
        this.nextTick += period;
      } else {
        this.engine.update();
        this.nextUpdate += LIGHTS_UPDATE;
      }
    }
    return this.engine.leds;
  }

  /** Dial turns and pattern edits on the lights track's sound reach its current bytes. */
  private follow(model: LiveModel): void {
    const sound = model.sound(LIGHTS_TRACK)?.bytes ?? null;
    if (sound === null) return;
    if (this.current === null || this.sound === null) this.current = sound.slice();
    else {
      const before = this.sound;
      const current = this.current;
      sound.forEach((v, i) => {
        if (v !== before[i]) current[i] = v;
      });
    }
    this.sound = sound;
  }

  private tick(model: LiveModel, at: number, period: number): void {
    for (const [note, left] of this.down) {
      if (left <= 1) this.down.delete(note);
      else this.down.set(note, left - 1);
    }
    const current = this.current ?? new Array(18).fill(0);
    if (this.playing) this.play(model, at, period, current);
    const held = new Array<boolean>(14).fill(false);
    for (const note of this.down.keys()) {
      const a = lightAnimationOf(note);
      if (a !== null) held[a] = true;
    }
    this.engine.tick({ bytes: current, pattern: this.pattern(model), held });
  }

  private pattern(model: LiveModel): number {
    const record = model.track(LIGHTS_TRACK)?.timing ?? 5;
    if (this.picked && this.picked.record !== record) this.picked = null;
    return this.picked?.pattern ?? record & 0x1f;
  }

  /** The notes due on the tick at `at`, every track. */
  private play(model: LiveModel, at: number, period: number, current: number[]): void {
    const pos = model.position;
    if (pos === null) return;
    // the ticks since the last position frame, each track from the start of its step then
    const k = Math.max(0, Math.round((at - pos.at) / period));
    const schedule = this.schedule ?? this.build(model);
    const mutes = model.mutes();
    const shift = model.ui?.shift ?? false;
    schedule.forEach((s, track) => {
      if (s.loop === 0) return;
      const tick = ((pos.steps[track] ?? 0) * s.step + k) % s.loop;
      if (track === LIGHTS_TRACK && tick % s.step === 0) this.locks(model, tick / s.step, current, false);
      const notes = s.starts.get(tick);
      if (!notes || mutes?.[track] === 2) return;
      for (const n of notes) {
        if (track !== LIGHTS_TRACK) {
          if (!shift) this.engine.otherNote(track, n.note, current);
          continue;
        }
        const picked = lightPatternOf(n.note);
        if (picked !== null) {
          if (!shift) this.picked = { pattern: picked, record: model.track(LIGHTS_TRACK)?.timing ?? 5 };
          continue;
        }
        this.locks(model, Math.floor(tick / s.step), current, true);
        this.down.set(n.note, n.length);
      }
    });
  }

  /** A lights step's locks: its locked bytes take their lock, the others go back to the pattern's on a note start. */
  private locks(model: LiveModel, step: number, current: number[], restore: boolean): void {
    const s = model.step(LIGHTS_TRACK, step);
    if (!s) return;
    s.locked.forEach((on, i) => {
      if (on) current[i] = s.locks[i]!;
      else if (restore && this.sound) current[i] = this.sound[i]!;
    });
  }

  private build(model: LiveModel): TrackSchedule[] {
    this.schedule = Array.from({ length: 16 }, (_, track) => {
      const rec = model.track(track);
      if (!rec || rec.plugId === 0) return { loop: 0, step: 0, starts: new Map() };
      const m = stepMultiplier(rec.stepLength);
      const count = rec.stepCount > 0 ? rec.stepCount : 16;
      const step = TICKS_PER_STEP * m;
      const loop = count * step;
      const starts = new Map<number, Scheduled[]>();
      for (let s = 0; s < count; s++) {
        for (const n of model.notes(track, s) ?? []) {
          // micro counts eighths of a tick, pulled toward the step by the quantize
          const off = Math.trunc((Math.floor(n.micro / 8) * (256 - rec.quantize)) / 256) * m;
          const at = (((s * step + off) % loop) + loop) % loop;
          const length =
            n.duration === FOREVER || (n.duration === DEFAULT_LENGTH && rec.noteLength > 250)
              ? Number.POSITIVE_INFINITY
              : n.duration === DEFAULT_LENGTH
                ? NOTE_LENGTHS[rec.noteLength >> 5]!
                : Math.max(1, (m * n.duration) >> 8);
          const list = starts.get(at) ?? [];
          list.push({ note: n.note, length });
          starts.set(at, list);
        }
      }
      return { loop, step, starts };
    });
    return this.schedule;
  }
}
