/**
 * The engine check and the cleanup plan, from files read off the unit in update mode (pure: no device here).
 *
 * Every engine file in system/content/engines/, user/engines/ and user/inbox/engines/, and every engine and plug in
 * the two registries (system/content/settings/plugs.json, which a factory reset copies to user/, and
 * user/settings/plugs.json, which the OS reads at every start), is official (an official file name: official.ts, or one
 * of TE's unreleased engines, registered in its own slot only), zoon's (the catalog, or registered in zoon's memory
 * slots with only zoon plugs) or unofficial. The cleanup removes the
 * unofficial ones: their engines and plugs from each registry (the unit's own file, entries cut out of its bytes, so
 * the rest stays byte for byte), then their files.
 */

import { bytesEqual, fromUtf8, utf8 } from "../bytes.ts";
import { TE_SLOTS, TE_UNRELEASED_SLOTS, ZOON_SLOTS } from "../engine/index.ts";
import {
  type DevicePlug,
  fileStem,
  isUserSample,
  isZoonPlugId,
  type PlugsFile,
  parsePlugs,
  parseSlotMap,
  trackLabel,
} from "../formats/settings.ts";
import { sha256Hex } from "../hash.ts";
import type { Listing } from "./listing.ts";
import { officialEngine } from "./official.ts";
import {
  checkDeleteName,
  checkReadName,
  ENGINE_FOLDERS,
  MAX_REPLY,
  PLUGS_FILES,
  REGISTRIES,
  type Registry,
  STAGED_UPLOADS,
  uploadedNames,
} from "./protocol.ts";

export type EngineKind = "official" | "zoon" | "unofficial";

/** TE's unreleased engine files seen registered nowhere (they never load). */
const TE_UNRELEASED_FILES: readonly string[] = ["swirl"];

/**
 * Whether `e` is one of TE's unreleased engines, as zoon's guard (unknownEngines) sees them: every registration in its
 * own slot (TE_UNRELEASED_SLOTS), or none for an unregistered one. Anywhere else it may be another tool's of that name.
 */
function teUnreleased(e: EngineEntry): boolean {
  const slot = Object.entries(TE_UNRELEASED_SLOTS).find(([, n]) => n === e.name)?.[0];
  if (slot !== undefined) return e.registered.every((g) => g.memoryslot === Number(slot));
  return TE_UNRELEASED_FILES.includes(e.name) && e.registered.length === 0;
}
export type Place = "system" | "user" | "inbox";

const PLACE_OF: Readonly<Record<(typeof ENGINE_FOLDERS)[number], Place>> = {
  "system/content/engines": "system",
  "user/engines": "user",
  "user/inbox/engines": "inbox",
};

/** The slot maps that could hold a plug the cleanup removes. */
export const SLOT_FILES = Object.freeze({
  system: "system/content/settings/slotConfiguration.json",
  user: "user/settings/slotConfiguration.json",
} as const);
/** The OS's binary copy of the user's slot map: u16 1, then 16 tracks × 10 slots of u32 LE plug ids. */
export const SLOT_DAT = "user/settings/slotConfiguration.dat";
const SLOT_DAT_SIZE = 2 + 16 * 10 * 4;

export interface EngineFile {
  place: Place;
  /** Below /yaffs2/. */
  name: string;
  size: number;
  /** Null when the file wasn't read. */
  sha256: string | null;
}

export interface EngineEntry {
  /** The file name without `.engine`. */
  name: string;
  kind: EngineKind;
  files: EngineFile[];
  registered: Array<{ registry: Registry; path: string; memoryslot: number; version: number }>;
  plugs: Array<{ registry: Registry; id: number; samples: string }>;
  notes: string[];
  /** One of TE's unreleased engines (kind official). */
  unreleased?: boolean;
}

export interface RegistryEdit {
  registry: Registry;
  /** Below /yaffs2/: PLUGS_FILES[registry]. */
  name: string;
  beforeSize: number;
  beforeSha256: string;
  after: Uint8Array;
  afterSha256: string;
  /** Engine paths and plug ids cut out. */
  removedEngines: string[];
  removedPlugs: number[];
}

export interface CleanupPlan {
  edits: RegistryEdit[];
  deletes: Array<{ name: string; size: number; sha256: string }>;
}

export interface EngineReport {
  engines: EngineEntry[];
  /** No unofficial engine file, engine or plug in system/content/: a factory reset would bring none back. */
  systemClean: boolean;
  /** Empty when there is nothing to clean. */
  plan: CleanupPlan;
  /** Why the cleanup can't run (the report stands). */
  refusals: string[];
  warnings: string[];
}

