/**
 * The OP-Z's settings files: `settings/slotConfiguration.json` (which plug sits in each of the 10 slots of tracks
 * 0–11) and `settings/plugs.json` (registered engines and plugs). Parsing keeps unknown keys so a file written back
 * loses nothing; serialising is plain `JSON.stringify`.
 */

import { fromUtf8 } from "../bytes.ts";
import {
  type EngineManifest,
  isSamplePlugId,
  PLUG_IDS,
  TE_ENGINE_NAMES,
  TE_SLOTS,
  TE_UNRELEASED_SLOTS,
  ZOON_RANGE_SLOTS,
} from "../engine/index.ts";
import { OpzFormatError } from "../errors.ts";
import { deviceJson } from "../json.ts";
import { tePack, teSound } from "../tesounds.ts";
import { SLOTS_PER_TRACK, TRACKS } from "../tracks.ts";

export interface SlotPack {
  id: number;
  /** 1–10 (black keys 1…0). */
  slot: number;
}

export interface SlotTrack {
  /** Zero-based track index (0 kick … 11 master). */
  index: number;
  packs: SlotPack[];
}

export interface SlotMap {
  tracks: SlotTrack[];
}

export interface DeviceEngine {
  path: string;
  memoryslot: number;
  version: number;
}

export interface DevicePlug {
  id: number;
  engine: string;
  samples: string;
  flags: number;
  version: number;
}

export interface PlugsFile {
  engines: DeviceEngine[];
  plugs: DevicePlug[];
}

export type CellOrigin = "te" | "user-sample" | "zoon" | "other" | "empty";

export interface SlotCell {
  track: number;
  /** 1–10. */
  slot: number;
  plugId: number | null;
  plug: DevicePlug | null;
  name: string;
  origin: CellOrigin;
}

export interface SlotChange {
  track: number;
  slot: number;
  before: number | null;
  after: number | null;
}

/** Looks up a zoon engine by plug id (the app's catalog), for names. */
export type CatalogLookup = (plugId: number) => EngineManifest | undefined;

/** Plug flag of the user's own samples (made on the OP-Z, by TE's app or in content mode). */
export const USER_SAMPLE_FLAG = 0x02;
/** teenage engineering's plug ids stay below this. */
export const TE_PLUG_LIMIT = 200;
/** Tracks with slots: 0 kick … 11 master. */
export const SLOT_TRACKS = 12;
/** teenage engineering's engine names: never ours to write, replace or reuse. */
export const TE_ENGINES: ReadonlySet<string> = new Set(TE_ENGINE_NAMES);

export const SLOT_CONFIGURATION = "settings/slotConfiguration.json";
export const PLUGS = "settings/plugs.json";

