/**
 * The engines page's player: one store for what the docked OP-Z shows, and every action on it (keys, dials, shift,
 * track, play and stop, the source switch, the step keys). The audio is the engine's WebAssembly build in an
 * AudioWorklet (audio/player-host.ts), started by the first try (a user gesture). Nothing is kept: every try starts
 * from the engine's first preset.
 */

import catalog from "virtual:zoon-catalog";
import type { CatalogEntry, Preset } from "@zoon/core";
import { clampOctave, keyNote, keyVelocity } from "@zoon/core/play/keys.ts";
import { clampByte, DEFAULT_FX_MODELS, TRACK } from "@zoon/core/play/params.ts";
import { DEFAULT_TAPE_KEY, defaultTapeSteps, TAPE_FIRST_NOTE, tapeNotes } from "@zoon/core/play/tape.ts";
import { grooveGain } from "../audio/loop.ts";
import { type PlayerAudio, PlayerHost } from "../audio/player-host.ts";
import type { FromPlayer } from "../audio/player-messages.ts";
import { base64ToBytes } from "../services/catalog.ts";
import {
  fixedKeys,
  type Page,
  type PlayerDial,
  type PlayerSetup,
  pageDials,
  pagesOf,
  playerSetup,
  presetAt,
  presetLeds,
  presetOnTrack,
  ShiftTap,
  type Source,
  stepLeds,
  type TrackInfo,
  toggleStep,
  trackInfo,
  trackPresets,
} from "../services/player.ts";
import { Store } from "./store.ts";

/** The player's tempo: the groove's two bars repeat exactly at 120 BPM. */
export const PLAYER_TEMPO = 120;
/** The groove's peak, as a source playing on the OP-Z. */
export const LOOP_PEAK_DB = -6;
/** A key's velocity: the OP-Z's default step (127 with shift: keyVelocity). */
const VELOCITY = 100;

export interface PlayerState {
  /** The engine tried (the player is open), or null. */
  name: string | null;
  audio: "off" | "starting" | "on" | "error";
  /** What went wrong: the audio, the engine crashing. */
  message: string;
  /** Every track's bytes. */
  bytes: Record<number, number[]>;
  /** The track on the dials (and on the keys, but an effect's: the lead plays them). */
  focus: number;
  /** The focus track's page (shift steps through them). */
  page: number;
  /** Track held: the drawn key, or Caps Lock on. */
  trackKey: boolean;
  capsLock: boolean;
  shift: boolean;
  octave: number;
  /** Compact, on a drum or tape track: the keys show the upper half (12–23). */
  upper: boolean;
  /** The notes sounding on the keys' track. */
  held: number[];
  source: Source | null;
  /** The sequencer plays (an effect's loop with it). */
  playing: boolean;
  /** Its step, −1 stopped. */
  step: number;
  /** The tape's grid (a key per step, −1 none) and the last tape key played (what an empty step takes). */
  tapeSteps: number[];
  tapeKey: number;
  /** The preset loaded on each track (its index), null once none. */
  presets: Record<number, number | null>;
  /** One octave on a narrow screen. */
  compact: boolean;
}

export function initialPlayerState(): PlayerState {
  return {
    name: null,
    audio: "off",
    message: "",
    bytes: {},
    focus: TRACK.lead,
    page: 0,
    trackKey: false,
    capsLock: false,
    shift: false,
    octave: 0,
    upper: false,
    held: [],
    source: null,
    playing: false,
    step: -1,
    tapeSteps: defaultTapeSteps(),
    tapeKey: DEFAULT_TAPE_KEY,
    presets: {},
    compact: false,
  };
}

interface Compiled {
  module: WebAssembly.Module;
  bytes: ArrayBuffer;
}

export class Player {
  readonly store = new Store<PlayerState>(initialPlayerState());
  readonly #entries: readonly CatalogEntry[];
  readonly #audio: PlayerAudio;
  #entry: CatalogEntry | null = null;
  #source: CatalogEntry | undefined;
  #setup: PlayerSetup | null = null;
  #modules = new Map<string, Promise<Compiled>>();
  #loaded: Compiled | null = null;
  #postModule = true;
  #stopped = false;
  #down = new Map<number, { track: number; note: number }>();
  #shift = new ShiftTap();

