/**
 * The lab controller: picks and builds engines, loads their modules into the AudioWorklet (again on every
 * rebuild), and turns what the player does (on-screen OP-Z, computer keyboard, MIDI) into notes, parameter bytes and
 * tweaks. Components read `store` and call these actions; no DOM here beyond the audio and MIDI APIs.
 */

import { dbGain, LOOP_GAIN_MAX, LOOP_GAIN_MIN } from "@zoon/app/audio/loop.ts";
import {
  decodeAiff,
  genomeFromSerial,
  genomeHex,
  isAiff,
  parseGenome,
  randomGenome,
  SYNTH_MAX_FRAMES,
  type TableDef,
  type TweakDef,
} from "@zoon/core";
import { clampOctave, keyNote } from "@zoon/core/play/keys.ts";
import {
  clampByte,
  DEFAULT_FX_MODELS,
  defaultFxTiming,
  defaultTrack,
  type FxChoice,
  fxModel,
  fxModelBytes,
  fxModelsFor,
  LEGACY_FX2_BYTES,
  LEGACY_MODEL_BYTES,
  migrateArpBytes,
  modelBytes,
  NUM_PARAMS,
  P,
  TRACK,
  tracksFor,
} from "@zoon/core/play/params.ts";
import { presetBytes, presetSlotFor, startBytes } from "@zoon/core/play/presets.ts";
import { DEFAULT_TAPE_KEY, patternSteps, tapeNotes } from "@zoon/core/play/tape.ts";
import { AudioHost } from "./audio/engine-host.ts";
import type { FromWorklet, Meter } from "./audio/messages.ts";
import { contractMessages } from "./model/contract.ts";
import {
  type BuildResult,
  type BuildTarget,
  buildKey,
  buildTarget,
  type EngineInfo,
  engineQuery,
  fxEnginesFor,
  linkedEngine,
  parseBuildKey,
  resultTarget,
  startEngine,
} from "./model/engines.ts";
import { effectiveLoop, type LoopsEvent } from "./model/loops.ts";
import { type MidiEvent, routeMidi } from "./model/midi.ts";
import {
  cellIndex,
  clampCell,
  defaultTables,
  keyRow,
  mergeTables,
  type TableValues,
  tableCells,
} from "./model/tables.ts";
import {
  clampTweak,
  defaultSnapshotName,
  defaultTweaks,
  mergeTweaks,
  type Snapshot,
  snapshotName,
  tweakTable,
} from "./model/tweaks.ts";
import { connectMidi } from "./services/midi.ts";
import { forgetSample, loadSample, saveSample } from "./services/samples.ts";
import { onServerEvents, server } from "./services/server.ts";
import {
  loadSaved,
  loadSnapshots,
  migrateStorage,
  type OutputSettings,
  type Sections,
  save,
  saveSnapshots,
  startTapeSteps,
  store,
  TEMPO_MAX,
  TEMPO_MIN,
} from "./state.ts";

export class Lab {
  readonly audio = new AudioHost((m) => this.#fromWorklet(m));
  /** The latest meter message (~60 per second), outside the store so it doesn't re-render the page. */
  meter: Meter | null = null;
  #meterListeners = new Set<(m: Meter) => void>();
  /** The module, compiled here (off the audio thread), and its bytes for a worklet that can't receive a module. */
  #module: WebAssembly.Module | null = null;
  #moduleBytes: ArrayBuffer | null = null;
  #moduleVersion = -1;
  /** The build the module came from (buildKey: the engine, its source synth, the zoon effects on FX1/FX2). */
  #moduleKey = "";
  /** The build being fetched and compiled (key@version): the server's reply and its build event load it once. */
  #fetching = "";
  /** Post the compiled module to the worklet; false once it couldn't receive one (then the bytes go). */
  #postModule = true;
  /** The loop's sound file, decoded at 44.1 kHz: sent to the worklet again when the audio starts. */
  #loopFile: { left: Float32Array; right: Float32Array } | null = null;
  /** The file dropped or chosen on the page, decoded: the picker can go back to it. */
  #dropped: { left: Float32Array; right: Float32Array } | null = null;
  /** The latest folder loop asked for: an older fetch that answers late is dropped. */
  #loopRequest = 0;
  /** The engine's sample (engines that call getSample), 16-bit mono at 44.1 kHz: set before the module's setup. */
  #sample: Int16Array | null = null;
  /** A genome engine's specimen: written into its genome block before the module's setup (null: its reference). */
  #genome: Uint8Array | null = null;
  /** The latest sample asked for (an engine picked, a file dropped): an older one that decodes late is dropped. */
  #sampleRequest = 0;
  /** When the page last loaded the module again after a lab error (ms). */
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

  get tableDefs(): TableDef[] {
    return this.engine?.manifest.tables ?? [];
  }

  get isDrum(): boolean {
    return this.engine?.kind === "drum";
  }

  /** The engine is an effect: FX-engine mode (the FX section first, a source playing into it). */
  get isFxMode(): boolean {
    return this.engine?.kind === "fx";
  }

  /** The tracks the engine plays on here (an effect's from its trackmask: FX1, FX2, tape). */
  get engineTracks(): number[] {
    const e = this.engine;
    return e ? tracksFor(e.kind, e.manifest.plug?.trackmask ?? 0) : [];
  }

  /** An effect under test on the tape track: the source is marked for tape instead of sent. */
  get isTapeMode(): boolean {
    return this.isFxMode && store.value.track === TRACK.tape;
  }

  /** An effect under test on the master track: in place on the main mix, where the source plays without a send. */
  get isMasterMode(): boolean {
    return this.isFxMode && store.value.track === TRACK.master;
  }

  /** The synths of engines/ an effect can be fed by. */
  get synths(): EngineInfo[] {
    return store.value.engines.filter((e) => e.kind === "synth");
  }

  /** In FX-engine mode with an engine source: the synth linked in (the chosen one, else supasaw, else the first). */
  get sourceEngine(): EngineInfo | undefined {
    const s = store.value;
    if (!this.isFxMode || s.source.kind !== "engine") return undefined;
    const synths = this.synths;
    return (
      synths.find((e) => e.id === s.source.engineId) ?? synths.find((e) => e.id === "engines/supasaw") ?? synths[0]
    );
  }

  /** The zoon effects FX1 (8) or FX2 (9) offers here: the OP-Z's for that track, not the engine under test. */
  fxEnginesFor(track: number): EngineInfo[] {
    const s = store.value;
    return fxEnginesFor(s.engines, track, s.engineId);
  }

  /**
   * The zoon effect FX1 or FX2 runs: the one picked there, while the OP-Z offers it there and the engine under test
   * doesn't play on that track.
   */
  fxEngineOn(track: number): EngineInfo | undefined {
    const s = store.value;
    const choice = s.chain.fxModels[track === TRACK.fx2 ? 1 : 0];
    if (typeof choice !== "string" || (this.isFxMode && s.track === track)) return undefined;
    return this.fxEnginesFor(track).find((e) => e.id === choice);
  }

  /** TE's effect FX1 or FX2 runs when no zoon effect does: the one picked, else the track's default. */
  fxModelOn(track: number): number {
    const k = track === TRACK.fx2 ? 1 : 0;
    const choice = store.value.chain.fxModels[k];
    return typeof choice === "number" ? choice : DEFAULT_FX_MODELS[k]!;
  }

  /** What the module links: the engine, the synth playing into an effect, the zoon effects on FX1 and FX2. */
  get buildTarget(): BuildTarget {
    return buildTarget(store.value.engineId ?? "", {
      source: this.sourceEngine?.id,
      fx1: this.fxEngineOn(TRACK.fx1)?.id,
      fx2: this.fxEngineOn(TRACK.fx2)?.id,
    });
  }

  /** The bytes picking a choice gives FX1/FX2: a zoon effect's first preset, TE's effect's project bytes. */
  #choiceBytes(track: number, choice: FxChoice, testing: string | null): number[] {
    const e =
      typeof choice === "string"
        ? fxEnginesFor(store.value.engines, track, testing).find((x) => x.id === choice)
        : undefined;
    if (e) return startBytes(e.presets, "fx", track);
    return fxModelBytes(track, typeof choice === "number" ? choice : DEFAULT_FX_MODELS[track === TRACK.fx2 ? 1 : 0]!);
  }