function isInt(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseJson(data: Uint8Array | string, what: string): unknown {
  try {
    return JSON.parse(typeof data === "string" ? data : fromUtf8(data));
  } catch (e) {
    throw new OpzFormatError(`${what} is not valid JSON.`, { cause: e });
  }
}

export function parseSlotMap(data: Uint8Array | string): SlotMap {
  const doc = parseJson(data, "The slot layout (slotConfiguration.json)");
  const bad = (why: string) =>
    new OpzFormatError(`The slot layout (slotConfiguration.json) is not as expected: ${why}.`);
  if (!isObject(doc) || !Array.isArray(doc.tracks)) throw bad("no track list");
  for (const t of doc.tracks as unknown[]) {
    if (!isObject(t) || !isInt(t.index) || !Array.isArray(t.packs)) throw bad("a track entry is malformed");
    for (const p of t.packs as unknown[]) {
      if (!isObject(p) || !isInt(p.id) || !isInt(p.slot)) throw bad(`a slot on track ${t.index} is malformed`);
    }
  }
  return doc as unknown as SlotMap;
}

export function parsePlugs(data: Uint8Array | string): PlugsFile {
  const doc = parseJson(data, "The plug list (plugs.json)");
  const bad = (why: string) => new OpzFormatError(`The plug list (plugs.json) is not as expected: ${why}.`);
  if (!isObject(doc)) throw bad("not an object");
  const engines = doc.engines ?? [];
  const plugs = doc.plugs ?? [];
  if (!Array.isArray(engines) || !Array.isArray(plugs)) throw bad("no engine or plug list");
  for (const e of engines as unknown[]) {
    if (!isObject(e) || typeof e.path !== "string" || !isInt(e.memoryslot) || !isInt(e.version)) {
      throw bad("an engine entry is malformed");
    }
  }
  for (const p of plugs as unknown[]) {
    if (!isObject(p) || !isInt(p.id) || typeof p.engine !== "string") throw bad("a plug entry is malformed");
    if (p.samples !== undefined && typeof p.samples !== "string") throw bad(`plug ${p.id} has a malformed sample path`);
    if (!isInt(p.flags ?? 0) || !isInt(p.version ?? 0)) throw bad(`plug ${p.id} has malformed flags or version`);
  }
  const out = doc as unknown as PlugsFile;
  out.engines = engines as DeviceEngine[];
  out.plugs = (plugs as DevicePlug[]).map((p) => ({
    ...p,
    samples: p.samples ?? "",
    flags: p.flags ?? 0,
    version: p.version ?? 0,
  }));
  return out;
}

export function serializeSlotMap(map: SlotMap): Uint8Array {
  return deviceJson(map);
}

export function serializePlugs(plugs: PlugsFile): Uint8Array {
  return deviceJson(plugs);
}

/** File name without folder and extension: `engines/analoga.engine` → `analoga`. */
export function fileStem(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

export function isUserSample(plug: DevicePlug | null | undefined): boolean {
  return plug != null && (plug.flags & USER_SAMPLE_FLAG) !== 0;
}

export function isZoonPlugId(id: number): boolean {
  return id >= PLUG_IDS.first && id <= PLUG_IDS.last;
}

/** A sample plug zoon added (`Opz.installEngineSamples`): a sample-plug id naming a pack, not a user sample. */
export function isZoonSamplePlug(plug: DevicePlug | null | undefined): boolean {
  return plug != null && isSamplePlugId(plug.id) && plug.samples !== "" && !isUserSample(plug);
}

export function plugOrigin(id: number | null, plug: DevicePlug | null | undefined): CellOrigin {
  if (id === null) return "empty";
  if (isUserSample(plug)) return "user-sample";
  if (isZoonPlugId(id)) return "zoon";
  if (id < TE_PLUG_LIMIT) return "te";
  return "other";
}

/**
 * What to call a plug: the catalog's name for ours, a sample plug's engine and pack ("vador hello-1a2b3c"), else TE's
 * name for its pack or engine, else its sample file or the engine file's name.
 */
export function plugName(id: number, plug: DevicePlug | null | undefined, catalog?: CatalogLookup): string {
  const manifest = catalog?.(id);
  if (manifest) return manifest.plug.name || manifest.name;
  if (plug && isZoonSamplePlug(plug)) return `${fileStem(plug.engine)} ${fileStem(plug.samples)}`;
  if (plug?.samples) return tePack(plug.samples)?.name ?? fileStem(plug.samples);
  if (plug) {
    const te = teSound(plug.engine);
    return te && te.kind !== "drum" ? te.name : fileStem(plug.engine);
  }
  return `plug ${id}`;
}

export function findPlug(plugs: PlugsFile, id: number): DevicePlug | undefined {
  return plugs.plugs.find((p) => p.id === id);
}

/** The plug id in a cell, or null. */
export function getCell(map: SlotMap, track: number, slot: number): number | null {
  const t = map.tracks.find((x) => x.index === track);
  return t?.packs.find((p) => p.slot === slot)?.id ?? null;
}

/** "track:slot" → plug id for every filled slot. */
export function slotCells(map: SlotMap): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of map.tracks) for (const p of t.packs) out.set(`${t.index}:${p.slot}`, p.id);
  return out;
}

/** Same plugs in the same cells (order and empty tracks don't matter). */
export function sameSlots(a: SlotMap, b: SlotMap): boolean {
  const x = slotCells(a);
  const y = slotCells(b);
  return x.size === y.size && [...x].every(([k, v]) => y.get(k) === v);
}

/** A copy of the slot map with `plugId` in the cell (null empties it). */
export function setCell(map: SlotMap, track: number, slot: number, plugId: number | null): SlotMap {
  if (!isInt(track) || track < 0 || track >= SLOT_TRACKS) throw new RangeError("track must be 0..11");
  if (!isInt(slot) || slot < 1 || slot > SLOTS_PER_TRACK) throw new RangeError("slot must be 1..10");
  const doc = structuredClone(map);
  let t = doc.tracks.find((x) => x.index === track);
  if (t === undefined) {
    if (plugId === null) return doc;
    t = { index: track, packs: [] };
    doc.tracks.push(t);
    doc.tracks.sort((a, b) => a.index - b.index);
  }
  t.packs = t.packs.filter((p) => p.slot !== slot);
  if (plugId !== null) t.packs.push({ id: plugId, slot });
  t.packs.sort((a, b) => a.slot - b.slot);
  return doc;
}

