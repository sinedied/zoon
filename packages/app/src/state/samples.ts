/**
 * The samples page (dev server only): drum kits of 24 keys and a list of up to 40 synth samples, edited in the
 * browser and written out as OP-Z packs. One store, every action here; components render it. The work is autosaved in
 * this browser, every kit apart (up to 20) so only the open one is read. Nothing here talks to the OP-Z: packs leave
 * as downloads or are written to its content-mode disk (`oz-write-sheet`).
 */

import {
  assignKeys,
  clearKey,
  DRUM_KEY_COUNT,
  type DrumKey,
  type DrumKeyPatch,
  type DrumKit,
  detectPitch,
  diskSampleName,
  encodeOpzAiff,
  KitError,
  keyName,
  kitFrames,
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
  type SampleSource,
  SYNTH_LIST_MAX,
  type SynthPatch,
  type SynthSample,
  setSynthLoop,
  sliceOntoKeys,
  splitAcrossKeys,
  trimSilence,
  unpackKit,
  unpackSynth,
  updateKey,
  updateSynth,
} from "@zoon/core";
import { unzipSync, zipSync } from "fflate";
import { type DecodedSample, decodeSampleFile, MAX_SOURCE_SECONDS, stemOf } from "../audio/sample-decode.ts";
import { heardKey } from "../audio/sample-heard.ts";
import { type KeyRenderer, renderDrumKey } from "../audio/sample-render.ts";
import { download } from "../services/files.ts";
import { browserSamplesStorage, type KitEntry, type SamplesStorage, type SamplesWork } from "../services/samples-db.ts";
import { Store } from "./store.ts";

export type SamplesMode = SamplesWork["mode"];

/** The kits this browser keeps. */
export const KIT_LIBRARY_MAX = 20;

export interface SamplesMessage {
  tone: "info" | "warn" | "error";
  text: string;
  /** What its "undo" takes back: a deleted kit, or keys just sliced onto. */
  undo?: "delete" | "slice";
}

export interface SamplesState extends SamplesWork {
  /** The open kit. */
  kit: DrumKit;
  /** The saved work was read back (or there was none). */
  loaded: boolean;
  /** What is being read now ("reading kick.wav"), null when idle. */
  busy: string | null;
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

/** A file to read, and the zip it came out of. */
interface Sourced {
  file: File;
  zip: string | null;
}

type Decoded = DecodedSample & { zip: string | null };

/** What a zip may hold that is read: sounds, not folders, macOS's `__MACOSX` copies or hidden files. */
const SOUND_EXT = /\.(aiff?|aifc|wav|wave|mp3|m4a|aac|flac|ogg|oga|opus|caf|webm)$/i;

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

let counter = 0;
function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `kit-${Date.now().toString(36)}-${(counter++).toString(36)}`;
}

/** A kit as the library lists it. */
export function kitEntry(id: string, kit: DrumKit, changed = Date.now()): KitEntry {
  const keys = kit.keys.filter(Boolean).length;
  return { id, name: kit.name, changed, keys, frames: keys ? kitFrames(kit) : 0 };
}

/** The kits as the menu lists them: the last changed first. */
export function kitsByChange(kits: KitEntry[]): KitEntry[] {
  return [...kits].sort((a, b) => b.changed - a.changed);
}

/** `name`, or `name 2`, `name 3`… when a kit has it already (31 characters at most, as a pack's name). */
function freeName(kits: KitEntry[], name: string): string {
  const taken = new Set(kits.map((e) => e.name));
  const base = name.slice(0, 31);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const next = `${base.slice(0, 31 - ` ${n}`.length)} ${n}`;
    if (!taken.has(next)) return next;
  }
}

