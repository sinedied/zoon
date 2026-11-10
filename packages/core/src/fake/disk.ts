/**
 * The fake OP-Z's content-mode disk ("OP-Z Disk"), in memory, behind the same structural `DiskDir` interface as a
 * real picked folder. `new FakeDisk(fake)` puts the fake into content mode and builds the disk content mode shows:
 * `projects/`, `config/`, `bounces/`, `rejected/` and the slot view `samplepacks/1-kick/01/ … 8-chord/10/` (one pack
 * per slot folder, a pack already shown elsewhere as a 0-byte `~name.aif`). `eject()` imports it back like the OP-Z
 * does when the disk is ejected: projects and config files replaced (a config file only if the device has one, except
 * userPresets.dat), each slot folder's file put in that slot (a new file becomes a user sample, flag 2, id = crc32 of
 * `samplepacks/user/<name>`), then user samples in no slot are deleted, and the OP-Z restarts in normal mode.
 */

import { bytesEqual, utf8 } from "../bytes.ts";
import { crc32 } from "../crc32.ts";
import type { DiskDir, DiskEntry, DiskFile, DiskFileData, DiskWritable } from "../disk.ts";
import { emptyProjectLike, projectPath } from "../formats/project.ts";
import { type DevicePlug, getCell, isUserSample } from "../formats/settings.ts";
import { USER_PRESETS } from "../formats/userpresets.ts";
import { SAMPLE_FOLDER_TRACKS, sampleSlotFolder, sampleTrackFolder } from "../trackrules.ts";
import { PROJECT_COUNT, SLOTS_PER_TRACK } from "../tracks.ts";
import { demoState } from "./demo.ts";
import { FakeOpz, type FakeState } from "./opz.ts";

export type FakeDiskFault =
  /** The next write of `path` stores different bytes (a bad read-back). */
  | { kind: "corrupt-write"; path: string; times?: number }
  /** The next write of `path` fails. */
  | { kind: "fail-write"; path: string; times?: number };

export interface EjectReport {
  /** Projects whose file changed. */
  projects: number[];
  /** Config files that changed (`config/…`). */
  config: string[];
  /** Slots that changed. */
  slots: { track: number; slot: number; before: number | null; after: number | null }[];
  /** User samples made from files found on the disk. */
  newSamples: { id: number; path: string }[];
  /** Sample files the content-mode cleanup deleted (user samples in no slot). */
  removedSamples: string[];
}

interface Store {
  files: Map<string, Uint8Array>;
  dirs: Set<string>;
  faults: FakeDiskFault[];
  ejected: boolean;
}

function domError(name: string, message: string): Error {
  return Object.assign(new Error(message), { name });
}