/** Cells that differ, in track then slot order. */
export function diffSlotMaps(a: SlotMap, b: SlotMap): SlotChange[] {
  const x = slotCells(a);
  const y = slotCells(b);
  const keys = [...new Set([...x.keys(), ...y.keys()])].filter((k) => x.get(k) !== y.get(k));
  return keys
    .map((k) => {
      const [track, slot] = k.split(":").map(Number);
      return { track, slot, before: x.get(k) ?? null, after: y.get(k) ?? null };
    })
    .sort((p, q) => p.track - q.track || p.slot - q.slot);
}

/** Every cell a plug sits in. */
export function assignments(map: SlotMap, plugId: number): { track: number; slot: number }[] {
  const out: { track: number; slot: number }[] = [];
  for (const t of map.tracks) for (const p of t.packs) if (p.id === plugId) out.push({ track: t.index, slot: p.slot });
  return out.sort((a, b) => a.track - b.track || a.slot - b.slot);
}

export function slotCell(
  map: SlotMap,
  plugs: PlugsFile,
  track: number,
  slot: number,
  catalog?: CatalogLookup,
): SlotCell {
  const plugId = getCell(map, track, slot);
  const plug = plugId === null ? null : (findPlug(plugs, plugId) ?? null);
  return {
    track,
    slot,
    plugId,
    plug,
    name: plugId === null ? "" : plugName(plugId, plug, catalog),
    origin: plugOrigin(plugId, plug),
  };
}

/** Tracks 0–11, each with its 10 cells (slot 1 first). */
export function slotGrid(map: SlotMap, plugs: PlugsFile, catalog?: CatalogLookup): SlotCell[][] {
  return TRACKS.filter((t) => t.slots).map((t) =>
    Array.from({ length: SLOTS_PER_TRACK }, (_, i) => slotCell(map, plugs, t.index, i + 1, catalog)),
  );
}

/** The user's own samples (flag 2) that sit in no slot: content mode deletes them. */
export function unassignedUserSamples(map: SlotMap, plugs: PlugsFile): DevicePlug[] {
  const used = new Set(slotCells(map).values());
  return plugs.plugs.filter((p) => isUserSample(p) && !used.has(p.id));
}

/** `engines/supasaw.engine` → `supasaw`. */
function engineStem(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.engine$/, "");
}

/** Whether `path` registered in `slot` is teenage engineering's: a shipped or unreleased engine in its own slot. */
function isTeEngineIn(slot: number, path: string): boolean {
  const name = engineStem(path);
  return TE_SLOTS[slot] === name || TE_UNRELEASED_SLOTS[slot] === name;
}

/**
 * The engines on the OP-Z that are neither TE's (its own engine in TE's memory slot, shipped or unreleased) nor zoon's
 * (played only by plugs in zoon's id range, in one of zoon's memory slots): another tool's, or anything misplaced. zoon can't read an engine back to check its size,
 * so such an engine may overwrite a zoon engine's memory, or zoon one of its.
 */
export function unknownEngines(plugs: PlugsFile): DeviceEngine[] {
  return plugs.engines.filter((e) => {
    const name = engineStem(e.path);
    if (isTeEngineIn(e.memoryslot, e.path)) return false;
    const users = plugs.plugs.filter((p) => p.engine === e.path);
    const zoon =
      ZOON_RANGE_SLOTS.has(e.memoryslot) &&
      !Object.values(TE_SLOTS).includes(name) &&
      users.length > 0 &&
      users.every((p) => isZoonPlugId(p.id) && !isUserSample(p));
    return !zoon;
  });
}

/**
 * The other engine registered in `slot` that `path` would overwrite or be overwritten by, or undefined. Engines load at
 * boot in the order of their paths and the later one keeps the window [code], so a TE unreleased engine in its own slot
 * whose path sorts before `path` is no clash: `path` loads after it, and its plug sits in no slot.
 */
export function slotClash(plugs: PlugsFile, slot: number, path: string): DeviceEngine | undefined {
  return plugs.engines.find(
    (e) =>
      e.memoryslot === slot && e.path !== path && !(TE_UNRELEASED_SLOTS[slot] === engineStem(e.path) && e.path < path),
  );
}