/** Which files the check reads: both registries, the slot maps and every engine file (for its hash and as a backup). */
export function checkReads(listing: Listing): string[] {
  const wanted = new Set<string>([
    ...Object.values(PLUGS_FILES),
    ...Object.values(SLOT_FILES),
    SLOT_DAT,
    ...REGISTRIES.map((r) => uploadedNames(STAGED_UPLOADS[r]).file),
  ]);
  return listing.files
    .filter((f) => wanted.has(f.name) || engineFileOf(f.name) !== null)
    .filter((f) => checkReadName(f.name) === null && f.size <= MAX_REPLY)
    .map((f) => f.name);
}

/** `system/content/engines/x.engine` → its place and `x`; null for anything else. */
export function engineFileOf(name: string): { place: Place; stem: string } | null {
  for (const folder of ENGINE_FOLDERS) {
    const rest = name.startsWith(`${folder}/`) ? name.slice(folder.length + 1) : null;
    if (rest && !rest.includes("/") && rest.endsWith(".engine") && rest.length > ".engine".length) {
      return { place: PLACE_OF[folder], stem: rest.slice(0, -".engine".length) };
    }
  }
  return null;
}

// --- the registry edit: entries cut out of the file's own bytes ---

const WS = new Set([" ", "\t", "\n", "\r"]);

function skipWs(t: string, i: number): number {
  while (i < t.length && WS.has(t[i])) i++;
  return i;
}

function bad(why: string): never {
  throw new Error(`not the JSON expected: ${why}`);
}

/** The index just past the JSON value starting at `i`. */
function valueEnd(t: string, i: number): number {
  const c = t[i];
  if (c === '"') {
    for (let j = i + 1; j < t.length; j++) {
      if (t[j] === "\\") j++;
      else if (t[j] === '"') return j + 1;
    }
    return bad("a string runs to the end");
  }
  if (c === "{" || c === "[") {
    const close = c === "{" ? "}" : "]";
    let j = skipWs(t, i + 1);
    if (t[j] === close) return j + 1;
    for (;;) {
      if (c === "{") {
        if (t[j] !== '"') bad("an object key is not a string");
        j = skipWs(t, valueEnd(t, j));
        if (t[j] !== ":") bad("no ':' after a key");
        j = skipWs(t, j + 1);
      }
      j = skipWs(t, valueEnd(t, j));
      if (t[j] === ",") {
        j = skipWs(t, j + 1);
        continue;
      }
      if (t[j] === close) return j + 1;
      return bad(`'${t[j] ?? "end"}' where ',' or '${close}' should be`);
    }
  }
  const m = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(t.slice(i, i + 64));
  if (!m) return bad(`unexpected '${c ?? "end"}'`);
  return i + m[0].length;
}

interface Span {
  start: number;
  end: number;
}

/** The elements of the top-level object's array `key`, as spans of the text; null when there is no such array. */
function arrayElements(t: string, key: string): { open: number; close: number; items: Span[] } | null {
  let i = skipWs(t, 0);
  if (t[i] !== "{") bad("not an object");
  i = skipWs(t, i + 1);
  while (i < t.length && t[i] !== "}") {
    const keyEnd = valueEnd(t, i);
    const name = JSON.parse(t.slice(i, keyEnd)) as string;
    i = skipWs(t, keyEnd);
    if (t[i] !== ":") bad("no ':' after a key");
    const start = skipWs(t, i + 1);
    const end = valueEnd(t, start);
    if (name === key && t[start] === "[") {
      const items: Span[] = [];
      let j = skipWs(t, start + 1);
      while (t[j] !== "]") {
        const e = valueEnd(t, j);
        items.push({ start: j, end: e });
        j = skipWs(t, e);
        if (t[j] === ",") j = skipWs(t, j + 1);
      }
      return { open: start, close: j, items };
    }
    i = skipWs(t, end);
    if (t[i] === ",") i = skipWs(t, i + 1);
  }
  return null;
}

/** `t` without the element `index` of the top-level array `key`, keeping every other byte. */
function cutElement(t: string, key: string, index: number): string {
  const a = arrayElements(t, key);
  if (!a) return bad(`no ${key} array`);
  const { items } = a;
  if (items.length === 1) return t.slice(0, a.open + 1) + t.slice(a.close);
  if (index < items.length - 1) return t.slice(0, items[index].start) + t.slice(items[index + 1].start);
  return t.slice(0, items[index - 1].end) + t.slice(items[index].end);
}