  /** The track the keys, the OP-Z and its rows play: the engine's, or in FX-engine mode the source's (lead). */
  get playTrack(): number {
    return this.isFxMode ? TRACK.lead : store.value.track;
  }

  /** The lead's bytes for a source synth: its lead preset, its FX send to the tested track (FX1, FX2) turned up. */
  #sourceBytes(src: EngineInfo | undefined, testTrack: number, keep?: readonly number[]): number[] {
    const b = src ? startBytes(src.presets, "synth", TRACK.lead) : [...(keep ?? startBytes([], "synth", TRACK.lead))];
    b[P.fx1] = keep ? (keep[P.fx1] ?? 0) : 0;
    b[P.fx2] = keep ? (keep[P.fx2] ?? 0) : 0;
    if (testTrack === TRACK.fx1 || testTrack === TRACK.fx2) b[testTrack === TRACK.fx2 ? P.fx2 : P.fx1] = 255;
    return b;
  }

  async init(): Promise<void> {
    store.subscribe((s) => {
      clearTimeout(this.#saveTimer);
      this.#saveTimer = setTimeout(() => save(s), 300);
    });
    onServerEvents({
      build: (r) => void this.onBuild(r),
      engines: (list) => this.onEngines(list),
      loops: (e) => this.onLoops(e),
    });
    let engines: EngineInfo[] = [];
    const loops = server.loops().catch(() => [] as string[]);
    try {
      engines = await server.engines();
    } catch (e) {
      store.set({ notice: `the lab server did not answer: ${(e as Error).message}` });
      return;
    }
    migrateStorage();
    const saved = loadSaved();
    store.set({
      engines,
      loops: await loops,
      velocity: saved.velocity,
      source: saved.source,
      chain: saved.chain,
      sections: saved.sections,
      output: saved.output,
    });
    void this.#connectMidi();
    // ?engine=<name> wins; a saved engine that is gone (the SDK templates the lab used to list) falls back to the first
    const first = startEngine(engines, linkedEngine(globalThis.location?.search ?? ""), saved.engineId);
    if (first) await this.selectEngine(first.id);
  }

  /* ---- engines and builds ---------------------------------------------------------------------------------- */

  async selectEngine(id: string): Promise<void> {
    const engine = store.value.engines.find((e) => e.id === id);
    if (!engine) return;
    this.#cutNotesAndTails();
    // the URL follows the picker, so a reload stays on this engine rather than the one the page was opened with
    if (globalThis.location && globalThis.history) {
      history.replaceState(history.state, "", engineQuery(location.search, id) + location.hash);
    }
    const memory = loadSaved().engines[id];
    const mask = engine.manifest.plug?.trackmask ?? 0;
    const tracks = tracksFor(engine.kind, mask);
    const track = memory && tracks.includes(memory.track) ? memory.track : defaultTrack(engine.kind, mask);
    const fxModels = store.value.chain.fxModels;
    const bytes: Record<number, number[]> = {
      [TRACK.fx1]: this.#choiceBytes(TRACK.fx1, fxModels[0], id),
      [TRACK.fx2]: this.#choiceBytes(TRACK.fx2, fxModels[1], id),
      [TRACK.master]: modelBytes(TRACK.master),
      ...memory?.bytes,
    };
    /* saved before FX2 became the fdn reverb: untouched reverb defaults become the fdn reverb's */
    if (bytes[TRACK.fx2]?.every((b, i) => b === LEGACY_FX2_BYTES[i])) bytes[TRACK.fx2] = modelBytes(TRACK.fx2);
    /* saved before the lab's own defaults: the default effects' untouched project bytes become the defaults */
    for (const [k, t] of [TRACK.fx1, TRACK.fx2].entries()) {
      const legacy = LEGACY_MODEL_BYTES[t]!;
      if (fxModels[k] === DEFAULT_FX_MODELS[k] && bytes[t]?.every((b, i) => b === legacy[i])) bytes[t] = modelBytes(t);
    }
    /* an effect under test: its own bytes on its track, not that track's built-in effect's */
    if (!memory?.bytes?.[track]) bytes[track] = startBytes(engine.presets, engine.kind, track);
    /* an effect's source plays on the lead, its send turned up to the tested track */
    if (engine.kind === "fx" && !bytes[TRACK.lead]) {
      const synths = store.value.engines.filter((x) => x.kind === "synth");
      const src =
        synths.find((x) => x.id === store.value.source.engineId) ?? synths.find((x) => x.id === "engines/supasaw");
      bytes[TRACK.lead] = this.#sourceBytes(src ?? synths[0], track);
    }
    /* an arp page saved before the lab knew the arpeggiator still holds the LFO page's defaults */
    if (engine.kind === "synth" && bytes[TRACK.arp]) bytes[TRACK.arp] = migrateArpBytes(bytes[TRACK.arp]);
    const tapeKey = memory?.tapeKey ?? DEFAULT_TAPE_KEY;
    const tableKey =
      engine.kind !== "fx"
        ? undefined
        : track === TRACK.tape
          ? tapeKey
          : store.value.chain.fxTiming[track === TRACK.fx2 ? 1 : 0];
    const tableRows =
      tableKey === undefined
        ? {}
        : Object.fromEntries(
            (engine.manifest.tables ?? []).filter((t) => t.follow === "key").map((t) => [t.name, tableKey]),
          );
    this.#forgetModule();
    store.set({
      engineId: id,
      track,
      bytes,
      tweaks: mergeTweaks(engine.manifest.tweaks, memory?.tweaks, memory?.tweakBase),
      tables: mergeTables(engine.manifest.tables, memory?.tables, memory?.tableBase),
      tableRows,
      tapeSteps: startTapeSteps(memory?.tapeSteps, patternSteps(engine.manifest.pattern)),
      tapeKey,
      octave: memory?.octave ?? 0,
      snapshots: loadSnapshots(id),
      presetWrite: false,
      presetCurrent: null,
      build: null,
      loaded: null,
      crash: null,
      labError: null,
      abiLog: "",
      notice: "",
    });
    this.#sample = null;
    this.#genome = null;
    store.set({ sample: null, genome: null });
    void this.#restoreSample(id);
    void this.#syncLoop();
    await this.rebuild();
  }

  /* ---- a genome engine's specimen ------------------------------------------------------------------------- */

  /**
   * The genome a genome engine plays (opz_genome.h): 64 hex digits, else any other text as an OP-Z's serial number
   * (the genome an install writes for it), "random" for a random one, "" for the engine's reference.
   */
  async setGenome(text: string): Promise<void> {
    const t = text.trim();
    if (!t) {
      this.#genome = null;
      store.set({ genome: null });
    } else if (t === "random") {
      this.#genome = randomGenome();
      store.set({ genome: { hex: genomeHex(this.#genome), from: "random" } });
    } else {
      const hex = parseGenome(t);
      const genome = hex ?? (await genomeFromSerial(t));
      this.#genome = genome;
      store.set({ genome: { hex: genomeHex(genome), from: hex ? "hex" : "serial", ...(hex ? {} : { serial: t }) } });
    }
    this.#load();
  }

  /* ---- the engine's sample --------------------------------------------------------------------------------- */

  /** The sample kept for the engine in this browser, played from the next load. */
  async #restoreSample(id: string): Promise<void> {
    const request = ++this.#sampleRequest;
    const kept = this.engine?.samples ? await loadSample(id) : null;
    if (!kept || request !== this.#sampleRequest || store.value.engineId !== id) return;
    this.#useSample(kept.name, kept.data, kept.cut);
  }

  /** A WAV or AIFF file as the engine's sample: mono, 44.1 kHz, its first 6 s (as the OP-Z keeps a synth sample). */
  async setSampleFile(file: File): Promise<void> {
    const request = ++this.#sampleRequest;
    const id = store.value.engineId;
    try {
      const { buffer, cut } = await this.#decodeSound(await file.arrayBuffer(), SYNTH_MAX_FRAMES / 44100);
      if (request !== this.#sampleRequest || store.value.engineId !== id) return;
      const frames = Math.min(buffer.length, SYNTH_MAX_FRAMES);
      const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
      const data = new Int16Array(frames);
      for (let i = 0; i < frames; i++) {
        let sum = 0;
        for (const ch of channels) sum += ch[i]!;
        data[i] = Math.max(-32768, Math.min(32767, Math.round((sum / channels.length) * 32767)));
      }
      this.#useSample(file.name, data, cut);
      if (id) void saveSample(id, { name: file.name, data, cut });
      if (cut) this.toast(`the first 6 s of ${file.name}: an OP-Z sample holds 6 s`);
    } catch (e) {
      if (request === this.#sampleRequest)
        this.toast(`${file.name}: ${(e as Error).message || "not a sound file the browser reads"}`);
    }
  }

  /** No sample: the engine gets no pack (init's arg2 0), as on a plug without one. */
  clearSample(): void {
    this.#sampleRequest++;
    const id = store.value.engineId;
    if (id) void forgetSample(id);
    this.#useSample(null, null, false);
  }

  /** The module set up again with the sample: a voice reads its pack at its first note only. */
  #useSample(name: string | null, data: Int16Array | null, cut: boolean): void {
    this.#sample = data;
    store.set({ sample: name && data ? { name, seconds: data.length / 44100, cut } : null });
    this.#load();
  }

  /** Ask the server for the module (it builds when the sources changed). */
  async rebuild(): Promise<void> {
    const id = store.value.engineId;
    if (!id) return;
    store.set({ building: true });
    try {
      await this.onBuild(await server.build(this.buildTarget));
    } catch (e) {
      store.set({ building: false, notice: `build request failed: ${(e as Error).message}` });
    }
  }

  /** A build of what the page plays now (engine, source, FX1/FX2's effects), not of one it left meanwhile. */
  #isCurrent(r: BuildResult): boolean {
    return buildKey(resultTarget(r)) === buildKey(this.buildTarget);
  }

  /** What the module must link changed (FX1/FX2's zoon effects, the engine's track): build or fetch that one. */
  #relink(): void {
    if (buildKey(this.buildTarget) === this.#moduleKey) return;
    this.#forgetModule();
    void this.rebuild();
  }

  /** Another engine or source: the module is no longer the one to play, nor one being fetched. */
  #forgetModule(): void {
    this.#module = null;
    this.#moduleBytes = null;
    this.#moduleVersion = -1;
    this.#moduleKey = "";
    this.#fetching = "";
  }

  /**
   * A build result, from the build request's reply or the dev server's event (both come for the same build): its
   * module is fetched and compiled once, and loaded only if the page still plays that engine and no newer build came.
   */
  async onBuild(r: BuildResult): Promise<void> {
    if (!this.#isCurrent(r)) return;
    if (r.building) {
      store.set({ building: true });
      return;
    }
    store.set({ build: r, building: false });
    const key = buildKey(resultTarget(r));
    const tag = `${key}@${r.version}`;
    if (!r.ok || (r.version === this.#moduleVersion && key === this.#moduleKey) || tag === this.#fetching) return;
    this.#fetching = tag;
    try {
      const bytes = await server.wasm(resultTarget(r), r.version);
      const module = await WebAssembly.compile(bytes);
      if (this.#fetching !== tag || !this.#isCurrent(r)) return;
      this.#module = module;
      this.#moduleBytes = bytes;
      this.#moduleVersion = r.version;
      this.#moduleKey = key;
      this.#load();
    } catch (e) {
      if (this.#fetching === tag) store.set({ notice: (e as Error).message });
    } finally {
      if (this.#fetching === tag) this.#fetching = "";
    }
  }

  /** The dev server's engine list, sent whenever an engine folder changes (plug.json included). */
  onEngines(list: EngineInfo[]): void {
    const s = store.value;
    const engine = list.find((e) => e.id === s.engineId);
    /* the plug.json the live values were set against: the ones still at its values follow the new one */
    const was = s.engines.find((e) => e.id === s.engineId)?.manifest;
    store.set({
      engines: list,
      tweaks: engine ? mergeTweaks(engine.manifest.tweaks, s.tweaks, was && defaultTweaks(was.tweaks)) : s.tweaks,
      tables: engine ? mergeTables(engine.manifest.tables, s.tables, was && defaultTables(was.tables)) : s.tables,
    });
    /* an effect on FX1/FX2 gone or no longer offered there (its trackmask changed) */
    if (this.#moduleKey) this.#relink();
  }

  /**
   * (Re)instantiate the module in the worklet with the current track, bytes, tweaks, tables, chain and held notes. A
   * `recovery` after a lab error keeps that error on show; any other load clears it. The compiled module goes, so
   * the audio thread only instantiates it; its bytes go instead to a worklet that couldn't receive a module.
   */
  #load(recovery = false): void {
    const s = store.value;
    const engine = this.engine;
    if (!this.#module || !this.#moduleBytes || !this.audio.node) return;
    if (!recovery && s.labError) store.set({ labError: null });
    const tracks: Record<number, number[]> = {};
    for (const [t, b] of Object.entries(s.bytes)) if (Number(t) !== s.track) tracks[Number(t)] = b;
    const fx = engine?.kind === "fx";
    if (fx) tracks[TRACK.lead] = s.bytes[TRACK.lead] ?? this.#sourceBytes(this.sourceEngine, s.track);
    const src = this.sourceEngine;
    const linked = parseBuildKey(this.#moduleKey);
    const flagsOf = (id: string | null) => {
      const e = id ? s.engines.find((x) => x.id === id) : undefined;
      return e ? (e.manifest.plug?.flags ?? 0) : null;
    };
    this.#contractKey = "";
    const load = {
      type: "load" as const,
      track: s.track,
      params: s.bytes[s.track] ?? startBytes([], engine?.kind ?? "synth", s.track),
      tracks,
      tweaks: tweakTable(this.tweakDefs, s.tweaks),
      tables: tableCells(this.tableDefs, s.tables),
      source: src && linked.source ? { track: TRACK.lead, params: tracks[TRACK.lead]! } : undefined,
      loop: fx && s.source.kind === "loop" && s.loop.playing,
      chain: {
        ...s.chain,
        on: true,
        plugFlags: engine?.manifest.plug?.flags ?? 0,
        fxModels: [this.fxModelOn(TRACK.fx1), this.fxModelOn(TRACK.fx2)] as [number, number],
        fxEngines: [flagsOf(linked.fx1), flagsOf(linked.fx2)] as [number | null, number | null],
      },
      tapeSteps: this.#tapeNotes(),
      sample: this.#sample ?? undefined,
      genome: this.#genome ?? undefined,
    };
    if (this.#postModule) {
      try {
        this.audio.send({ ...load, module: this.#module });
        return;
      } catch (e) {
        if ((e as Error).name !== "DataCloneError") throw e;
        this.#postModule = false;
      }
    }
    this.audio.send({ ...load, module: this.#moduleBytes.slice(0) });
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
      if (this.#loopFile) this.audio.send({ type: "loopFile", ...this.#loopFile });
      this.audio.send({ type: "loopGain", gain: dbGain(store.value.source.loopGain) });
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
          loaded: {
            ok: m.ok,
            error: m.error,
            crashed: !!m.crashed,
            isFx: !!m.isFx,
            voices: m.voices ?? 0,
            fxMem: m.fxMem,
          },
          crash: m.crashed ? (m.error ?? "crashed") : null,
          abiLog: m.log ?? "",
        });
        return;
      case "moduleRefused":
        // the worklet couldn't receive a compiled module (messageerror): send it the bytes from now on
        if (!this.#postModule) return;
        this.#postModule = false;
        this.#load();
        return;
      case "crash":
        store.set({ crash: m.message, held: [] });
        return;
      case "labError": {
        // the worklet stopped the module: load it again, unless that keeps failing (3 times in 10 s)
        const now = Date.now();
        this.#recoveries = this.#recoveries.filter((t) => now - t < 10_000);
        const stopped = this.#recoveries.length >= 3;
        store.set({ labError: { message: m.message, stopped } });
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
    store.set({ contract: contractMessages(m.contract, m.contractHost, this.isDrum) });
  }

  /* ---- the OS chain (always on: the page hears the OP-Z's output) ------------------------------------------- */

  setTempo(bpm: number): void {
    const t = Math.max(TEMPO_MIN, Math.min(TEMPO_MAX, Math.round(bpm)));
    this.audio.send({ type: "tempo", bpm: t });
    store.set((s) => ({ chain: { ...s.chain, tempo: t } }));
  }

  /** The sequencer's play key: play from the first step, or stop. */
  setPlaying(playing: boolean): void {
    this.audio.send({ type: "transport", playing });
    store.set((s) => ({ chain: { ...s.chain, playing } }));
  }

  /** A key of the tape track (its own keyboard: the player's keys play the source synth): the grid's next key, and
   * the row a `follow: "key"` table shows. */
  tapeNote(note: number, velocity: number): void {
    this.audio.send({ type: "trackNote", track: TRACK.tape, note, velocity });
    if (velocity <= 0) return;
    const key = keyRow(note);
    const follow = this.tableDefs.filter((t) => t.follow === "key");
    store.set((s) => ({
      tapeKey: key,
      tableRows: { ...s.tableRows, ...Object.fromEntries(follow.map((t) => [t.name, key])) },
    }));
  }

  /** A step of the tape grid: the last tapped key, or none when it already holds that key. */
  toggleTapeStep(step: number): void {
    if (step < 0 || step > 15) return;
    store.set((s) => ({
      tapeSteps: s.tapeSteps.map((k, i) => (i !== step ? k : k === s.tapeKey ? -1 : s.tapeKey)),
    }));
    this.audio.send({ type: "tapeSteps", steps: this.#tapeNotes() });
  }

  /** Every grid step empty, or back to the x1 key everywhere. */
  /** The grid the engine starts with: its plug.json "pattern" (empty without one). */
  get tapePattern(): number[] {
    return patternSteps(this.engine?.manifest.pattern);
  }

  setTapeSteps(steps: number[]): void {
    store.set({ tapeSteps: steps.slice(0, 16) });
    this.audio.send({ type: "tapeSteps", steps: this.#tapeNotes() });
  }

  /** The grid as notes for websim: only an effect on tape plays it. */
  #tapeNotes(): number[] {
    const steps = store.value.tapeSteps;
    return this.isTapeMode ? tapeNotes(steps) : steps.map(() => -1);
  }

  /** FX timing of FX1 (track 8) or FX2 (track 9), 0..23. */
  setFxTiming(track: number, index: number): void {
    const i = Math.max(0, Math.min(23, Math.round(index)));
    this.audio.send({ type: "fxTiming", track, index: i });
    store.set((s) => {
      const fxTiming: [number, number] = [...s.chain.fxTiming];
      fxTiming[track === TRACK.fx2 ? 1 : 0] = i;
      const follow = this.isFxMode && s.track === track ? this.tableDefs.filter((t) => t.follow === "key") : [];
      return {
        chain: { ...s.chain, fxTiming },
        tableRows: { ...s.tableRows, ...Object.fromEntries(follow.map((t) => [t.name, i])) },
      };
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
    /* a "key" table follows the engine's keys; an effect's are the tape's (tapeNote), not its source synth's */
    const follow = this.isFxMode ? [] : this.tableDefs.filter((t) => t.follow === "key");
    if (follow.length) {
      const row = keyRow(note);
      store.set((s) => ({ tableRows: { ...s.tableRows, ...Object.fromEntries(follow.map((t) => [t.name, row])) } }));
    }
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

  /** The meters' details start over: peak, RMS and integrated loudness. */
  resetLevels(): void {
    this.audio.send({ type: "levelsReset" });
  }

  /** Stop feeding the loop before clearing the notes and effect tails. */
  panic(): void {
    if (store.value.loop.playing) this.setLoop(false);
    this.#cutNotesAndTails();
  }

  #cutNotesAndTails(): void {
    this.audio.send({ type: "panic" });
    this.#keyNotes.clear();
    store.set({ held: [] });
  }

  /**
   * The keys held on the computer keyboard or the on-screen OP-Z released: the page lost the focus, so their key-ups
   * won't come. MIDI notes (their device sends the note-offs) and the effects' tails go on.
   */
  releaseKeys(): void {
    for (const index of [...this.#keyNotes.keys()]) this.keyUp(index);
  }

  /** A folding section of the page opened or closed (remembered). */
  setSection(name: keyof Sections, open: boolean): void {
    if (store.value.sections[name] === open) return;
    store.set((s) => ({ sections: { ...s.sections, [name]: open } }));
  }

  /** The output docked at the bottom of the window or in its section, and which viewers show (remembered). */
  setOutput(change: { docked?: boolean; viewers?: Partial<OutputSettings["viewers"]> }): void {
    store.set((s) => ({
      output: {
        docked: change.docked ?? s.output.docked,
        viewers: { ...s.output.viewers, ...change.viewers },
      },
    }));
  }

  /* ---- FX1/FX2's effects, and an effect under test's source --------------------------------------------------- */

  /**
   * FX1 (8) or FX2 (9)'s effect, as picking it on the OP-Z: TE's (its plug id) or a zoon effect the track offers
   * (its id: a build with it linked in). Its bytes are the effect's (a zoon effect's first preset), its tail cleared.
   */
  setFxModel(track: number, choice: FxChoice): void {
    if (typeof choice === "string") {
      if (!this.fxEnginesFor(track).some((e) => e.id === choice)) return;
    } else {
      const model = fxModel(choice);
      if (!model || !fxModelsFor(track).includes(model)) return;
    }
    const k = track === TRACK.fx2 ? 1 : 0;
    const bytes = this.#choiceBytes(track, choice, store.value.engineId);
    /* the effect under test's track keeps its bytes: the choice applies when the engine moves to the other track */
    const testing = this.isFxMode && store.value.track === track;
    store.set((s) => {
      const fxModels: [FxChoice, FxChoice] = [...s.chain.fxModels];
      fxModels[k] = choice;
      return { chain: { ...s.chain, fxModels }, bytes: testing ? s.bytes : { ...s.bytes, [track]: bytes } };
    });
    if (testing) return;
    /* TE's effect at once (the module may still link the zoon one it leaves); a zoon effect with its build */
    if (typeof choice === "number") {
      this.audio.send({ type: "fxModel", track, plug: choice });
      /* ws_fx_model loads TE's bytes for the effect: the track's own over them (the default effect's defaults) */
      bytes.forEach((value, index) => {
        this.audio.send({ type: "param", track, index, value });
      });
    }
    this.#relink();
  }

  /** A track's default effect back (FX1 delay, FX2 fdn reverb) with its bytes and FX timing; both tracks without one.
   * The effect under test's track keeps its timing (its key). */
  resetFx(track?: number): void {
    for (const [k, t] of [TRACK.fx1, TRACK.fx2].entries()) {
      if (track !== undefined && track !== t) continue;
      this.setFxModel(t, DEFAULT_FX_MODELS[k]!);
      if (!(this.isFxMode && store.value.track === t)) this.setFxTiming(t, defaultFxTiming(t));
    }
  }

  /** What plays into the effect under test: a synth of engines/ (a build with it linked in) or the loop. */
  setSource(kind: "engine" | "loop", engineId?: string): void {
    const s = store.value;
    const before = this.sourceEngine?.id;
    const next = {
      ...s.source,
      kind,
      engineId: kind === "engine" ? (engineId ?? s.source.engineId) : s.source.engineId,
    };
    store.set({ source: next });
    const src = this.sourceEngine;
    if (src && src.id !== before) {
      /* a new synth: its lead preset, the lead's sends kept */
      store.set((st) => ({
        bytes: { ...st.bytes, [TRACK.lead]: this.#sourceBytes(src, st.track, st.bytes[TRACK.lead]) },
      }));
    }
    if (kind === "engine" && s.loop.playing) this.setLoop(false);
    if (kind === "loop") void this.#syncLoop();
    if (src?.id !== before) {
      this.#cutNotesAndTails();
      this.#forgetModule();
      void this.rebuild();
    }
  }

  /** Start or stop the loop (it plays in the lead's place, through its sends). */
  setLoop(playing: boolean): void {
    store.set((s) => ({ loop: { ...s.loop, playing } }));
    if (playing && !this.audio.node) {
      void this.startAudio().then(() => this.audio.send({ type: "loop", playing: store.value.loop.playing }));
      return;
    }
    this.audio.send({ type: "loop", playing });
  }

  /** The loop's gain trim in dB (LOOP_GAIN_MIN…LOOP_GAIN_MAX): the level the effect under test gets. */
  setLoopGain(db: number): void {
    const loopGain = Math.max(LOOP_GAIN_MIN, Math.min(LOOP_GAIN_MAX, Math.round(db)));
    store.set((s) => ({ source: { ...s.source, loopGain } }));
    this.audio.send({ type: "loopGain", gain: dbGain(loopGain) });
  }

  /**
   * A WAV or AIFF file dropped or chosen on the page instead of the groove: decoded, resampled to 44.1 kHz (at most
   * 60 s). It plays until another loop is picked, and stays in the picker for this visit.
   */
  async setLoopFile(file: File): Promise<void> {
    try {
      const sound = await this.#decodeLoop(await file.arrayBuffer());
      this.#dropped = sound;
      this.#loopRequest++;
      store.set((s) => ({ loop: { ...s.loop, dropped: file.name, playsDropped: true } }));
      this.setLoopSound(file.name, sound.left, sound.right);
    } catch (e) {
      this.toast(`${file.name}: ${(e as Error).message || "not a sound file the browser reads"}`);
    }
  }

  /**
   * The loop picked in the source's picker: the groove, a file of packages/lab/loops/ (remembered) or "dropped", the
   * file dropped on the page.
   */
  pickLoop(value: string): void {
    if (value === "dropped") {
      const name = store.value.loop.dropped;
      if (!this.#dropped || !name) return;
      this.#loopRequest++;
      store.set((s) => ({ loop: { ...s.loop, playsDropped: true } }));
      this.setLoopSound(name, this.#dropped.left, this.#dropped.right);
      return;
    }
    const fromDropped = store.value.loop.playsDropped;
    store.set((s) => ({ source: { ...s.source, loop: value }, loop: { ...s.loop, playsDropped: false } }));
    /* a folder file named as the dropped one still has to be loaded */
    void this.#syncLoop(fromDropped || undefined);
  }

  /** The folder's files changed: its list, and the playing file loaded again when it is the one saved. */
  onLoops(e: LoopsEvent): void {
    store.set({ loops: e.names });
    void this.#syncLoop(e.changed);
  }

  /**
   * Load what the loop should play (the pick, else the folder's first file, else the groove) when an effect plays
   * from the loop and the file dropped on the page isn't playing; `reload` loads that file again if it is the one
   * (true: whichever it is).
   */
  async #syncLoop(reload?: string | true): Promise<void> {
    const s = store.value;
    if (!this.isFxMode || s.source.kind !== "loop" || s.loop.playsDropped) return;
    const want = effectiveLoop(s.source.loop, s.loops);
    if (want === null) {
      this.#loopRequest++;
      if (s.loop.file !== null) this.clearLoopFile();
      return;
    }
    if (s.loop.file === want && reload !== want && reload !== true) return;
    const request = ++this.#loopRequest;
    try {
      const sound = await this.#decodeLoop(await server.loop(want));
      if (request !== this.#loopRequest) return;
      this.setLoopSound(want, sound.left, sound.right);
    } catch (e) {
      if (request === this.#loopRequest)
        this.toast(`${want}: ${(e as Error).message || "not a sound file the browser reads"}`);
    }
  }

  /** The loop's sound at 44.1 kHz instead of the groove; kept, so a file chosen before the audio starts still plays. */
  setLoopSound(name: string, left: Float32Array, right: Float32Array): void {
    this.#loopFile = { left, right };
    this.audio.send({ type: "loopFile", left, right });
    store.set((s) => ({ loop: { ...s.loop, file: name } }));
  }

  /** A WAV or AIFF file's bytes: at most the first 60 s, resampled to 44.1 kHz. */
  async #decodeLoop(data: ArrayBuffer): Promise<{ left: Float32Array; right: Float32Array }> {
    const { buffer } = await this.#decodeSound(data, 60);
    const frames = Math.min(buffer.length, 60 * 44100);
    const left = buffer.getChannelData(0).slice(0, frames);
    const right = (buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : buffer.getChannelData(0)).slice(0, frames);
    return { left, right };
  }

  /**
   * A WAV or AIFF file's bytes at 44.1 kHz: at most its first `seconds` (only the part kept is resampled), and
   * whether the file was longer.
   */
  async #decodeSound(data: ArrayBuffer, seconds: number): Promise<{ buffer: AudioBuffer; cut: boolean }> {
    const bytes = new Uint8Array(data);
    let buffer: AudioBuffer;
    let cut: boolean;
    if (isAiff(bytes)) {
      const d = decodeAiff(bytes);
      cut = d.channels[0]!.length > Math.round(seconds * d.sampleRate);
      const keep = Math.min(d.channels[0]!.length, Math.ceil(seconds * d.sampleRate));
      buffer = new AudioBuffer({
        length: Math.max(1, keep),
        sampleRate: d.sampleRate,
        numberOfChannels: d.channels.length,
      });
      d.channels.forEach((c, i) => {
        buffer.copyToChannel(c.subarray(0, keep), i);
      });
    } else {
      buffer = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(bytes.slice().buffer);
      cut = buffer.length > Math.round(seconds * buffer.sampleRate);
    }
    if (buffer.sampleRate !== 44100) {
      const keep = Math.min(buffer.length, Math.ceil(seconds * buffer.sampleRate));
      const off = new OfflineAudioContext(
        buffer.numberOfChannels,
        Math.max(1, Math.ceil((keep * 44100) / buffer.sampleRate)),
        44100,
      );
      const node = off.createBufferSource();
      node.buffer = buffer;
      node.connect(off.destination);
      node.start();
      buffer = await off.startRendering();
    }
    return { buffer, cut };
  }

  /** The groove again instead of the file. */
  clearLoopFile(): void {
    this.#loopFile = null;
    this.audio.send({ type: "loopGroove" });
    store.set((s) => ({ loop: { ...s.loop, file: null, playsDropped: false } }));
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
    if (!engine || !this.engineTracks.includes(track) || track === store.value.track) return;
    this.#cutNotesAndTails();
    store.set((s) => {
      const bytes = s.bytes[track]
        ? { ...s.bytes }
        : { ...s.bytes, [track]: startBytes(engine.presets, engine.kind, track) };
      let tableRows = s.tableRows;
      /* an effect moving between FX1 and FX2: its bytes and the source's sends follow it, the track it leaves gets its
         built-in effect back */
      if (engine.kind === "fx") {
        const from = s.track;
        bytes[track] = [...(s.bytes[from] ?? startBytes(engine.presets, engine.kind, track))];
        bytes[from] = this.#choiceBytes(from, s.chain.fxModels[from === TRACK.fx2 ? 1 : 0]!, s.engineId);
        const key = track === TRACK.tape ? s.tapeKey : s.chain.fxTiming[track === TRACK.fx2 ? 1 : 0];
        tableRows = {
          ...tableRows,
          ...Object.fromEntries(this.tableDefs.filter((t) => t.follow === "key").map((t) => [t.name, key])),
        };
      }
      const lead = bytes[TRACK.lead];
      if (engine.kind === "fx" && lead) {
        const swapped = [...lead];
        swapped[P.fx1] = lead[P.fx2]!;
        swapped[P.fx2] = lead[P.fx1]!;
        bytes[TRACK.lead] = swapped;
      }
      return { track, bytes, tableRows, presetCurrent: null };
    });
    /* the track it leaves may run a zoon effect again, the one it takes no longer: another build */
    if (buildKey(this.buildTarget) !== this.#moduleKey) this.#relink();
    else this.#load();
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

  /* ---- tables ------------------------------------------------------------------------------------------------- */

  /** One cell of a table, live: clamped to its column, sent to the engine's next opz_table(). */
  setCell(table: string, row: number, col: number, value: number): void {
    const defs = this.tableDefs;
    const t = defs.find((d) => d.name === table);
    const cell = cellIndex(defs, table, row, col);
    if (!t || cell < 0) return;
    const v = clampCell(t.columns[col]!, value, t.values[row]![col]);
    store.set((s) => {
      const rows = (s.tables[table] ?? t.values).map((r, i) => (i === row ? r.map((x, j) => (j === col ? v : x)) : r));
      return { tables: { ...s.tables, [table]: rows } };
    });
    this.audio.send({ type: "table", cell, value: v });
  }

  /** A row (or with row −1 the whole table) back to plug.json's values. */
  resetTable(table: string, row = -1): void {
    const t = this.tableDefs.find((d) => d.name === table);
    if (!t) return;
    t.values.forEach((r, i) => {
      if (row >= 0 && i !== row) return;
      r.forEach((d, j) => {
        if ((store.value.tables[table]?.[i]?.[j] ?? d) !== d) this.setCell(table, i, j, d);
      });
    });
  }

  /** The row a table shows (a "key" table moves on with the next key played). */
  setTableRow(table: string, row: number): void {
    const t = this.tableDefs.find((d) => d.name === table);
    if (!t) return;
    store.set((s) => ({ tableRows: { ...s.tableRows, [table]: Math.max(0, Math.min(t.rows.length - 1, row)) } }));
  }

  /** Every cell of `values` that differs from what plays now, sent. */
  #applyTables(values: TableValues): void {
    for (const t of this.tableDefs) {
      const rows = values[t.name];
      if (!rows) continue;
      t.values.forEach((r, i) => {
        r.forEach((d, j) => {
          const v = rows[i]?.[j];
          if (typeof v === "number" && v !== (store.value.tables[t.name]?.[i]?.[j] ?? d)) this.setCell(t.name, i, j, v);
        });
      });
    }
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
    };
    if (this.tableDefs.length) snap.tables = s.tables;
    const list = [snap, ...s.snapshots.filter((x) => x.name !== snap.name)];
    saveSnapshots(s.engineId, list);
    store.set({ snapshots: list });
  }

  /** A snapshot's tweaks and tables (the sound's bytes stay as they are). */
  applySnapshot(snap: Snapshot): void {
    for (const [name, v] of Object.entries(snap.tweaks)) this.setTweak(name, v);
    if (snap.tables) this.#applyTables(mergeTables(this.tableDefs, snap.tables));
  }

  deleteSnapshot(snap: Snapshot): void {
    const s = store.value;
    if (!s.engineId) return;
    const list = s.snapshots.filter((x) => x !== snap);
    saveSnapshots(s.engineId, list);
    store.set({ snapshots: list });
  }

  /**
   * Write the current tweaks, or the tables, into plug.json as the defaults (the dev server does it; the watcher
   * rebuilds): each section's button writes what its count shows, the other section's edits stay live.
   */
  async bake(what: "tweaks" | "tables" | "pattern"): Promise<void> {
    const s = store.value;
    if (!s.engineId) return;
    try {
      const pattern = what === "pattern";
      if (pattern) await server.bake(s.engineId, {}, {}, s.tapeSteps);
      else await server.bake(s.engineId, what === "tweaks" ? s.tweaks : {}, what === "tables" ? s.tables : {});
      this.toast(
        pattern
          ? "saved as plug.json's pattern: the grid the lab and the app start with"
          : "saved as plug.json's defaults: run opz sim and golden, the device sound changed",
      );
    } catch (e) {
      this.toast(`could not write plug.json: ${(e as Error).message}`);
    }
  }

  /* ---- MIDI: every input, asked for at load, devices plugged in later included ------------------------------ */

  async #connectMidi(): Promise<void> {
    try {
      await connectMidi(
        (e) => this.onMidi(e),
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

  /**
   * A MIDI message from any input, routed by the track the keys play: the engine's, or the lead (its source synth)
   * when an effect is under test. A message that routes nowhere changes nothing.
   */
  onMidi(e: MidiEvent): void {
    const s = store.value;
    const a = routeMidi(e, { track: this.playTrack, omni: s.midi.omni });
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

export const lab = new Lab();