/** A file name from what the page calls a thing. */
const fileName = (name: string) => name.replace(/[\\/:*?"<>|]/g, "-").trim() || "sample";

function freshWork(): SamplesWork & { kit: DrumKit } {
  const kitId = newId();
  const kit = newKit();
  return { mode: "drum", kit, kitId, kits: [kitEntry(kitId, kit)], key: 0, synths: [], synth: null };
}

export class SamplesController {
  readonly store = new Store<SamplesState>({
    ...freshWork(),
    loaded: false,
    busy: null,
    sheet: false,
    message: null,
  });
  #storage: SamplesStorage;
  #decode: SampleDecoder;
  #render: KeyRenderer;
  #debounce: number;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #init: Promise<void> | null = null;
  /** The open kit as last stored: it is written again only once it changes. */
  #savedKit: DrumKit | null = null;
  /** The last kit deleted, for undo. */
  #deleted: { entry: KitEntry; kit: DrumKit } | null = null;
  /** The kit as it was before the last slicing, for its "undo". */
  #unsliced: { id: string; kit: DrumKit; key: number } | null = null;

  constructor(
    storage: SamplesStorage = browserSamplesStorage,
    decode: SampleDecoder = decodeSampleFile,
    debounce = 400,
    render: KeyRenderer = renderDrumKey,
  ) {
    this.#storage = storage;
    this.#decode = decode;
    this.#debounce = debounce;
    this.#render = render;
  }

  get state(): SamplesState {
    return this.store.value;
  }

  /** Read the saved work once: the page's state and the open kit. An older save's one kit joins the library. */
  init(): Promise<void> {
    this.#init ??= (async () => {
      try {
        const work = await this.#storage.load();
        if (work) {
          const synths = Array.isArray(work.synths) ? work.synths : [];
          const synth = synths.some((s) => s.id === work.synth) ? (work.synth ?? null) : (synths[0]?.id ?? null);
          let kits = Array.isArray(work.kits) ? work.kits : [];
          let kitId = typeof work.kitId === "string" ? work.kitId : null;
          let kit = kitId ? await this.#storage.loadKit(kitId) : null;
          if (!kit && work.kit?.keys?.length === DRUM_KEY_COUNT) {
            kitId = newId();
            kit = work.kit;
            await this.#storage.saveKit(kitId, kit);
            kits = [...kits, kitEntry(kitId, kit)];
          }
          for (const e of kitsByChange(kits)) {
            if (kit) break;
            kit = await this.#storage.loadKit(e.id);
            if (kit) kitId = e.id;
          }
          if (kit && kitId) {
            this.#savedKit = kit;
            if (!kits.some((e) => e.id === kitId)) kits = [...kits, kitEntry(kitId, kit)];
          } else {
            kitId = newId();
            kit = newKit(freeName(kits, "kit"));
            kits = [...kits, kitEntry(kitId, kit)];
          }
          const key = Number.isInteger(work.key) && work.key! >= 0 && work.key! < DRUM_KEY_COUNT ? work.key! : 0;
          this.store.set({ mode: work.mode === "synth" ? "synth" : "drum", kit, kitId, kits, key, synths, synth });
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
    const { mode, kit, kitId, kits, key, synths, synth } = this.state;
    if (kit !== this.#savedKit) {
      await this.#storage.saveKit(kitId, kit);
      this.#savedKit = kit;
    }
    await this.#storage.save({ mode, kitId, kits, key, synths, synth });
  }

  #set(patch: Partial<SamplesState>, save = true): void {
    // a change to the open kit shows in its library entry at once
    if (patch.kit && patch.kit !== this.state.kit && !patch.kits) {
      const id = this.state.kitId;
      patch = { ...patch, kits: this.state.kits.map((e) => (e.id === id ? kitEntry(id, patch.kit!) : e)) };
    }
    this.store.set(patch);
    if (!save) return;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.flush().catch(() => undefined);
    }, this.#debounce);
  }

  #say(tone: SamplesMessage["tone"], text: string, undo?: SamplesMessage["undo"]): void {
    this.store.set({ message: undo ? { tone, text, undo } : { tone, text } });
  }

  dismissMessage(): void {
    this.store.set({ message: null });
  }

  setMode(mode: SamplesMode): void {
    if (mode !== this.state.mode) this.#set({ mode, message: null });
  }

  // -- reading files ---------------------------------------------------------------------------------------------

  /** Files with each zip's sounds in its place, in name order. A zip that can't be read is said in `problems`. */
  async #unzip(files: File[], problems: string[]): Promise<Sourced[]> {
    const out: Sourced[] = [];
    for (const file of files) {
      if (!/\.zip$/i.test(file.name)) {
        out.push({ file, zip: null });
        continue;
      }
      let entries: Record<string, Uint8Array>;
      try {
        entries = unzipSync(new Uint8Array(await file.arrayBuffer()), {
          filter: (e) =>
            !e.name.endsWith("/") &&
            !e.name.startsWith("__MACOSX/") &&
            !baseName(e.name).startsWith(".") &&
            SOUND_EXT.test(e.name),
        });
      } catch {
        problems.push(`${file.name} isn't a zip this browser can read`);
        continue;
      }
      const names = Object.keys(entries).sort((a, b) => byName(baseName(a), baseName(b)));
      if (!names.length) problems.push(`${file.name} holds no sound`);
      const zip = stemOf(file.name);
      for (const n of names) out.push({ file: new File([entries[n]!.slice()], baseName(n)), zip });
    }
    return out;
  }

  async #read(files: File[]): Promise<Decoded[]> {
    const failed: string[] = [];
    const sourced = await this.#unzip(files, failed);
    const out: Decoded[] = [];
    const cut: string[] = [];
    for (const [i, { file: f, zip }] of sourced.entries()) {
      this.store.set({
        busy: sourced.length > 1 ? `reading ${f.name} (${i + 1} of ${sourced.length})` : `reading ${f.name}`,
      });
      try {
        const d = await this.#decode(f);
        out.push({ ...d, zip });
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

  /** A drum pack as a kit, null when it is another pack. */
  #asKit(d: DecodedSample): DrumKit | null {
    if (!d.pack || d.pack.op1 === null) return null;
    try {
      return unpackKit(d.pack, d.name);
    } catch (e) {
      if (!(e instanceof Op1MetaError)) throw e;
      return null;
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

  /** A zip's sounds as a new kit named after it: one a key, in name order. */
  #zipKit(zip: string, sounds: Decoded[]): DrumKit {
    if (sounds.length > DRUM_KEY_COUNT) {
      this.#say(
        "warn",
        `${zip}: a kit has ${DRUM_KEY_COUNT} keys, ${sounds.length - DRUM_KEY_COUNT} sounds were left out.`,
      );
    }
    const sources = sounds.slice(0, DRUM_KEY_COUNT).map((d) => newSource(d.name, d.pcm));
    return assignKeys(newKit(zip.slice(0, 31)), 0, sources);
  }

  /**
   * Open files from the picker or dropped on the page (a zip as the files in it): drum kits join the library, the
   * first one opening; synth samples join the synth list. Plain sounds go where the page was: in drum mode a zip's
   * make a new kit and the others go on the keys from the first empty one, in synth mode they join the synth list.
   */
  async open(files: File[]): Promise<void> {
    const mode = this.state.mode;
    const decoded = await this.#read(files);
    const kits: DrumKit[] = [];
    const synths: SynthSample[] = [];
    const loose: Decoded[] = [];
    const zipped = new Map<string, Decoded[]>();
    for (const d of decoded) {
      const kit = this.#asKit(d);
      if (kit) {
        kits.push(kit);
        continue;
      }
      if (d.pack && d.pack.op1 !== null) {
        const s = this.#openSynth(d);
        if (s) {
          synths.push(s);
          continue;
        }
      }
      if (mode === "drum" && d.zip !== null) zipped.set(d.zip, [...(zipped.get(d.zip) ?? []), d]);
      else loose.push(d);
    }
    if (synths.length) this.#addSynths(synths);
    for (const [zip, sounds] of zipped) kits.push(this.#zipKit(zip, sounds));
    if (kits.length) await this.#addKits(kits);
    if (!loose.length) return;
    if (mode !== "drum") {
      this.#addSynths(loose.map((d) => newSynthSample(d.name, d.pcm)));
      return;
    }
    const free = this.state.kit.keys.indexOf(null);
    if (free < 0) this.#say("warn", "Every key has a sound: drop a sound on a key to replace it.");
    else this.#toKeys(free, loose);
  }

  // -- the kits in this browser ----------------------------------------------------------------------------------

  /** Kits the library has room for: an empty open kit makes room, it goes when another opens. */
  #room(): number {
    const s = this.state;
    return KIT_LIBRARY_MAX - s.kits.length + (s.kit.keys.some(Boolean) ? 0 : 1);
  }

  #full(): void {
    this.#say("warn", `This browser keeps ${KIT_LIBRARY_MAX} kits: delete one to make room.`);
  }

  /** The open kit is put away before another opens: saved, or dropped when it has no sound. */
  async #leave(): Promise<KitEntry[]> {
    const { kit, kitId, kits } = this.state;
    if (kit.keys.some(Boolean)) {
      await this.flush();
      return this.state.kits;
    }
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    await this.#storage.deleteKit(kitId).catch(() => undefined);
    return kits.filter((e) => e.id !== kitId);
  }

  /** Show a kit: `stored` when it is saved as it is, else the next autosave writes it. */
  #show(kitId: string, kit: DrumKit, kits: KitEntry[], stored: boolean): void {
    this.#savedKit = stored ? kit : null;
    this.#set({ mode: "drum", kit, kitId, kits, key: Math.max(0, kit.keys.findIndex(Boolean)), sheet: false });
  }

  /** Kits added to the library (as far as it goes), the first one opening. */
  async #addKits(list: DrumKit[]): Promise<void> {
    const kept = list.slice(0, Math.max(0, this.#room()));
    if (!kept.length) {
      this.#full();
      return;
    }
    let kits = await this.#leave();
    const ids: string[] = [];
    for (const [i, kit] of kept.entries()) {
      const id = newId();
      await this.#storage.saveKit(id, kit);
      // the first one the newest, so the menu lists them in the order they came
      kits = [...kits, kitEntry(id, kit, Date.now() - i)];
      ids.push(id);
    }
    this.#show(ids[0]!, kept[0]!, kits, true);
    const first = kept[0]!.name;
    if (kept.length < list.length) {
      this.#say(
        "warn",
        `This browser keeps ${KIT_LIBRARY_MAX} kits: ${list.length - kept.length} of the ${list.length} were left out.`,
      );
    } else if (kept.length > 1) this.#say("info", `Added ${kept.length} kits, opened "${first}".`);
    else this.#say("info", `Opened the kit "${first}".`);
  }

  /** A new empty kit, opened. Nothing when the open kit is empty already. */
  async newKit(): Promise<void> {
    if (!this.state.kit.keys.some(Boolean)) return;
    if (this.#room() <= 0) {
      this.#full();
      return;
    }
    const kits = await this.#leave();
    const id = newId();
    const kit = newKit(freeName(kits, "kit"));
    this.#show(id, kit, [...kits, kitEntry(id, kit)], false);
    this.store.set({ message: null });
  }

  /** Open a kit of the library. */
  async openKit(id: string): Promise<void> {
    if (id === this.state.kitId) return;
    const kit = await this.#storage.loadKit(id);
    if (!kit) {
      this.#set({ kits: this.state.kits.filter((e) => e.id !== id) });
      this.#say("error", "That kit is no longer in this browser.");
      return;
    }
    const kits = await this.#leave();
    this.#show(id, kit, kits, true);
    this.store.set({ message: null });
  }

  /** A copy of a kit (the open one by default), opened. */
  async duplicateKit(id = this.state.kitId): Promise<void> {
    const src = id === this.state.kitId ? this.state.kit : await this.#storage.loadKit(id);
    if (!src?.keys.some(Boolean)) return;
    if (this.#room() <= 0) {
      this.#full();
      return;
    }
    const kits = await this.#leave();
    const copyId = newId();
    const copy = renameKit(src, freeName(kits, `${src.name} copy`));
    await this.#storage.saveKit(copyId, copy);
    this.#show(copyId, copy, [...kits, kitEntry(copyId, copy)], true);
    this.store.set({ message: null });
  }

  /** Delete a kit, "undo" in the message puts it back. The open one: the last changed of the others opens. */
  async deleteKit(id: string): Promise<void> {
    const entry = this.state.kits.find((e) => e.id === id);
    if (!entry) return;
    const open = id === this.state.kitId;
    const kit = open ? this.state.kit : await this.#storage.loadKit(id);
    if (open && this.#timer) clearTimeout(this.#timer);
    await this.#storage.deleteKit(id);
    const rest = this.state.kits.filter((e) => e.id !== id);
    this.#deleted = kit?.keys.some(Boolean) ? { entry: kitEntry(id, kit, entry.changed), kit } : null;
    if (open) {
      let shown = false;
      for (const next of kitsByChange(rest)) {
        const nextKit = await this.#storage.loadKit(next.id);
        if (!nextKit) continue;
        this.#show(next.id, nextKit, rest, true);
        shown = true;
        break;
      }
      if (!shown) {
        const freshId = newId();
        const fresh = newKit(freeName(rest, "kit"));
        this.#show(freshId, fresh, [...rest, kitEntry(freshId, fresh)], false);
      }
    } else this.#set({ kits: rest });
    if (this.#deleted) this.#say("info", `Deleted the kit "${entry.name}".`, "delete");
    else this.store.set({ message: null });
  }

  /** Put the last deleted kit back, and open it. */
  async undoDelete(): Promise<void> {
    const d = this.#deleted;
    if (!d) return;
    this.#deleted = null;
    if (this.#room() <= 0) {
      this.#full();
      return;
    }
    await this.#storage.saveKit(d.entry.id, d.kit);
    const kits = await this.#leave();
    this.#show(d.entry.id, d.kit, [...kits, d.entry], true);
    this.store.set({ message: null });
  }

  /** Rename a kit, the open one by default. */
  async renameKit(name: string, id = this.state.kitId): Promise<void> {
    if (id === this.state.kitId) {
      this.#set({ kit: renameKit(this.state.kit, name) });
      return;
    }
    const kit = await this.#storage.loadKit(id);
    if (!kit) return;
    await this.#storage.saveKit(id, renameKit(kit, name));
    this.#set({ kits: this.state.kits.map((e) => (e.id === id ? { ...e, name } : e)) });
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

  /** Files dropped on a key: drum kits join the library, sounds go on that key and the ones after it. */
  async dropOnKey(index: number, files: File[]): Promise<void> {
    const decoded = await this.#read(files);
    const kits: DrumKit[] = [];
    const sounds: Decoded[] = [];
    for (const d of decoded) {
      const kit = this.#asKit(d);
      if (kit) kits.push(kit);
      else sounds.push(d);
    }
    if (kits.length) await this.#addKits(kits);
    if (sounds.length) this.#toKeys(index, sounds);
  }

  /** One long sound split over the 24 keys as the OP-Z splits an import: a new kit named after it. */
  async split(file: File): Promise<void> {
    const [d] = await this.#read([file]);
    if (d) await this.#addKits([splitAcrossKeys(newKit(d.name), newSource(d.name, d.pcm))]);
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

  updateKey(index: number, patch: DrumKeyPatch): void {
    this.#set({ kit: updateKey(this.state.kit, index, patch) });
  }

  /** Move a key to another place, the keys between shifting; the selection follows it. */
  moveKey(from: number, to: number): void {
    if (from === to) return;
    this.#set({ kit: moveKey(this.state.kit, from, to), key: to });
  }

  /** Slices of a sound onto keys from `index` (its points in the sound's frames): the first one selected. */
  slice(src: SampleSource, index: number, points: readonly number[]): void {
    const kit = sliceOntoKeys(this.state.kit, index, src, points);
    this.#unsliced = { id: this.state.kitId, kit: this.state.kit, key: this.state.key };
    this.#set({ kit, key: index });
    this.#say("info", `Sliced "${src.name}" onto ${Math.min(points.length, DRUM_KEY_COUNT - index)} keys.`, "slice");
  }

  /** The keys as they were before the last slicing, in the same kit. */
  undoSlice(): void {
    const u = this.#unsliced;
    this.#unsliced = null;
    if (!u || u.id !== this.state.kitId) return;
    this.#set({ kit: u.kit, key: u.key, message: null });
  }

  /** Start and end moved to where the sound is (−48 dB of its peak), on the editor's key or sample. */
  trimSilence(): void {
    const s = this.state;
    if (s.mode === "drum") {
      const key = this.selectedKey;
      const src = this.sourceOf(key);
      if (!key || !src) return;
      const t = trimSilence(src.pcm, key.start, key.end);
      if (t) this.updateKey(s.key, t);
      else this.#say("warn", "That stretch is silent: nothing to trim to.");
      return;
    }
    const x = this.selectedSynth;
    if (!x) return;
    const t = trimSilence(x.pcm, x.start, x.end);
    if (t) this.updateSynth(x.id, t);
    else this.#say("warn", "That stretch is silent: nothing to trim to.");
  }

  /** The frequency the editor's key or sample plays, null when nothing pitched is found. */
  detectKey(): number | null {
    if (this.state.mode === "drum") {
      const key = this.selectedKey;
      const src = this.sourceOf(key);
      return key && src ? detectPitch(src.pcm, key.start, key.end) : null;
    }
    const x = this.selectedSynth;
    return x ? detectPitch(x.pcm, x.start, x.end) : null;
  }

  clearKey(index: number): void {
    this.#set({ kit: clearKey(this.state.kit, index) });
    if (this.state.sheet && index === this.state.key) this.closeSheet();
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

  updateSynth(id: string, patch: SynthPatch): void {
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

  /** Where the editor goes from the key or sample it shows: the next one with a sound `by` away, or null at an end. */
  #stepTarget(by: -1 | 1): number | string | null {
    const s = this.state;
    if (s.mode === "drum") {
      const filled = s.kit.keys.flatMap((k, i) => (k ? [i] : []));
      const at = filled.indexOf(s.key);
      return (at < 0 ? filled[0] : filled[at + by]) ?? null;
    }
    const at = s.synths.findIndex((x) => x.id === s.synth);
    return (at < 0 ? s.synths[0]?.id : s.synths[at + by]?.id) ?? null;
  }

  /** Whether the editor has a previous (−1) or next (1) key or sample to go to. */
  canStep(by: -1 | 1): boolean {
    return this.#stepTarget(by) !== null;
  }

  /** The editor sheet on the previous (−1) or next (+1) key with a sound, or sample. Nothing past either end. */
  stepSheet(by: -1 | 1): void {
    const next = this.#stepTarget(by);
    if (next === null) return;
    if (typeof next === "number") this.#set({ key: next });
    else this.#set({ synth: next });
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
      this.#say("info", `Saved ${pack.file}.`);
      return;
    }
    const files: Record<string, Uint8Array> = {};
    for (const p of packs) files[freeFile(files, p.file)] = p.data;
    const zip = zipSync(files, { level: 1 });
    const file = `synth samples (${packs.length}).zip`;
    download(zip, file, "application/zip");
    this.#say("info", `Saved ${file}.`);
  }

  /**
   * Download what the editor shows: a synth sample as its pack, a drum key as it plays (its direction, gain and
   * pitch in the sound) in a plain AIFF named after it.
   */
  async exportOne(): Promise<void> {
    const s = this.state;
    if (s.mode === "synth") {
      const x = this.selectedSynth;
      if (!x) return;
      try {
        const p = this.#packSynth(x);
        download(p.data, p.file, "audio/aiff");
        this.#say("info", `Saved ${p.file}.`);
      } catch (e) {
        if (!(e instanceof RangeError)) throw e;
        this.#say("error", `Can't make the pack: ${e.message}.`);
      }
      return;
    }
    const key = this.selectedKey;
    const src = this.sourceOf(key);
    if (!key || !src) return;
    const file = `${fileName(keyName(s.kit, key))}.aif`;
    // its processing first, then what the OP-Z adds: pitch, gain, direction
    const heard = heardKey(src.pcm, key);
    download(encodeOpzAiff(await this.#render(heard.pcm, heard)), file, "audio/aiff");
    this.#say("info", `Saved ${file}.`);
  }

  /** Download every kit in this browser as one .zip of packs. Kits that can't be packed are left out, and said. */
  async exportKits(): Promise<void> {
    await this.flush();
    const files: Record<string, Uint8Array> = {};
    const left: string[] = [];
    this.store.set({ busy: "packing the kits" });
    try {
      for (const e of kitsByChange(this.state.kits)) {
        const kit = e.id === this.state.kitId ? this.state.kit : await this.#storage.loadKit(e.id);
        if (!kit) continue;
        try {
          const data = packKit(kit);
          files[freeFile(files, diskSampleName(kit.name || "kit", data))] = data;
        } catch (err) {
          if (!(err instanceof KitError) && !(err instanceof RangeError)) throw err;
          left.push(`"${kit.name}"`);
        }
      }
    } finally {
      this.store.set({ busy: null });
    }
    const n = Object.keys(files).length;
    if (!n) {
      this.#say("error", "Can't make the zip: no kit has a sound yet.");
      return;
    }
    const file = `kits (${n}).zip`;
    download(zipSync(files, { level: 1 }), file, "application/zip");
    if (left.length) this.#say("warn", `Saved ${file}. Left out (no sound, or over 12 s): ${left.join(", ")}.`);
    else this.#say("info", `Saved ${file}.`);
  }
}

/** `file`, or `file 2.aif`… when the zip has it already. */
function freeFile(files: Record<string, Uint8Array>, file: string): string {
  let name = file;
  for (let n = 2; files[name]; n++) name = file.replace(/\.aif$/, ` ${n}.aif`);
  return name;
}

export const samples = new SamplesController();
