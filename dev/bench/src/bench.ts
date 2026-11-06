/**
 * The workbench controller: picks and builds engines, loads their modules into the AudioWorklet (again on every
 * rebuild), and turns what the player does (on-screen OP-Z, computer keyboard, MIDI) into notes, parameter bytes and
 * tweaks. Components read `store` and call these actions; no DOM here beyond the audio and MIDI APIs.
 */

import type { TweakDef } from "@op-zoo/opz";
import { AudioHost } from "./audio/engine-host.ts";
import type { FromWorklet, InputKind, Meter } from "./audio/messages.ts";
import { contractMessages } from "./model/contract.ts";
import { type BuildResult, type EngineInfo, engineGroups } from "./model/engines.ts";
import { clampOctave, keyNote } from "./model/keys.ts";
import { type MidiEvent, routeMidi } from "./model/midi.ts";
import {
  clampByte,
  defaultBytes,
  defaultTrack,
  LEGACY_FX2_BYTES,
  migrateArpBytes,
  modelBytes,
  NUM_PARAMS,
  P,
  TRACK,
  tracksFor,
} from "./model/params.ts";
import { presetBytes, presetSlotFor, startBytes } from "./model/presets.ts";
import {
  clampTweak,
  defaultSnapshotName,
  mergeTweaks,
  type Snapshot,
  snapshotName,
  snapshotsJson,
  tweakTable,
} from "./model/tweaks.ts";
import { connectMidi } from "./services/midi.ts";
import { onServerEvents, server } from "./services/server.ts";
import { loadSaved, loadSnapshots, type Sections, save, saveSnapshots, store, TEMPO_MAX, TEMPO_MIN } from "./state.ts";