/**
 * The registry `data` without the engines whose path is in `engines` and the plugs whose id is in `plugs`: those
 * entries cut out of the bytes, every other byte kept, checked by parsing the result against the original minus them.
 */
export function editRegistry(
  data: Uint8Array,
  drop: { engines: ReadonlySet<string>; plugs: ReadonlySet<number> },
): { data: Uint8Array; removedEngines: string[]; removedPlugs: number[] } {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return bad("not UTF-8");
  }
  if (!bytesEqual(utf8(text), data)) bad("its bytes don't survive a UTF-8 round trip");
  const original = JSON.parse(text) as Record<string, unknown>;
  const removedEngines: string[] = [];
  const removedPlugs: number[] = [];
  for (const key of ["plugs", "engines"] as const) {
    const a = arrayElements(text, key);
    if (!a) continue;
    for (let i = a.items.length - 1; i >= 0; i--) {
      const entry = JSON.parse(text.slice(a.items[i].start, a.items[i].end)) as Record<string, unknown>;
      const gone =
        key === "engines"
          ? typeof entry.path === "string" && drop.engines.has(entry.path)
          : typeof entry.id === "number" && drop.plugs.has(entry.id);
      if (!gone) continue;
      text = cutElement(text, key, i);
      if (key === "engines") removedEngines.unshift(entry.path as string);
      else removedPlugs.unshift(entry.id as number);
    }
  }
  const expected = { ...original };
  if (Array.isArray(original.engines)) {
    expected.engines = (original.engines as Array<{ path?: unknown }>).filter(
      (e) => !(typeof e.path === "string" && drop.engines.has(e.path)),
    );
  }
  if (Array.isArray(original.plugs)) {
    expected.plugs = (original.plugs as Array<{ id?: unknown }>).filter(
      (p) => !(typeof p.id === "number" && drop.plugs.has(p.id)),
    );
  }
  if (JSON.stringify(JSON.parse(text)) !== JSON.stringify(expected)) bad("the edit changed more than the entries cut");
  const out = utf8(text);
  parsePlugs(out);
  return { data: out, removedEngines, removedPlugs };
}

/** The engines and plugs of `data` as one comparable text (formatting and key order aside). */
export function registryContent(data: Uint8Array): string {
  const p = parsePlugs(data);
  const norm = (o: object) =>
    JSON.stringify(Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b))));
  return JSON.stringify({ engines: p.engines.map(norm), plugs: p.plugs.map(norm) });
}

// --- the check ---

const ZOON_MEMORY_SLOTS = new Set(Object.values(ZOON_SLOTS).flat());

export interface JudgeInput {
  listing: Listing;
  /** Files read off the unit, by name below /yaffs2/. */
  files: ReadonlyMap<string, Uint8Array>;
  /** zoon's engine names (the catalog): kept wherever they are. */
  zoonEngines?: ReadonlySet<string>;
}

function plugsOf(registry: PlugsFile, stem: string): DevicePlug[] {
  return registry.plugs.filter((p) => p.engine !== "" && fileStem(p.engine) === stem);
}

