/**
 * The samples page (dev server only): a drum kit of 24 keys and a list of up to 40 synth samples, edited in the
 * browser and written out as OP-Z packs. One store, every action here; components render it. The work is autosaved in
 * this browser. Nothing here talks to the OP-Z: packs leave as downloads or are written to its content-mode disk
 * (`oz-write-sheet`).
 */

import {
  assignKeys,
  clearKey,
  DRUM_KEY_COUNT,
  type DrumKey,
  type DrumKit,
  diskSampleName,
  KitError,
  moveItem,
  moveKey,
  newKit,
  newSource,
  newSynthSample,
  Op1MetaError,
  type PackKind,
  packKit,
  packSynth,
  renameKit,
  SYNTH_LIST_MAX,
  type SynthSample,
  type SynthSettings,
  setSynthLoop,
  splitAcrossKeys,
  unpackKit,
  unpackSynth,
  updateKey,
  updateSynth,
} from "@zoon/core";
import { zipSync } from "fflate";
import { type DecodedSample, decodeSampleFile, MAX_SOURCE_SECONDS } from "../audio/sample-decode.ts";
import { download } from "../services/files.ts";
import { browserSamplesStorage, type SamplesStorage, type SamplesWork } from "../services/samples-db.ts";
import { Store } from "./store.ts";

export type SamplesMode = SamplesWork["mode"];

export interface SamplesMessage {
  tone: "info" | "warn" | "error";
  text: string;
}

export interface SamplesState extends SamplesWork {
  /** The saved work was read back (or there was none). */
  loaded: boolean;
  /** What is being read now ("reading kick.wav"), null when idle. */
  busy: string | null;
  /** A drum kit opened over one with sounds on it: it waits for the owner to replace the kit or keep it. */
  pendingKit: DrumKit | null;
  /** The editor sheet is open, on the selected key (drum) or sample (synth). */
  sheet: boolean;
  /** The last thing to know: a file that couldn't be read, a sample that was cut. */
  message: SamplesMessage | null;
}

/** A pack ready to leave: what it comes from ("kit", or a synth sample's id), its file name, bytes and kind. */
export interface PackOut {
  id: string;
  name: string;
  file: string;
  data: Uint8Array;
  kind: PackKind;
}

export type SampleDecoder = (file: File) => Promise<DecodedSample>;

function freshWork(): SamplesWork {
  return { mode: "drum", kit: newKit(), key: 0, synths: [], synth: null };
}

export class SamplesController {
  readonly store = new Store<SamplesState>({
    ...freshWork(),
    loaded: false,
    busy: null,
    pendingKit: null,
    sheet: false,
    message: null,
  });
  #storage: SamplesStorage;
  #decode: SampleDecoder;
  #debounce: number;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #init: Promise<void> | null = null;

  constructor(
    storage: SamplesStorage = browserSamplesStorage,
    decode: SampleDecoder = decodeSampleFile,
    debounce = 400,
  ) {
    this.#storage = storage;
    this.#decode = decode;
    this.#debounce = debounce;
  }

  get state(): SamplesState {
    return this.store.value;
  }