export class Bench {
  readonly audio = new AudioHost((m) => this.#fromWorklet(m));
  /** The latest meter message (~60 per second), outside the store so it doesn't re-render the page. */
  meter: Meter | null = null;
  #meterListeners = new Set<(m: Meter) => void>();
  #module: ArrayBuffer | null = null;
  #moduleVersion = -1;
  /** When the page last loaded the module again after a bench error (ms). */
  #recoveries: number[] = [];
  #keyNotes = new Map<number, number>();
  #toastTimer: ReturnType<typeof setTimeout> | undefined;
  #saveTimer: ReturnType<typeof setTimeout> | undefined;
  #contractKey = "";

  get engine(): EngineInfo | undefined {
    const s = store.value;
    return s.engines.find((e) => e.id === s.engineId);
  }

  get tweakDefs(): TweakDef[] {
    return this.engine?.manifest.tweaks ?? [];
  }

  get isDrum(): boolean {
    return this.engine?.kind === "drum";
  }

  async init(): Promise<void> {
    store.subscribe((s) => {
      clearTimeout(this.#saveTimer);
      this.#saveTimer = setTimeout(() => save(s), 300);
    });
    onServerEvents({
      build: (r) => void this.#onBuild(r),
      engines: (list) => this.#onEngines(list),
    });
    let engines: EngineInfo[] = [];
    try {
      engines = await server.engines();
    } catch (e) {
      store.set({ notice: `the workbench server did not answer: ${(e as Error).message}` });
      return;
    }
    const saved = loadSaved();
    store.set({
      engines,
      velocity: saved.velocity,
      input: saved.input,
      chain: saved.chain,
      sections: saved.sections,
    });
    void this.#connectMidi();
    // a saved engine that is gone (the SDK templates the bench used to list) falls back to the first one
    const first = engines.find((e) => e.id === saved.engineId) ?? engineGroups(engines)[0]?.engines[0];
    if (first) await this.selectEngine(first.id);
  }

  /* ---- engines and builds ---------------------------------------------------------------------------------- */

  async selectEngine(id: string): Promise<void> {
    const engine = store.value.engines.find((e) => e.id === id);
    if (!engine) return;
    this.panic();
    const memory = loadSaved().engines[id];
    const tracks = tracksFor(engine.kind);
    const track = memory && tracks.includes(memory.track) ? memory.track : defaultTrack(engine.kind);
    const bytes: Record<number, number[]> = {
      [TRACK.fx1]: modelBytes(TRACK.fx1),
      [TRACK.fx2]: modelBytes(TRACK.fx2),
      [TRACK.master]: modelBytes(TRACK.master),
      ...memory?.bytes,
    };
    /* saved before FX2 became the fdn reverb: untouched reverb defaults become the fdn reverb's */
    if (bytes[TRACK.fx2]?.every((b, i) => b === LEGACY_FX2_BYTES[i])) bytes[TRACK.fx2] = modelBytes(TRACK.fx2);
    if (!bytes[track]) bytes[track] = startBytes(engine.presets, engine.kind, track);
    /* an arp page saved before the bench knew the arpeggiator still holds the LFO page's defaults */
    if (engine.kind === "synth" && bytes[TRACK.arp]) bytes[TRACK.arp] = migrateArpBytes(bytes[TRACK.arp]);
    this.#module = null;
    this.#moduleVersion = -1;
    store.set({
      engineId: id,
      track,
      bytes,
      tweaks: mergeTweaks(engine.manifest.tweaks, memory?.tweaks),
      octave: memory?.octave ?? 0,
      snapshots: loadSnapshots(id),
      presetWrite: false,
      presetCurrent: null,
      build: null,
      loaded: null,
      crash: null,
      benchError: null,
      abiLog: "",
      notice: "",
    });
    await this.rebuild();
  }

  /** Ask the server for the module (it builds when the sources changed). */
  async rebuild(): Promise<void> {
    const id = store.value.engineId;
    if (!id) return;
    store.set({ building: true });
    try {
      await this.#onBuild(await server.build(id));
    } catch (e) {
      store.set({ building: false, notice: `build request failed: ${(e as Error).message}` });
    }
  }

  async #onBuild(r: BuildResult): Promise<void> {
    if (r.engine !== store.value.engineId) return;
    if (r.building) {
      store.set({ building: true });
      return;
    }
    store.set({ build: r, building: false });
    if (!r.ok || r.version === this.#moduleVersion) return;
    try {
      this.#module = await server.wasm(r.engine, r.version);
      this.#moduleVersion = r.version;
      this.#load();
    } catch (e) {
      store.set({ notice: (e as Error).message });
    }
  }

  #onEngines(list: EngineInfo[]): void {
    const s = store.value;
    const engine = list.find((e) => e.id === s.engineId);
    store.set({ engines: list, tweaks: engine ? mergeTweaks(engine.manifest.tweaks, s.tweaks) : s.tweaks });
  }

  /**
   * (Re)instantiate the module in the worklet with the current track, bytes, tweaks, chain and held notes. A
   * `recovery` after a bench error keeps that error on show; any other load clears it.
   */
  #load(recovery = false): void {
    const s = store.value;
    const engine = this.engine;
    if (!this.#module || !this.audio.node) return;
    if (!recovery && s.benchError) store.set({ benchError: null });
    const tracks: Record<number, number[]> = {};
    for (const [t, b] of Object.entries(s.bytes)) if (Number(t) !== s.track) tracks[Number(t)] = b;
    if (engine?.kind === "fx") {
      /* an effect's input plays as the lead track, through its send to the effect's track */
      const lead = defaultBytes();
      lead[s.track === TRACK.fx2 ? P.fx2 : P.fx1] = 255;
      tracks[TRACK.lead] = lead;
    }
    this.#contractKey = "";
    this.audio.send({
      type: "load",
      bytes: this.#module.slice(0),
      track: s.track,
      params: s.bytes[s.track] ?? startBytes([], engine?.kind ?? "synth", s.track),
      tracks,
      tweaks: tweakTable(this.tweakDefs, s.tweaks),
      input: s.input,
      chain: { ...s.chain, on: true, plugFlags: engine?.manifest.plug?.flags ?? 0 },
    });
  }

  /* ---- audio ----------------------------------------------------------------------------------------------- */

  async startAudio(): Promise<void> {
    if (store.value.audio === "starting" || this.audio.running) {
      await this.audio.start();
      return;
    }
    store.set({ audio: "starting", audioMessage: "" });
    try {
      await this.audio.start();
      const rate = this.audio.context?.sampleRate ?? 0;
      store.set({
        audio: "on",
        audioMessage: rate === 44100 ? "" : `this browser runs audio at ${rate} Hz, not 44.1 kHz: pitch is off`,
      });
      this.#load();
    } catch (e) {
      store.set({ audio: "error", audioMessage: (e as Error).message });
    }
  }

  #fromWorklet(m: FromWorklet): void {
    switch (m.type) {
      case "meter":
        this.meter = m;
        for (const l of this.#meterListeners) l(m);
        if (m.log !== undefined) store.set({ abiLog: m.log });
        this.#contract(m);
        return;
      case "loaded":
        store.set({
          loaded: { ok: m.ok, error: m.error, isFx: !!m.isFx, voices: m.voices ?? 0 },
          crash: null,
          abiLog: m.log ?? "",
        });
        return;
      case "crash":
        store.set({ crash: m.message, held: [] });
        return;
      case "benchError": {
        // the worklet stopped the module: load it again, unless that keeps failing (3 times in 10 s)
        const now = Date.now();
        this.#recoveries = this.#recoveries.filter((t) => now - t < 10_000);
        const stopped = this.#recoveries.length >= 3;
        store.set({ benchError: { message: m.message, stopped } });
        if (!stopped) {
          this.#recoveries.push(now);
          this.#load(true);
        }
        return;
      }
      case "print":
        store.set((s) => ({ abiLog: `${s.abiLog}${m.text}` }));
        return;
    }
  }

  onMeter(listener: (m: Meter) => void): () => void {
    this.#meterListeners.add(listener);
    return () => this.#meterListeners.delete(listener);
  }

  /** The contract findings as opzsim words them, updated when the probe renders change their verdict. */
  #contract(m: Meter): void {
    const key = `${m.contract}/${m.contractHost}/${m.probes > 0}`;
    if (key === this.#contractKey) return;
    this.#contractKey = key;
    store.set({ contract: contractMessages(m.contract, m.contractHost) });
  }

  /* ---- the OS chain (always on: the page hears the OP-Z's output) ------------------------------------------- */

  setTempo(bpm: number): void {
    const t = Math.max(TEMPO_MIN, Math.min(TEMPO_MAX, Math.round(bpm)));
    this.audio.send({ type: "tempo", bpm: t });
    store.set((s) => ({ chain: { ...s.chain, tempo: t } }));
  }

  /** FX timing of FX1 (track 8) or FX2 (track 9), 0..23. */
  setFxTiming(track: number, index: number): void {
    const i = Math.max(0, Math.min(23, Math.round(index)));
    this.audio.send({ type: "fxTiming", track, index: i });
    store.set((s) => {
      const fxTiming: [number, number] = [...s.chain.fxTiming];
      fxTiming[track === TRACK.fx2 ? 1 : 0] = i;
      return { chain: { ...s.chain, fxTiming } };
    });
  }

  /** A mixer group's level: 0 drum, 1 synth, 2 punch, 3 master. */
  setMixer(group: number, value: number): void {
    const v = clampByte(value);
    this.audio.send({ type: "mixer", group, value: v });
    store.set((s) => ({ chain: { ...s.chain, mixer: s.chain.mixer.map((x, i) => (i === group ? v : x)) } }));
  }

  /* ---- playing --------------------------------------------------------------------------------------------- */

  noteOn(note: number, velocity = store.value.velocity): void {
    if (note < 0 || note > 127) return;
    const v = Math.max(1, Math.min(127, velocity));
    store.set((s) => ({ held: s.held.includes(note) ? s.held : [...s.held, note] }));
    if (this.audio.node) {
      this.audio.send({ type: "note", note, velocity: v });
      return;
    }
    // the first note starts the audio (a key press is the user gesture browsers ask for)
    void this.startAudio().then(() => {
      if (store.value.held.includes(note)) this.audio.send({ type: "note", note, velocity: v });
    });
  }

  noteOff(note: number): void {
    this.audio.send({ type: "note", note, velocity: 0 });
    store.set((s) => ({ held: s.held.filter((n) => n !== note) }));
  }

  /** One of the 24 keys (0–23) at the current octave; the note is remembered so an octave change mid-press is safe. */
  keyDown(index: number, velocity?: number): void {
    if (this.#keyNotes.has(index)) return;
    const note = keyNote(index, store.value.octave, this.isDrum);
    this.#keyNotes.set(index, note);
    this.noteOn(note, velocity);
  }

  keyUp(index: number): void {
    const note = this.#keyNotes.get(index);
    if (note === undefined) return;
    this.#keyNotes.delete(index);
    this.noteOff(note);
  }

  setOctave(octave: number): void {
    store.set({ octave: clampOctave(octave) });
  }

  setVelocity(velocity: number): void {
    store.set({ velocity: Math.max(1, Math.min(127, Math.round(velocity))) });
  }

  bend(cents: number): void {
    const c = Math.max(-200, Math.min(200, Math.round(cents)));
    this.audio.send({ type: "bend", cents: c });
    store.set({ bend: c });
  }

  /** Every note off (also the worklet's held notes). */
  panic(): void {
    this.audio.send({ type: "panic" });
    this.#keyNotes.clear();
    store.set({ held: [] });
  }

  /** A folding section of the page opened or closed (remembered). */
  setSection(name: keyof Sections, open: boolean): void {
    if (store.value.sections[name] === open) return;
    store.set((s) => ({ sections: { ...s.sections, [name]: open } }));
  }

  setInput(kind: InputKind): void {
    this.audio.send({ type: "input", kind });
    store.set({ input: kind });
  }

  /* ---- parameters and tweaks -------------------------------------------------------------------------------- */

  bytesOf(track: number): number[] {
    return store.value.bytes[track] ?? new Array<number>(NUM_PARAMS).fill(0);
  }

  setParam(track: number, index: number, value: number): void {
    const v = clampByte(value);
    const bytes = [...this.bytesOf(track)];
    if (bytes[index] === v) return;
    bytes[index] = v;
    /* the engine track's sound moved off the preset it came from */
    store.set((s) => ({
      bytes: { ...s.bytes, [track]: bytes },
      presetCurrent: track === s.track ? null : s.presetCurrent,
    }));
    this.audio.send({ type: "param", track, index, value: v });
  }

  /** All 18 bytes of the engine's track at once (a preset). */
  setBytes(values: readonly number[]): void {
    const track = store.value.track;
    values.forEach((v, i) => {
      this.setParam(track, i, v);
    });
  }

  /** Another track: a fresh instance of the module (the host allocates voices per track). */
  setTrack(track: number): void {
    const engine = this.engine;
    if (!engine || !tracksFor(engine.kind).includes(track) || track === store.value.track) return;
    this.panic();
    store.set((s) => ({
      track,
      bytes: s.bytes[track] ? s.bytes : { ...s.bytes, [track]: startBytes(engine.presets, engine.kind, track) },
      presetCurrent: null,
    }));
    this.#load();
  }

  setTweak(name: string, value: number): void {
    const defs = this.tweakDefs;
    const i = defs.findIndex((d) => d.name === name);
    if (i < 0) return;
    const v = clampTweak(defs[i]!, value);
    store.set((s) => ({ tweaks: { ...s.tweaks, [name]: v } }));
    this.audio.send({ type: "tweak", index: i, value: v });
  }

  resetTweaks(): void {
    for (const d of this.tweakDefs) this.setTweak(d.name, d.default);
  }

  /* ---- presets ------------------------------------------------------------------------------------------------ */

  /** A preset key: loads it, or in write mode writes the current sound over it. */
  presetKey(index: number): void {
    const e = this.engine;
    const s = store.value;
    if (!e) return;
    const slot = presetSlotFor(e.kind, s.track);
    const p = e.presets.find((x) => x.slot === slot && x.index === index);
    if (!p) return;
    if (s.presetWrite) {
      void this.#writePreset(index);
      return;
    }
    this.setBytes(presetBytes(p.values, e.kind, s.track));
    if (p.default_octave !== undefined) this.setOctave(p.default_octave);
    store.set({ presetCurrent: index });
  }

  setPresetWrite(on: boolean): void {
    store.set({ presetWrite: on });
  }

  /** Save the current sound as a new preset of the track's slot (at its next free index). */
  async newPreset(name: string): Promise<boolean> {
    return this.#writePreset(null, name);
  }

  async #writePreset(index: number | null, name?: string): Promise<boolean> {
    const e = this.engine;
    const s = store.value;
    if (!e) return false;
    try {
      const r = await server.preset(e.id, {
        slot: presetSlotFor(e.kind, s.track),
        index,
        name,
        values: this.bytesOf(s.track),
        default_octave: s.octave,
      });
      store.set((st) => ({
        engines: st.engines.map((x) => (x.id === e.id ? { ...x, presets: r.presets } : x)),
        presetCurrent: r.preset.index,
        // one write per arming: write mode goes off once the preset is saved
        presetWrite: false,
      }));
      this.toast(`${index === null ? "saved" : "wrote"} "${r.preset.name}" (${r.preset.slot}/${r.preset.index})`);
      return true;
    } catch (err) {
      this.toast(`could not write the preset: ${(err as Error).message}`);
      return false;
    }
  }

  toast(text: string): void {
    clearTimeout(this.#toastTimer);
    store.set({ toast: { text, at: Date.now() } });
    this.#toastTimer = setTimeout(() => store.set({ toast: null }), 2600);
  }

  /* ---- snapshots and baking --------------------------------------------------------------------------------- */

  takeSnapshot(name: string): void {
    const s = store.value;
    if (!s.engineId) return;
    const snap: Snapshot = {
      name: snapshotName(name) || defaultSnapshotName(s.snapshots),
      at: Date.now(),
      tweaks: s.tweaks,
      params: s.bytes[s.track],
    };
    const list = [snap, ...s.snapshots.filter((x) => x.name !== snap.name)];
    saveSnapshots(s.engineId, list);
    store.set({ snapshots: list });
  }

  applySnapshot(snap: Snapshot, withParams = false): void {
    for (const [name, v] of Object.entries(snap.tweaks)) this.setTweak(name, v);
    if (withParams && snap.params) this.setBytes(snap.params);
  }

  deleteSnapshot(snap: Snapshot): void {
    const s = store.value;
    if (!s.engineId) return;
    const list = s.snapshots.filter((x) => x !== snap);
    saveSnapshots(s.engineId, list);
    store.set({ snapshots: list });
  }

  exportSnapshots(): string {
    return snapshotsJson(store.value.engineId ?? "", store.value.snapshots);
  }

  /** Write the current tweaks into plug.json as the defaults (the dev server does it; the watcher rebuilds). */
  async bake(): Promise<void> {
    const s = store.value;
    if (!s.engineId) return;
    try {
      await server.bake(s.engineId, s.tweaks);
      this.toast("saved as plug.json's defaults: run opz sim and golden, the device sound changed");
    } catch (e) {
      this.toast(`could not write plug.json: ${(e as Error).message}`);
    }
  }

  /* ---- MIDI: every input, asked for at load, devices plugged in later included ------------------------------ */

  async #connectMidi(): Promise<void> {
    try {
      await connectMidi(
        (e) => this.#onMidi(e),
        (inputs) => store.set((s) => ({ midi: { ...s.midi, status: "on", inputs } })),
      );
    } catch (e) {
      const status = (e as Error).message === "unsupported" ? "unsupported" : "denied";
      store.set((s) => ({ midi: { ...s.midi, status } }));
    }
  }

  setOmni(omni: boolean): void {
    store.set((s) => ({ midi: { ...s.midi, omni } }));
  }

  #onMidi(e: MidiEvent): void {
    const s = store.value;
    const a = routeMidi(e, { track: s.track, omni: s.midi.omni });
    const last =
      e.type === "note"
        ? `ch ${e.channel + 1} note ${e.note} ${e.velocity}`
        : e.type === "cc"
          ? `ch ${e.channel + 1} cc ${e.cc} ${e.value}`
          : `ch ${e.channel + 1} bend ${e.value}`;
    store.set((st) => ({ midi: { ...st.midi, last } }));
    if (!a) return;
    if (a.kind === "note") {
      if (a.velocity > 0) this.noteOn(a.note, a.velocity);
      else this.noteOff(a.note);
    } else if (a.kind === "param") {
      if (s.bytes[a.track] || a.track === s.track) this.setParam(a.track, a.index, a.value);
    } else {
      this.bend(a.cents);
    }
  }
}

export const bench = new Bench();