/** Classifies every engine on the unit and plans the cleanup of the unofficial ones. */
export async function judgeEngines(input: JudgeInput): Promise<EngineReport> {
  const { listing, files } = input;
  const refusals: string[] = [];
  const warnings: string[] = [];
  if (listing.cut) {
    refusals.push("The OP-Z's file listing was cut at 32 KB: files after the cut can't be checked.");
  }

  const registries = new Map<Registry, { data: Uint8Array; parsed: PlugsFile }>();
  for (const r of REGISTRIES) {
    const name = PLUGS_FILES[r];
    const data = files.get(name);
    if (!data) {
      refusals.push(`/yaffs2/${name} wasn't read.`);
      continue;
    }
    try {
      registries.set(r, { data, parsed: parsePlugs(data) });
    } catch (e) {
      refusals.push(`/yaffs2/${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const entries = new Map<string, EngineEntry>();
  const entry = (stem: string): EngineEntry => {
    let e = entries.get(stem);
    if (!e) {
      e = { name: stem, kind: "official", files: [], registered: [], plugs: [], notes: [] };
      entries.set(stem, e);
    }
    return e;
  };
  for (const f of listing.files) {
    const at = engineFileOf(f.name);
    if (!at) continue;
    const data = files.get(f.name);
    entry(at.stem).files.push({
      place: at.place,
      name: f.name,
      size: f.size,
      sha256: data ? await sha256Hex(data) : null,
    });
  }
  for (const [r, { parsed }] of registries) {
    for (const e of parsed.engines) entry(fileStem(e.path)).registered.push({ registry: r, ...e });
    for (const p of parsed.plugs) {
      if (p.engine !== "") entry(fileStem(p.engine)).plugs.push({ registry: r, id: p.id, samples: p.samples });
    }
  }

  const user = registries.get("user")?.parsed;
  for (const e of entries.values()) {
    const official = officialEngine(e.name);
    const zoonRegistered =
      user !== undefined &&
      e.registered.some((g) => g.registry === "user" && ZOON_MEMORY_SLOTS.has(g.memoryslot)) &&
      (() => {
        const users = plugsOf(user, e.name);
        return users.length > 0 && users.every((p) => isZoonPlugId(p.id) && !isUserSample(p));
      })();
    const unreleased = !official && teUnreleased(e);
    e.kind =
      official || unreleased ? "official" : input.zoonEngines?.has(e.name) || zoonRegistered ? "zoon" : "unofficial";
    if (unreleased) {
      e.unreleased = true;
      e.notes.push("teenage engineering's unreleased engine");
    }
    if (official) {
      for (const f of e.files) {
        if (f.sha256 !== null && f.sha256 !== official.sha256) {
          const size = f.size === official.size ? "same size" : `${f.size} bytes, reference ${official.size}`;
          e.notes.push(`${f.place}: another build than the reference (${size})`);
        }
      }
      const teSlot = Object.entries(TE_SLOTS).find(([, n]) => n === e.name)?.[0];
      for (const g of e.registered) {
        if (teSlot !== undefined && g.memoryslot !== Number(teSlot)) {
          e.notes.push(`registered in memory slot ${g.memoryslot} (${g.registry}), TE's is ${teSlot}`);
        }
      }
    }
    for (const g of e.registered) {
      const place: Place = g.registry === "system" ? "system" : "user";
      if (e.files.length > 0 && !e.files.some((f) => f.place === place)) {
        e.notes.push(`registered in ${g.registry} plugs.json, no file there`);
      }
    }
    if (e.kind !== "official" && e.files.length > 0 && e.registered.length === 0) e.notes.push("not registered");
  }

  const engines = [...entries.values()].sort(
    (a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.name.localeCompare(b.name),
  );
  const unofficial = engines.filter((e) => e.kind === "unofficial");
  const systemClean =
    !unofficial.some(
      (e) => e.files.some((f) => f.place === "system") || e.registered.some((g) => g.registry === "system"),
    ) && !unofficial.some((e) => e.plugs.some((p) => p.registry === "system"));

  const plan: CleanupPlan = { edits: [], deletes: [] };
  if (unofficial.length > 0) {
    const stems = new Set(unofficial.map((e) => e.name));
    for (const [r, { data, parsed }] of registries) {
      const enginePaths = new Set(parsed.engines.filter((e) => stems.has(fileStem(e.path))).map((e) => e.path));
      const plugs = parsed.plugs.filter((p) => p.engine !== "" && stems.has(fileStem(p.engine)));
      if (enginePaths.size === 0 && plugs.length === 0) continue;
      for (const p of plugs) {
        if (p.samples) warnings.push(`Plug ${p.id}'s sample (${p.samples}) stays on the OP-Z: only the plug goes.`);
      }
      refusals.push(...slottedPlugs(r, new Set(plugs.map((p) => p.id)), files));
      try {
        const edit = editRegistry(data, { engines: enginePaths, plugs: new Set(plugs.map((p) => p.id)) });
        plan.edits.push({
          registry: r,
          name: PLUGS_FILES[r],
          beforeSize: data.length,
          beforeSha256: await sha256Hex(data),
          after: edit.data,
          afterSha256: await sha256Hex(edit.data),
          removedEngines: edit.removedEngines,
          removedPlugs: edit.removedPlugs,
        });
      } catch (e) {
        refusals.push(`/yaffs2/${PLUGS_FILES[r]} can't be edited: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    for (const e of unofficial) {
      for (const f of e.files) {
        const why = checkDeleteName(f.name);
        if (why) refusals.push(`/yaffs2/${f.name} can't be deleted: ${why}.`);
        else if (f.sha256 === null) refusals.push(`/yaffs2/${f.name} wasn't read, so it isn't deleted blind.`);
        else plan.deletes.push({ name: f.name, size: f.size, sha256: f.sha256 });
      }
    }
  }
  plan.edits.sort((a, b) => REGISTRIES.indexOf(a.registry) - REGISTRIES.indexOf(b.registry));
  return { engines, systemClean, plan, refusals, warnings };
}

const KIND_ORDER: Readonly<Record<EngineKind, number>> = { unofficial: 0, zoon: 1, official: 2 };

/** Refusals for plugs the cleanup would remove that sit in a slot of `registry`'s slot maps. */
function slottedPlugs(registry: Registry, ids: ReadonlySet<number>, files: ReadonlyMap<string, Uint8Array>): string[] {
  if (ids.size === 0) return [];
  const out: string[] = [];
  const where = `the ${registry === "system" ? "factory" : "current"} slot map`;
  const json = files.get(SLOT_FILES[registry]);
  if (json) {
    try {
      for (const t of parseSlotMap(json).tracks) {
        for (const p of t.packs) {
          if (ids.has(p.id)) out.push(`Plug ${p.id} sits in ${trackLabel(t.index)} slot ${p.slot} of ${where}.`);
        }
      }
    } catch {
      out.push(`/yaffs2/${SLOT_FILES[registry]} can't be read as a slot map, so slots can't be checked.`);
    }
  } else out.push(`/yaffs2/${SLOT_FILES[registry]} wasn't read, so slots can't be checked.`);
  const dat = registry === "user" ? files.get(SLOT_DAT) : undefined;
  if (dat && dat.length === SLOT_DAT_SIZE) {
    const view = new DataView(dat.buffer, dat.byteOffset, dat.length);
    for (let i = 0; i < 160; i++) {
      const id = view.getUint32(2 + i * 4, true);
      if (ids.has(id))
        out.push(`Plug ${id} sits in ${trackLabel(Math.floor(i / 10))} slot ${(i % 10) + 1} of ${where} (.dat).`);
    }
  } else if (dat) out.push(`/yaffs2/${SLOT_DAT} has a layout zoon doesn't know, so its slots can't be checked.`);
  return [...new Set(out)];
}

// --- the plan, kept between the check (update mode), the staging (normal mode) and the cleanup (update mode) ---

export const PLAN_FORMAT = "zoon-engine-cleanup";

export interface StoredPlan {
  format: typeof PLAN_FORMAT;
  version: 1;
  createdAt: string;
  /** The unit's serial (0x07), when it answered. */
  serial: string | null;
  edits: Array<Omit<RegistryEdit, "after"> & { after: string }>;
  deletes: CleanupPlan["deletes"];
}

function toBase64(data: Uint8Array): string {
  let s = "";
  for (const b of data) s += String.fromCharCode(b);
  return btoa(s);
}

function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

export function storePlan(plan: CleanupPlan, meta: { createdAt: Date; serial: string | null }): StoredPlan {
  return {
    format: PLAN_FORMAT,
    version: 1,
    createdAt: meta.createdAt.toISOString(),
    serial: meta.serial,
    edits: plan.edits.map((e) => ({ ...e, after: toBase64(e.after) })),
    deletes: plan.deletes.map((d) => ({ ...d })),
  };
}

/** A stored plan back, checked: each edit's bytes against its hash, each name against the write rules. */
export async function loadPlan(json: string): Promise<{ plan: CleanupPlan; serial: string | null; createdAt: string }> {
  const raw = JSON.parse(json) as StoredPlan;
  if (raw?.format !== PLAN_FORMAT || raw.version !== 1) throw new Error("not a zoon engine cleanup plan");
  const edits: RegistryEdit[] = [];
  for (const e of raw.edits) {
    if (!REGISTRIES.includes(e.registry) || e.name !== PLUGS_FILES[e.registry]) throw new Error("a bad registry edit");
    const after = fromBase64(e.after);
    if ((await sha256Hex(after)) !== e.afterSha256) throw new Error(`the edit of ${e.name} doesn't match its hash`);
    parsePlugs(after);
    edits.push({ ...e, after });
  }
  for (const d of raw.deletes) {
    const why = checkDeleteName(d.name);
    if (why) throw new Error(`${d.name}: ${why}`);
  }
  return { plan: { edits, deletes: raw.deletes }, serial: raw.serial ?? null, createdAt: raw.createdAt };
}

/** The serial in a 0x07 reply ("serial:X3CLATAG;hardware_revision:6;…"), or null. */
export function serialOf(reply: Uint8Array | null | undefined): string | null {
  if (!reply) return null;
  const m = /(?:^|[;\s])serial:\s*([A-Za-z0-9]+)/.exec(fromUtf8(reply));
  return m ? m[1] : null;
}