  /** Read the saved work once. */
  init(): Promise<void> {
    this.#init ??= (async () => {
      try {
        const work = await this.#storage.load();
        if (work && work.kit?.keys?.length === DRUM_KEY_COUNT) {
          const synths = Array.isArray(work.synths) ? work.synths : [];
          const synth = synths.some((s) => s.id === work.synth) ? work.synth : (synths[0]?.id ?? null);
          this.store.set({ ...work, synths, synth });
        }
      } catch {
        // nothing saved, or IndexedDB unavailable: start fresh
      }
      this.store.set({ loaded: true });
    })();
    return this.#init;
  }

  /** Save now what a pending autosave would. Never before the saved work was read: it would be overwritten. */
  async flush(): Promise<void> {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    if (!this.state.loaded) return;
    const { mode, kit, key, synths, synth } = this.state;
    await this.#storage.save({ mode, kit, key, synths, synth });
  }

  #set(patch: Partial<SamplesState>, save = true): void {
    this.store.set(patch);
    if (!save) return;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.flush().catch(() => undefined);
    }, this.#debounce);
  }

  #say(tone: SamplesMessage["tone"], text: string): void {
    this.store.set({ message: { tone, text } });
  }

  dismissMessage(): void {
    this.store.set({ message: null });
  }

  setMode(mode: SamplesMode): void {
    if (mode !== this.state.mode) this.#set({ mode, message: null });
  }

  // -- reading files ---------------------------------------------------------------------------------------------

  async #read(files: File[]): Promise<DecodedSample[]> {
    const out: DecodedSample[] = [];
    const cut: string[] = [];
    const failed: string[] = [];
    for (const [i, f] of files.entries()) {
      this.store.set({
        busy: files.length > 1 ? `reading ${f.name} (${i + 1} of ${files.length})` : `reading ${f.name}`,
      });
      try {
        const d = await this.#decode(f);
        out.push(d);
        if (d.cut) cut.push(d.name);
      } catch (e) {
        failed.push((e as Error)?.message || `${f.name} couldn't be read`);
      }
    }
    this.store.set({ busy: null });
    if (failed.length) this.#say("error", `${failed.join(". ")}.`);
    else if (cut.length) {
      this.#say(
        "warn",
        `${cut.join(", ")}: longer than ${MAX_SOURCE_SECONDS} s, only the first ${MAX_SOURCE_SECONDS} s were kept.`,
      );
    } else this.store.set({ message: null });
    return out;
  }

  #useKit(kit: DrumKit): void {
    this.#set({ mode: "drum", kit, key: Math.max(0, kit.keys.findIndex(Boolean)), pendingKit: null });
    this.#say("info", `Opened the kit "${kit.name}".`);
  }

  /** A drum pack opens as the kit, or waits to be confirmed when the kit has sounds on it. */
  #openKit(d: DecodedSample): boolean {
    try {
      const kit = unpackKit(d.pack!, d.name);
      if (this.state.kit.keys.some(Boolean)) {
        this.store.set({ mode: "drum", pendingKit: kit, message: null });
      } else this.#useKit(kit);
      return true;
    } catch (e) {
      if (!(e instanceof Op1MetaError)) throw e;
      return false;
    }
  }

  #openSynth(d: DecodedSample): SynthSample | null {
    try {
      return unpackSynth(d.pack!, d.name);
    } catch (e) {
      if (!(e instanceof Op1MetaError)) throw e;
      return null;
    }
  }

  /**
   * Open files from the picker: a drum kit opens in drum mode (in place of the kit), synth samples join the synth list,
   * plain sounds go where the page was: on the keys from the first empty one, or into the synth list.
   */
  async open(files: File[]): Promise<void> {
    const mode = this.state.mode;
    const decoded = await this.#read(files);
    const plain: DecodedSample[] = [];
    const synths: SynthSample[] = [];
    for (const d of decoded) {
      if (d.pack && d.pack.op1 !== null) {
        if (this.#openKit(d)) continue;
        const s = this.#openSynth(d);
        if (s) {
          synths.push(s);
          continue;
        }
      }
      plain.push(d);
    }
    if (synths.length) this.#addSynths(synths);
    if (!plain.length) return;
    if (mode !== "drum") {
      this.#addSynths(plain.map((d) => newSynthSample(d.name, d.pcm)));
      return;
    }
    const free = this.state.kit.keys.indexOf(null);
    if (free < 0) this.#say("warn", "Every key has a sound: drop a sound on a key to replace it.");
    else this.#toKeys(free, plain);
  }

  // -- drum kit --------------------------------------------------------------------------------------------------

  #toKeys(index: number, decoded: DecodedSample[]): void {
    const sources = decoded.map((d) => newSource(d.name, d.pcm));
    const kit = assignKeys(this.state.kit, index, sources);
    this.#set({ kit, key: index });
    if (sources.length > DRUM_KEY_COUNT - index) {
      this.#say("warn", `Only ${DRUM_KEY_COUNT - index} of the ${sources.length} sounds fit, from key ${index + 1}.`);
    }
  }

  /** Files dropped on a key: one drum kit opens as the kit, sounds go on that key and the ones after it. */
  async dropOnKey(index: number, files: File[]): Promise<void> {
    const decoded = await this.#read(files);
    if (decoded.length === 1 && decoded[0]!.pack && this.#openKit(decoded[0]!)) return;
    if (decoded.length) this.#toKeys(index, decoded);
  }

  /** One long sound split over the 24 keys as the OP-Z splits an import: a new kit named after it. */
  async split(file: File): Promise<void> {
    const [d] = await this.#read([file]);
    if (!d) return;
    const kit = splitAcrossKeys(newKit(d.name), newSource(d.name, d.pcm));
    this.#set({ mode: "drum", kit, key: 0 });
  }

  /** Replace the kit with the one waiting. */
  acceptPendingKit(): void {
    if (this.state.pendingKit) this.#useKit(this.state.pendingKit);
  }

  dismissPendingKit(): void {
    this.store.set({ pendingKit: null });
  }

  selectKey(index: number): void {
    if (index >= 0 && index < DRUM_KEY_COUNT && index !== this.state.key) this.#set({ key: index });
  }

  get selectedKey(): DrumKey | null {
    return this.state.kit.keys[this.state.key] ?? null;
  }

  /** The source a key plays. */
  sourceOf(key: DrumKey | null): DrumKit["sources"][number] | null {
    return key ? (this.state.kit.sources.find((s) => s.id === key.source) ?? null) : null;
  }

  updateKey(index: number, patch: Partial<Omit<DrumKey, "source">>): void {
    this.#set({ kit: updateKey(this.state.kit, index, patch) });
  }

  /** Move a key to another place, the keys between shifting; the selection follows it. */
  moveKey(from: number, to: number): void {
    if (from === to) return;
    this.#set({ kit: moveKey(this.state.kit, from, to), key: to });
  }

  clearKey(index: number): void {
    this.#set({ kit: clearKey(this.state.kit, index) });
    if (this.state.sheet && index === this.state.key) this.closeSheet();
  }

  renameKit(name: string): void {
    this.#set({ kit: renameKit(this.state.kit, name) });
  }

  newKit(): void {
    this.#set({ kit: newKit(), key: 0, sheet: false, message: null });
  }

  // -- synth samples ---------------------------------------------------------------------------------------------

  /** Samples added at `at` (the end by default), as far as the list goes. */
  #addSynths(samples: SynthSample[], at = this.state.synths.length): void {
    const room = SYNTH_LIST_MAX - this.state.synths.length;
    const kept = samples.slice(0, Math.max(0, room));
    if (kept.length < samples.length) {
      this.#say("warn", `A list holds ${SYNTH_LIST_MAX} synth samples: ${samples.length - kept.length} were left out.`);
    }
    if (!kept.length) return;
    const synths = [...this.state.synths];
    synths.splice(Math.max(0, Math.min(at, synths.length)), 0, ...kept);
    this.#set({ mode: "synth", synths, synth: kept.at(-1)!.id });
  }

  /** Sounds (or synth packs) added to the synth list, at `at` (the end by default). */
  async addSynths(files: File[], at?: number): Promise<void> {
    const decoded = await this.#read(files);
    const samples = decoded.map((d) => (d.pack ? this.#openSynth(d) : null) ?? newSynthSample(d.name, d.pcm));
    if (samples.length) this.#addSynths(samples, at);
  }

  selectSynth(id: string): void {
    if (id !== this.state.synth && this.state.synths.some((s) => s.id === id)) this.#set({ synth: id });
  }

  get selectedSynth(): SynthSample | null {
    return this.state.synths.find((s) => s.id === this.state.synth) ?? null;
  }

  #mapSynth(id: string, fn: (s: SynthSample) => SynthSample): void {
    this.#set({ synths: this.state.synths.map((s) => (s.id === id ? fn(s) : s)) });
  }

  updateSynth(id: string, patch: Partial<SynthSettings & { name: string }>): void {
    this.#mapSynth(id, (s) => updateSynth(s, patch));
  }

  setSynthLoop(id: string, on: boolean): void {
    this.#mapSynth(id, (s) => setSynthLoop(s, on));
  }

  /** Move a sample to another place in the list, the ones between shifting. */
  moveSynth(from: number, to: number): void {
    this.#set({ synths: moveItem(this.state.synths, from, to) });
  }

  removeSynth(id = this.state.synth): void {
    const list = this.state.synths;
    const at = list.findIndex((s) => s.id === id);
    if (at < 0) return;
    const synths = list.filter((s) => s.id !== id);
    const synth = this.state.synth === id ? (synths[Math.min(at, synths.length - 1)]?.id ?? null) : this.state.synth;
    this.#set({ synths, synth, sheet: this.state.sheet && synths.length > 0 && this.state.synth !== id });
  }

  // -- the editor sheet ------------------------------------------------------------------------------------------

  /** Open the editor sheet on a drum key (its index) or a synth sample (its id). */
  openSheet(target: number | string): void {
    if (typeof target === "number") this.#set({ key: target, sheet: true });
    else this.#set({ synth: target, sheet: true });
  }

  closeSheet(): void {
    if (this.state.sheet) this.store.set({ sheet: false });
  }

  /** The editor sheet on the previous (−1) or next (+1) key with a sound, or sample, wrapping around. */
  stepSheet(by: -1 | 1): void {
    const s = this.state;
    if (s.mode === "drum") {
      const filled = s.kit.keys.flatMap((k, i) => (k ? [i] : []));
      if (!filled.length) return;
      const at = filled.indexOf(s.key);
      const next = at < 0 ? filled[0]! : filled[(at + by + filled.length) % filled.length]!;
      this.#set({ key: next });
    } else {
      if (!s.synths.length) return;
      const at = s.synths.findIndex((x) => x.id === s.synth);
      this.#set({ synth: s.synths[(at + by + s.synths.length) % s.synths.length]!.id });
    }
  }

  // -- packs out -------------------------------------------------------------------------------------------------

  #packSynth(s: SynthSample): PackOut {
    const data = packSynth(s);
    return { id: s.id, name: s.name, file: diskSampleName(s.name, data), data, kind: "synth" };
  }

  /** The kit's pack. Null (and a message) when it can't be made. */
  pack(): PackOut | null {
    try {
      if (this.state.mode === "drum") {
        const data = packKit(this.state.kit);
        const name = this.state.kit.name || "kit";
        return { id: "kit", name, file: diskSampleName(name, data), data, kind: "drum" };
      }
      const s = this.selectedSynth;
      if (!s) throw new KitError("there is no synth sample yet");
      return this.#packSynth(s);
    } catch (e) {
      if (!(e instanceof KitError) && !(e instanceof RangeError)) throw e;
      this.#say("error", `Can't make the pack: ${e.message}.`);
      return null;
    }
  }

  /** Every pack of the page's mode: the kit, or each synth sample. Null (and a message) when there is none. */
  packs(): PackOut[] | null {
    if (this.state.mode === "drum") {
      const pack = this.pack();
      return pack ? [pack] : null;
    }
    if (!this.state.synths.length) {
      this.#say("error", "Can't make the packs: there is no synth sample yet.");
      return null;
    }
    return this.state.synths.map((s) => this.#packSynth(s));
  }

  /**
   * Download the kit as an .aif, or every synth sample in one .zip (each file named with its checksum: a changed pack
   * gets a new name, as the OP-Z needs).
   */
  exportPack(): void {
    const packs = this.packs();
    if (!packs) return;
    if (this.state.mode === "drum") {
      const pack = packs[0]!;
      download(pack.data, pack.file, "audio/aiff");
      this.#say(
        "info",
        `Saved ${pack.file}. Copy it into a slot folder of the OP-Z disk (content mode), then eject it.`,
      );
      return;
    }
    const files: Record<string, Uint8Array> = {};
    for (const p of packs) {
      let name = p.file;
      for (let n = 2; files[name]; n++) name = p.file.replace(/\.aif$/, ` ${n}.aif`);
      files[name] = p.data;
    }
    const zip = zipSync(files, { level: 1 });
    const file = `synth samples (${packs.length}).zip`;
    download(zip, file, "application/zip");
    this.#say(
      "info",
      `Saved ${file}: copy each sample into a slot folder of the OP-Z disk (content mode), then eject it.`,
    );
  }
}

export const samples = new SamplesController();