/** Why nothing may be written to an OP-Z with unknown engines (null: nothing in the way). Backups are still fine. */
export function unknownEnginesProblem(plugs: PlugsFile): string | null {
  const unknown = unknownEngines(plugs).map((e) => engineStem(e.path));
  if (unknown.length === 0) return null;
  const names =
    unknown.length > 3 ? `${unknown.slice(0, 3).join(", ")} and ${unknown.length - 3} more` : unknown.join(", ");
  return (
    `This OP-Z has engines zoon doesn't know (${names}), from another tool. Their memory slots can clash ` +
    "with zoon's and leave it unusable, so zoon won't change this OP-Z. Back it up, then factory reset it before " +
    "using zoon."
  );
}

export function trackLabel(index: number): string {
  return TRACKS[index]?.label ?? `track ${index}`;
}

export interface SlotMapCheckOptions {
  /** Sample-pack paths known to be on the OP-Z; without it, packs named by plugs outside zoon's range are trusted. */
  knownPacks?: ReadonlySet<string>;
  /** User samples the user chose to replace in their last slot, after being warned: they may end in no slot. */
  release?: ReadonlySet<number>;
}

/** One track's cells as a comparable key ("slot:id,…"), over every entry with that index. */
function trackCells(map: SlotMap, index: unknown): string {
  return map.tracks
    .filter((t) => t.index === index)
    .flatMap((t) => t.packs.map((p) => `${p.slot}:${p.id}`))
    .sort()
    .join();
}

/**
 * Why `next` must not be written over `current` (empty: safe). Checks: well-formed tracks and slots; every plug
 * placed by this change installed; no user sample (flag 2) placed in `current` left in no slot (content mode would
 * delete it) unless `release` lists it; a plug with a sample pack only if that pack is known; no two engines in one
 * memory slot among the plugs that change.
 */
export function slotMapProblems(
  next: SlotMap,
  plugs: PlugsFile,
  current: SlotMap,
  options: SlotMapCheckOptions = {},
): string[] {
  const problems: string[] = [];
  const installed = new Map(plugs.plugs.map((p) => [p.id, p] as const));
  const seenTracks = new Set<number>();
  for (const t of next.tracks) {
    if (!isInt(t.index) || t.index < 0 || t.index >= SLOT_TRACKS) {
      // The OP-Z's own map lists the control tracks (perform, module, lights, motion): kept as they are, they are fine.
      if (trackCells(next, t.index) !== trackCells(current, t.index)) {
        problems.push(`Track ${t.index} has no slots.`);
      }
      continue;
    }
    if (seenTracks.has(t.index)) problems.push(`The ${trackLabel(t.index)} track is listed twice.`);
    seenTracks.add(t.index);
    const used = new Set<number>();
    for (const p of t.packs) {
      const where = `${trackLabel(t.index)} slot ${p.slot}`;
      if (!isInt(p.slot) || p.slot < 1 || p.slot > SLOTS_PER_TRACK) problems.push(`${where}: slots are 1 to 10.`);
      else if (used.has(p.slot)) problems.push(`${where} holds two plugs.`);
      used.add(p.slot);
      const plug = installed.get(p.id);
      if (plug === undefined) {
        // a cell the OP-Z already holds like this is not this write's doing
        if (getCell(current, t.index, p.slot) !== p.id) problems.push(`${where}: plug ${p.id} is not on the OP-Z.`);
        continue;
      }
      if (plug.samples && !isUserSample(plug)) {
        const unknown = options.knownPacks
          ? !options.knownPacks.has(plug.samples)
          : isZoonPlugId(plug.id) && !isZoonSamplePlug(plug);
        if (unknown) {
          problems.push(`${where}: plug ${p.id} names a sample pack that is not on the OP-Z (${plug.samples}).`);
        }
      }
    }
  }
  const after = new Set(slotCells(next).values());
  for (const id of new Set(slotCells(current).values())) {
    const plug = installed.get(id);
    if (plug && isUserSample(plug) && !after.has(id) && !options.release?.has(id)) {
      problems.push(
        `Your sample "${fileStem(plug.samples)}" would be left without a slot, and the OP-Z deletes such samples ` +
          "the next time it goes into content mode. Keep it in a slot.",
      );
    }
  }
  const changed = new Set(
    diffSlotMaps(current, next)
      .map((c) => c.after)
      .filter((id): id is number => id !== null),
  );
  for (const id of changed) {
    const plug = installed.get(id);
    if (!plug) continue;
    const engine = plugs.engines.find((e) => e.path === plug.engine);
    if (!engine) continue;
    const clash = slotClash(plugs, engine.memoryslot, engine.path);
    if (clash) {
      problems.push(
        `Plug ${id} uses ${engine.path}, which shares memory slot ${engine.memoryslot} with ${clash.path}: ` +
          "one would overwrite the other.",
      );
    }
  }
  return problems;
}