function base(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function parent(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

function takeFault(store: Store, kind: FakeDiskFault["kind"], path: string): boolean {
  const i = store.faults.findIndex((f) => f.kind === kind && f.path === path);
  if (i < 0) return false;
  const f = store.faults[i];
  const left = (f.times ?? 1) - 1;
  if (left <= 0) store.faults.splice(i, 1);
  else f.times = left;
  return true;
}

class FakeDiskFile implements DiskFile {
  readonly kind = "file";
  readonly name: string;
  private readonly store: Store;
  private readonly path: string;

  constructor(store: Store, path: string) {
    this.store = store;
    this.path = path;
    this.name = base(path);
  }

  private check(): Uint8Array {
    if (this.store.ejected) throw domError("NotReadableError", "the OP-Z disk was ejected");
    const data = this.store.files.get(this.path);
    if (data === undefined) throw domError("NotFoundError", `${this.path} is gone`);
    return data;
  }

  async getFile(): Promise<DiskFileData> {
    const data = this.check().slice();
    return { size: data.length, arrayBuffer: async () => data.slice().buffer };
  }

  async createWritable(options: { keepExistingData?: boolean } = {}): Promise<DiskWritable> {
    const store = this.store;
    const path = this.path;
    let buffer = options.keepExistingData ? this.check().slice() : new Uint8Array(0);
    let done = false;
    return {
      write: async (data: Uint8Array) => {
        if (done) throw domError("InvalidStateError", "the stream is closed");
        if (takeFault(store, "fail-write", path)) throw domError("NotReadableError", `writing ${path} failed`);
        buffer = data.slice();
      },
      close: async () => {
        if (done) return;
        done = true;
        if (store.ejected) throw domError("NotReadableError", "the OP-Z disk was ejected");
        const out = buffer.slice();
        if (takeFault(store, "corrupt-write", path) && out.length) out[out.length >> 1] ^= 0x01;
        store.files.set(path, out);
      },
      abort: async () => {
        done = true;
      },
    };
  }
}

class FakeDiskDir implements DiskDir {
  readonly kind = "directory";
  readonly name: string;
  protected readonly store: Store;
  protected readonly path: string;

  constructor(store: Store, path: string, name: string) {
    this.store = store;
    this.path = path;
    this.name = name;
  }

  private child(name: string): string {
    if (!name || name.includes("/") || name === "." || name === "..") throw domError("TypeError", `bad name ${name}`);
    return this.path ? `${this.path}/${name}` : name;
  }

  private alive(): void {
    if (this.store.ejected) throw domError("NotReadableError", "the OP-Z disk was ejected");
  }

  async getDirectoryHandle(name: string, options: { create?: boolean } = {}): Promise<DiskDir> {
    this.alive();
    const path = this.child(name);
    if (this.store.files.has(path)) throw domError("TypeMismatchError", `${path} is a file`);
    if (!this.store.dirs.has(path)) {
      if (!options.create) throw domError("NotFoundError", `${path} not found`);
      this.store.dirs.add(path);
    }
    return new FakeDiskDir(this.store, path, name);
  }

  async getFileHandle(name: string, options: { create?: boolean } = {}): Promise<DiskFile> {
    this.alive();
    const path = this.child(name);
    if (this.store.dirs.has(path)) throw domError("TypeMismatchError", `${path} is a folder`);
    if (!this.store.files.has(path)) {
      if (!options.create) throw domError("NotFoundError", `${path} not found`);
      this.store.files.set(path, new Uint8Array(0));
    }
    return new FakeDiskFile(this.store, path);
  }

  async removeEntry(name: string, options: { recursive?: boolean } = {}): Promise<void> {
    this.alive();
    const path = this.child(name);
    if (this.store.files.delete(path)) return;
    if (!this.store.dirs.has(path)) throw domError("NotFoundError", `${path} not found`);
    const inside = (p: string) => p.startsWith(`${path}/`);
    const nonEmpty = [...this.store.files.keys()].some(inside) || [...this.store.dirs].some(inside);
    if (nonEmpty && !options.recursive) throw domError("InvalidModificationError", `${path} is not empty`);
    for (const p of [...this.store.files.keys()]) if (inside(p)) this.store.files.delete(p);
    for (const p of [...this.store.dirs]) if (inside(p)) this.store.dirs.delete(p);
    this.store.dirs.delete(path);
  }

  private children(): DiskEntry[] {
    this.alive();
    const out: DiskEntry[] = [];
    for (const d of this.store.dirs) if (parent(d) === this.path) out.push({ kind: "directory", name: base(d) });
    for (const f of this.store.files.keys()) if (parent(f) === this.path) out.push({ kind: "file", name: base(f) });
    return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  async *values(): AsyncGenerator<DiskEntry> {
    for (const e of this.children()) yield e;
  }

  async *entries(): AsyncGenerator<[string, DiskEntry]> {
    for (const e of this.children()) yield [e.name, e];
  }
}

/** What content mode shows for this device state. */
function contentView(fake: FakeOpz): { files: Map<string, Uint8Array>; dirs: Set<string> } {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set(["projects", "config", "bounces", "rejected", "samplepacks"]);
  for (let n = 1; n <= PROJECT_COUNT; n++) files.set(projectPath(n), fake.project(n).slice());
  for (const [path, data] of fake.files) {
    if (/^config\/[^/]+\.(json|dat)$/.test(path)) files.set(path, data.slice());
  }
  const slots = fake.slotMap();
  const plugs = new Map(fake.plugs().plugs.map((p) => [p.id, p] as const));
  const shown = new Set<string>();
  for (let t = 0; t < SAMPLE_FOLDER_TRACKS; t++) {
    dirs.add(`samplepacks/${sampleTrackFolder(t)}`);
    for (let s = 1; s <= SLOTS_PER_TRACK; s++) {
      const folder = sampleSlotFolder(t, s);
      dirs.add(folder);
      const id = getCell(slots, t, s);
      const plug = id === null ? undefined : plugs.get(id);
      if (!plug?.samples) continue;
      const name = base(plug.samples);
      if (shown.has(plug.samples)) files.set(`${folder}/~${name}`, new Uint8Array(0));
      else files.set(`${folder}/${name}`, (fake.files.get(plug.samples) ?? new Uint8Array(0)).slice());
      shown.add(plug.samples);
    }
  }
  return { files, dirs };
}

export class FakeDisk extends FakeDiskDir {
  /** The OP-Z this disk belongs to. */
  readonly fake: FakeOpz;

  /** Puts `source` (a FakeOpz, or a new one from a state; default the demo state) into content mode. */
  constructor(source?: FakeOpz | FakeState, options: { name?: string } = {}) {
    const fake = source instanceof FakeOpz ? source : new FakeOpz(source ?? demoState());
    const view = contentView(fake);
    super({ files: view.files, dirs: view.dirs, faults: [], ejected: false }, "", options.name ?? "OP-Z");
    this.fake = fake;
    fake.enterContentMode();
  }

  /** Every file on the disk by path (live). */
  get files(): Map<string, Uint8Array> {
    return this.store.files;
  }

  get ejected(): boolean {
    return this.store.ejected;
  }

  inject(fault: FakeDiskFault): void {
    this.store.faults.push(fault);
  }

  /** Eject: the OP-Z imports the disk, cleans up user samples in no slot and restarts in normal mode. */
  eject(): EjectReport {
    if (this.store.ejected) throw new Error("the disk was already ejected");
    this.store.ejected = true;
    const fake = this.fake;
    const files = this.store.files;
    const report: EjectReport = { projects: [], config: [], slots: [], newSamples: [], removedSamples: [] };

    for (let n = 1; n <= PROJECT_COUNT; n++) {
      const data = files.get(projectPath(n)) ?? emptyProjectLike();
      if (!bytesEqual(data, fake.project(n))) {
        fake.files.set(projectPath(n), data.slice());
        report.projects.push(n);
      }
    }
    for (const [path, data] of files) {
      if (!/^config\/[^/]+\.(json|dat)$/.test(path)) continue;
      const current = fake.files.get(path);
      // Only a file the device already has is taken (userPresets.dat always): others go to rejected/.
      if (current === undefined && path !== USER_PRESETS) continue;
      if (current === undefined || !bytesEqual(current, data)) {
        fake.files.set(path, data.slice());
        report.config.push(path);
      }
    }

    const plugs = fake.plugs();
    let slots = fake.slotMap();
    const byPath = new Map(plugs.plugs.map((p) => [p.samples, p] as const));
    const byName = (name: string): DevicePlug | undefined =>
      byPath.get(`samplepacks/user/${name}`) ??
      plugs.plugs.find((p) => p.samples && !isUserSample(p) && base(p.samples) === name);
    for (let t = 0; t < SAMPLE_FOLDER_TRACKS; t++) {
      for (let s = 1; s <= SLOTS_PER_TRACK; s++) {
        const folder = sampleSlotFolder(t, s);
        const names = [...files.keys()]
          .filter((p) => parent(p) === folder)
          .map(base)
          .sort();
        const real = names.filter(
          (n) => !n.startsWith("~") && !n.startsWith(".") && files.get(`${folder}/${n}`)!.length,
        );
        const dup = names.find((n) => n.startsWith("~"));
        const before = getCell(slots, t, s);
        const beforePlug = before === null ? undefined : plugs.plugs.find((p) => p.id === before);
        let after: number | null = before;
        if (real.length) {
          const name = real[0];
          const data = files.get(`${folder}/${name}`)!;
          const known = byName(name);
          if (known) {
            after = known.id;
            if (isUserSample(known) && !bytesEqual(fake.files.get(known.samples) ?? new Uint8Array(0), data)) {
              fake.files.set(known.samples, data.slice());
            }
          } else {
            const path = `samplepacks/user/${name}`;
            const plug: DevicePlug = {
              id: crc32(utf8(path)),
              engine: t < 4 ? "engines/sampleplayergain.engine" : "engines/synthsampler.engine",
              samples: path,
              flags: 2,
              version: 1,
            };
            plugs.plugs = plugs.plugs.filter((p) => p.id !== plug.id);
            plugs.plugs.push(plug);
            byPath.set(path, plug);
            fake.files.set(path, data.slice());
            report.newSamples.push({ id: plug.id, path });
            after = plug.id;
          }
        } else if (dup !== undefined) {
          after = byName(dup.slice(1))?.id ?? null;
        } else if (beforePlug?.samples) {
          after = null;
        }
        if (after !== before) {
          slots = setSlot(slots, t, s, after);
          report.slots.push({ track: t, slot: s, before, after });
        }
      }
    }
    fake.writeSettings(plugs, slots);
    report.removedSamples = fake.leaveContentMode();
    return report;
  }
}

function setSlot(
  map: ReturnType<FakeOpz["slotMap"]>,
  track: number,
  slot: number,
  id: number | null,
): ReturnType<FakeOpz["slotMap"]> {
  const doc = structuredClone(map);
  let t = doc.tracks.find((x) => x.index === track);
  if (t === undefined) {
    t = { index: track, packs: [] };
    doc.tracks.push(t);
    doc.tracks.sort((a, b) => a.index - b.index);
  }
  t.packs = t.packs.filter((p) => p.slot !== slot);
  if (id !== null) t.packs.push({ id, slot });
  t.packs.sort((a, b) => a.slot - b.slot);
  return doc;
}