  constructor(entries: readonly CatalogEntry[] = catalog, audio?: PlayerAudio) {
    this.#entries = entries;
    this.#audio = audio ?? new PlayerHost((m) => this.fromWorklet(m));
  }

  /** The engines a try can play: the ones with a WebAssembly build. */
  playable(name: string): boolean {
    return this.#entries.some((e) => e.manifest.name === name && !!e.wasm);
  }

  get setup(): PlayerSetup | null {
    return this.#setup;
  }

  get trackHeld(): boolean {
    const s = this.store.value;
    return s.trackKey || s.capsLock;
  }

  /** What plays on the focus track. */
  get info(): TrackInfo | null {
    const setup = this.#setup;
    if (!setup || !this.#entry) return null;
    return trackInfo(setup, this.store.value.focus, this.#entry, this.#source);
  }

  get pages(): Exclude<Page, "track">[] {
    const info = this.info;
    return info ? pagesOf(info.group) : [];
  }

  /** The page on the dials: the hold-track page while track is held. */
  get page(): Page {
    return this.trackHeld ? "track" : (this.pages[this.store.value.page] ?? "sound");
  }

  get dials(): PlayerDial[] {
    const info = this.info;
    const s = this.store.value;
    return info ? pageDials(this.page, info, s.bytes[s.focus] ?? []) : [];
  }

  /** The track the keys play: the focus track, but an effect's lead on FX1, FX2 and the master. */
  get keysTrack(): number {
    const setup = this.#setup;
    const focus = this.store.value.focus;
    if (!setup || setup.source === null || focus === TRACK.tape || focus === TRACK.lead) return focus;
    return TRACK.lead;
  }

  /** The keys play fixed sounds (a drum kit, the tape's effects): no octave. */
  get fixedKeys(): boolean {
    return !!this.#setup && fixedKeys(this.#setup.group, this.keysTrack);
  }

  /** The first key drawn when compact: the upper half of a drum or tape track's keys. */
  get keyBase(): number {
    const s = this.store.value;
    return s.compact && this.fixedKeys && s.upper ? 12 : 0;
  }

  /** − and + lit: the octave's sign, or on a drum or tape track the half the compact keys show. */
  get marks(): { minus: boolean; plus: boolean } {
    const s = this.store.value;
    if (this.fixedKeys) return { minus: false, plus: s.compact && s.upper };
    return { minus: s.octave < 0, plus: s.octave > 0 };
  }

  /** The presets of the focus track. */
  get presets(): Preset[] {
    const info = this.info;
    return info ? trackPresets(info, this.store.value.focus) : [];
  }

  get keyLeds(): Record<number, "on" | "blink"> {
    const s = this.store.value;
    return this.trackHeld ? presetLeds(this.presets, s.presets[s.focus] ?? null) : {};
  }

  get stepLeds(): Array<string | null> {
    const s = this.store.value;
    const setup = this.#setup;
    return stepLeds({
      trackHeld: this.trackHeld,
      focus: s.focus,
      tracks: setup?.tracks ?? [],
      grid: setup?.track === TRACK.tape && s.focus === TRACK.tape ? s.tapeSteps : null,
      step: s.step,
    });
  }

  /** The bytes a track started with: what double clicking a dial gives back. */
  startBytes(track: number): readonly number[] {
    return this.#setup?.bytes[track] ?? [];
  }

  /* ---- opening and closing ---------------------------------------------------------------------------------- */

  /** Try an engine (in a user gesture: it starts the audio), Caps Lock on or not as the gesture says. */
  async open(name: string, capsLock = false): Promise<void> {
    const entry = this.#entries.find((e) => e.manifest.name === name && e.wasm);
    if (!entry) return;
    const start = this.#audio.start();
    this.#cut();
    this.#entry = entry;
    this.#source = entry.wasmSource ? this.#entries.find((e) => e.manifest.name === entry.wasmSource) : undefined;
    const setup = playerSetup(entry, this.#source);
    this.#setup = setup;
    const presets: Record<number, number | null> = {};
    for (const t of setup.tracks) {
      const info = trackInfo(setup, t, entry, this.#source);
      presets[t] = trackPresets(info, t).some((p) => p.index === 0) ? 0 : null;
    }
    const keys = trackInfo(setup, setup.source ? TRACK.lead : setup.track, entry, this.#source);
    const octave = trackPresets(keys, setup.source ? TRACK.lead : setup.track).find(
      (p) => p.index === 0,
    )?.default_octave;
    this.store.set((s) => ({
      ...initialPlayerState(),
      compact: s.compact,
      capsLock,
      name,
      audio: s.audio === "on" ? "on" : "starting",
      bytes: Object.fromEntries(Object.entries(setup.bytes).map(([t, b]) => [t, [...b]])),
      focus: setup.track,
      source: setup.source,
      presets,
      octave: setup.group === "synth" || setup.source ? clampOctave(octave ?? 0) : 0,
    }));
    try {
      await start;
    } catch (e) {
      this.store.set({ audio: "error", message: `the audio did not start: ${(e as Error).message}` });
      return;
    }
    if (this.store.value.name !== name) return;
    this.store.set({ audio: "on" });
    let compiled: Compiled;
    try {
      compiled = await this.#compile(entry);
    } catch (e) {
      this.store.set({ message: `${name} could not load: ${(e as Error).message}` });
      return;
    }
    if (this.store.value.name !== name) return;
    this.#loaded = compiled;
    this.#load();
  }

  close(): void {
    if (!this.store.value.name) return;
    this.#cut();
    this.#entry = null;
    this.#setup = null;
    this.#loaded = null;
    this.store.set({ name: null, playing: false, step: -1, held: [], message: "", trackKey: false, shift: false });
    this.#audio.suspend();
  }

  #compile(entry: CatalogEntry): Promise<Compiled> {
    const key = entry.sha256 + entry.manifest.name;
    let p = this.#modules.get(key);
    if (!p) {
      const bytes = base64ToBytes(entry.wasm ?? "");
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      p = WebAssembly.compile(buffer).then((module) => ({ module, bytes: buffer }));
      p.catch(() => this.#modules.delete(key));
      this.#modules.set(key, p);
    }
    return p;
  }

  /** (Re)instantiate the module in the worklet with every track's bytes and the tape's grid. */
  #load(): void {
    const setup = this.#setup;
    const entry = this.#entry;
    const compiled = this.#loaded;
    if (!setup || !entry || !compiled) return;
    const s = this.store.value;
    const tracks: Record<number, number[]> = {};
    for (const [t, b] of Object.entries(s.bytes)) if (Number(t) !== setup.track) tracks[Number(t)] = b;
    this.#stopped = false;
    const load = {
      type: "load" as const,
      track: setup.track,
      params: s.bytes[setup.track] ?? [],
      tracks,
      source: entry.wasmSource ? { track: TRACK.lead, params: s.bytes[TRACK.lead] ?? [] } : undefined,
      plugFlags: entry.manifest.plug.flags,
      tempo: PLAYER_TEMPO,
      fxModels: [...DEFAULT_FX_MODELS] as [number, number],
      tapeSteps: this.#tapeNotes(),
    };
    let sent = false;
    if (this.#postModule) {
      try {
        this.#audio.send({ ...load, module: compiled.module });
        sent = true;
      } catch (e) {
        if ((e as Error).name !== "DataCloneError") throw e;
        this.#postModule = false;
      }
    }
    if (!sent) this.#audio.send({ ...load, module: compiled.bytes.slice(0) });
    /* play pressed (or the loop picked) before the engine was there: the new module plays along */
    if (s.playing) {
      this.#audio.send({ type: "transport", playing: true });
      this.#syncLoop();
    }
  }

  /** After the engine crashed, the next note or play loads it again. */
  #ensureRunning(): void {
    if (!this.#stopped) return;
    this.store.set({ message: "", playing: false, step: -1 });
    this.#load();
  }

  fromWorklet(m: FromPlayer): void {
    switch (m.type) {
      case "loaded":
        if (!m.ok) {
          this.#stopped = true;
          const what = m.crashed ? "crashed while loading" : "could not load";
          this.store.set({ message: `${this.store.value.name} ${what}: ${m.error ?? ""}` });
        }
        return;
      case "seq":
        this.store.set({ playing: m.playing, step: m.step });
        return;
      case "stopped":
        this.#stopped = true;
        this.#down.clear();
        this.store.set({
          held: [],
          playing: false,
          step: -1,
          message: m.kind === "engine" ? `the engine crashed: ${m.message}` : `the player stopped: ${m.message}`,
        });
        return;
      case "moduleRefused":
        this.#postModule = false;
        this.#load();
        return;
    }
  }

  /* ---- keys ------------------------------------------------------------------------------------------------- */

  /**
   * A key (0–23) pressed: a note on the keys' track at the velocity given (shift: 127), or while track is held, the
   * preset that white key holds.
   */
  keyDown(index: number, velocity?: number): void {
    if (!this.#setup || index < 0 || index > 23) return;
    this.#shift.cancel();
    if (this.trackHeld) {
      const p = presetAt(this.presets, index);
      if (p) this.loadPreset(p);
      return;
    }
    if (this.#down.has(index)) return;
    this.#ensureRunning();
    const s = this.store.value;
    const track = this.keysTrack;
    const note = this.fixedKeys ? TAPE_FIRST_NOTE + index : keyNote(index, s.octave);
    const v = velocity ?? (s.shift ? keyVelocity(true) : undefined) ?? VELOCITY;
    this.#audio.send({ type: "note", track, note, velocity: v });
    this.#down.set(index, { track, note });
    this.store.set((x) => ({
      held: [...x.held.filter((n) => n !== note), note],
      tapeKey: track === TRACK.tape ? index : x.tapeKey,
    }));
  }

  keyUp(index: number): void {
    const d = this.#down.get(index);
    if (!d) return;
    this.#down.delete(index);
    this.#audio.send({ type: "note", track: d.track, note: d.note, velocity: 0 });
    if (![...this.#down.values()].some((x) => x.note === d.note)) {
      this.store.set((x) => ({ held: x.held.filter((n) => n !== d.note) }));
    }
  }

  /** Every key released. */
  releaseKeys(): void {
    for (const index of [...this.#down.keys()]) this.keyUp(index);
  }

  /** The page lost the focus: every key it held is up (shift and the drawn track key too). */
  blur(): void {
    this.releaseKeys();
    this.#shift.cancel();
    this.store.set({ shift: false, trackKey: false });
  }

  /** − (−1) or +: the octave; on a drum or tape track, compact, the half of the keys shown. */
  octave(delta: number): void {
    this.#shift.cancel();
    if (this.fixedKeys) {
      if (this.store.value.compact) this.store.set({ upper: delta > 0 });
      return;
    }
    this.store.set((s) => ({ octave: clampOctave(s.octave + delta) }));
  }

  /** A preset on the focus track: its 18 bytes (an effect's lead keeps feeding it) and its octave. */
  loadPreset(p: Preset): void {
    const s = this.store.value;
    const setup = this.#setup;
    if (!setup) return;
    const track = s.focus;
    const bytes = presetOnTrack(p, s.bytes[track] ?? [], setup.source !== null && track === TRACK.lead);
    bytes.forEach((value, index) => {
      this.#audio.send({ type: "param", track, index, value });
    });
    const octave =
      track === this.keysTrack && !this.fixedKeys && typeof p.default_octave === "number"
        ? clampOctave(p.default_octave)
        : s.octave;
    this.store.set((x) => ({
      bytes: { ...x.bytes, [track]: bytes },
      presets: { ...x.presets, [track]: p.index },
      octave,
    }));
  }

  /* ---- dials, pages, track and shift ------------------------------------------------------------------------- */

  /** Dial i (0–3, green to red) turned to a byte on the page shown. */
  dial(i: number, value: number): void {
    const byte = this.dials[i]?.byte;
    if (byte === null || byte === undefined) return;
    this.#shift.cancel();
    const track = this.store.value.focus;
    const v = clampByte(value);
    this.#audio.send({ type: "param", track, index: byte, value: v });
    this.store.set((s) => {
      const bytes = [...(s.bytes[track] ?? [])];
      bytes[byte] = v;
      return { bytes: { ...s.bytes, [track]: bytes } };
    });
  }

  nextPage(): void {
    const n = this.pages.length;
    if (n) this.store.set((s) => ({ page: (s.page + 1) % n }));
  }

  shiftDown(): void {
    if (this.store.value.shift) return;
    this.#shift.down();
    this.store.set({ shift: true });
  }

  /** Shift up: a tap (nothing played or turned meanwhile) turns the page. */
  shiftUp(): void {
    if (!this.store.value.shift) return;
    this.store.set({ shift: false });
    if (this.#shift.up() && !this.trackHeld) this.nextPage();
  }

  setTrackKey(down: boolean): void {
    if (this.store.value.trackKey !== down) this.store.set({ trackKey: down });
  }

  setCapsLock(on: boolean): void {
    if (this.store.value.capsLock !== on) this.store.set({ capsLock: on });
  }

  /**
   * Step key i (0–15): with track held, the track it stands for (an effect's lead, or the effect again); on the tape,
   * a step of the grid (an empty one takes the last tape key, a full one empties).
   */
  step(i: number): void {
    const setup = this.#setup;
    if (!setup) return;
    this.#shift.cancel();
    const s = this.store.value;
    if (this.trackHeld) {
      if (setup.tracks.includes(i) && i !== s.focus) {
        this.releaseKeys();
        this.store.set({ focus: i, page: 0, upper: false });
      }
      return;
    }
    if (setup.track !== TRACK.tape || s.focus !== TRACK.tape) return;
    this.store.set({ tapeSteps: toggleStep(s.tapeSteps, i, s.tapeKey) });
    this.#audio.send({ type: "tapeSteps", steps: this.#tapeNotes() });
  }

  #tapeNotes(): number[] {
    const steps = this.store.value.tapeSteps;
    return this.#setup?.track === TRACK.tape ? tapeNotes(steps) : steps.map(() => -1);
  }

  /* ---- play, stop and the source ---------------------------------------------------------------------------- */

  /** Play: the sequencer from its first step (again while it plays), with an effect's loop. */
  play(): void {
    if (!this.#setup) return;
    this.#shift.cancel();
    this.#ensureRunning();
    this.#audio.send({ type: "transport", playing: true });
    this.#audio.send({ type: "loop", on: false, gain: 0 });
    this.store.set({ playing: true });
    this.#syncLoop();
  }

  /** Stop: the sequencer and the loop; stopped already, every note (panic), as the OP-Z's stop. */
  stop(): void {
    if (!this.#setup) return;
    this.#shift.cancel();
    if (!this.store.value.playing) {
      this.panic();
      return;
    }
    this.#audio.send({ type: "transport", playing: false });
    this.store.set({ playing: false, step: -1 });
    this.#syncLoop();
  }

  /** Space: play or stop. */
  toggle(): void {
    if (this.store.value.playing) this.stop();
    else this.play();
  }

  /** Every note cut and the effects' tails cleared. */
  panic(): void {
    this.releaseKeys();
    this.#audio.send({ type: "panic" });
    this.store.set({ held: [] });
  }

  /** What feeds an effect: the loop starts playing when picked. */
  setSource(source: Source): void {
    this.#shift.cancel();
    const s = this.store.value;
    if (s.source === null || s.source === source) return;
    this.store.set({ source });
    if (source === "loop" && !s.playing) this.play();
    else this.#syncLoop();
  }

  #syncLoop(): void {
    const s = this.store.value;
    this.#audio.send({ type: "loop", on: s.playing && s.source === "loop", gain: grooveGain(LOOP_PEAK_DB) });
  }

  setCompact(compact: boolean): void {
    if (this.store.value.compact !== compact) this.store.set({ compact, upper: false });
  }

  /** Every key up, the sequencer stopped, the effects' tails cleared. */
  #cut(): void {
    if (!this.#setup) return;
    this.releaseKeys();
    if (this.store.value.playing) this.#audio.send({ type: "transport", playing: false });
    this.#audio.send({ type: "loop", on: false, gain: 0 });
    this.#audio.send({ type: "panic" });
  }
}

/** The page's player. */
export const player = new Player();

/** A byte's readout on a dial. */
export function dialDisplay(d: PlayerDial, bytes: readonly number[]): string {
  return d.byte === null ? "" : d.format(bytes[d.byte] ?? 0);
}
