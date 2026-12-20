/**
 * Validation of the engine manifest (`plug.json`) and presets (`presets.json`) against the shared contract in
 * manifest.ts. Used by the dev CLI (`opz catalog`, `opz check`) and by the app before an install.
 */

import {
  AUTHOR_RE,
  DOC_KNOBS,
  ENGINE_CFLAGS,
  type EngineKind,
  type EngineManifest,
  isSamplePlugId,
  MAX_TWEAKS,
  PLUG_IDS,
  type Preset,
  RESERVED_TABLE_NAMES,
  SAMPLE_PLUG_IDS,
  TABLE_LIMITS,
  TRACKMASK,
  TWEAK_NAME_RE,
} from "./manifest.ts";
import { engineNameProblem } from "./names.ts";
import { slotProblem } from "./slots.ts";

export interface Validation {
  errors: string[];
  warnings: string[];
}

export interface ManifestOptions {
  /**
   * Release rules: a `doc` block. Tweaks may stay (their defaults are the device's constants). The plug id stays the
   * one the engine was tested with: an OP-Z updates a plug in place only under its id.
   */
  release?: boolean;
}

const KINDS: readonly EngineKind[] = ["synth", "drum", "fx"];
const MANIFEST_KEYS = [
  "name",
  "kind",
  "summary",
  "memoryslot",
  "sdk_version",
  "engine_version",
  "plug",
  "presets",
  "tape",
  "pattern",
  "master",
  "caution",
  "tweaks",
  "tables",
  "doc",
  "cflags",
  "author",
  "genome",
];
const PLUG_KEYS = ["id", "version", "name", "trackmask", "flags", "parameter_names"];
const PRESET_KEYS = ["slot", "index", "name", "default_octave", "values"];
const TWEAK_KEYS = ["name", "default", "min", "max", "step", "unit", "labels", "decimals", "description"];
const COLUMN_KEYS = TWEAK_KEYS.filter((k) => k !== "default");
const TABLE_KEYS = ["name", "description", "follow", "rows", "columns", "values"];
const INT32 = { min: -0x80000000, max: 0x7fffffff };

/** Track bits a plug of each kind may carry. */
export const KIND_TRACKS: Readonly<Record<EngineKind, number>> = {
  synth: TRACKMASK.synths,
  drum: TRACKMASK.drums,
  fx: TRACKMASK.fx | TRACKMASK.tape | TRACKMASK.master,
};

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isInt = (x: unknown, lo: number, hi: number): x is number =>
  Number.isInteger(x) && (x as number) >= lo && (x as number) <= hi;

/** Checks a parsed `plug.json`. */
export function validateManifest(m: unknown, opts: ManifestOptions = {}): Validation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isObject(m)) return { errors: ["plug.json must be a JSON object"], warnings };
  for (const k of Object.keys(m)) if (!MANIFEST_KEYS.includes(k)) warnings.push(`unknown field "${k}"`);

  if (typeof m.name !== "string") errors.push("name: missing");
  else {
    const p = engineNameProblem(m.name);
    if (p) errors.push(`name: ${p}`);
  }
  const kind = m.kind as EngineKind;
  if (!KINDS.includes(kind)) errors.push(`kind: must be one of ${KINDS.join(", ")}`);
  if (typeof m.summary !== "string" || !m.summary.trim()) errors.push("summary: one line for the catalog is required");
  else if (m.summary.length > 120) warnings.push("summary: longer than 120 characters");
  if (!Number.isInteger(m.memoryslot)) errors.push("memoryslot: must be an integer");
  else {
    const p = slotProblem(m.memoryslot as number);
    if (p) errors.push(`memoryslot: ${p}`);
  }
  if (m.sdk_version !== undefined && !isInt(m.sdk_version, 1, Number.MAX_SAFE_INTEGER))
    errors.push("sdk_version: a positive integer");
  if (!isInt(m.engine_version, 1, 127)) errors.push("engine_version: an integer 1–127 (one byte on the device)");
  if (typeof m.presets !== "string" || !m.presets)
    errors.push('presets: the presets file name, usually "presets.json"');
  if (m.tape !== undefined && typeof m.tape !== "boolean") errors.push("tape: true or absent");
  if (m.tape === true && kind !== "fx") errors.push("tape: only effects can be offered on the tape track");
  if (m.pattern !== undefined) {
    const p = m.pattern;
    if (m.tape !== true) errors.push('pattern: only a tape effect ("tape": true) has a pattern');
    if (!Array.isArray(p) || p.length > 16 || !p.every((k) => k === null || isInt(k, 0, 23))) {
      errors.push("pattern: up to 16 steps, each a tape key 0–23 or null for an empty step");
    }
  }
  if (m.master !== undefined && typeof m.master !== "boolean") errors.push("master: true or absent");
  if (m.master === true && kind !== "fx") errors.push("master: only effects can be offered on the master track");
  if (m.caution !== undefined && typeof m.caution !== "string") errors.push("caution: a string or absent");
  if (m.author !== undefined && (typeof m.author !== "string" || !AUTHOR_RE.test(m.author))) {
    errors.push("author: a GitHub handle (letters, digits and single hyphens, up to 39) or absent");
  }
  if (m.genome !== undefined && typeof m.genome !== "boolean") errors.push("genome: true or absent");
  if (m.cflags !== undefined) {
    const f = m.cflags;
    if (!Array.isArray(f) || !f.every((x) => typeof x === "string" && ENGINE_CFLAGS.includes(x))) {
      errors.push(`cflags: a list of ${ENGINE_CFLAGS.join(", ")}`);
    }
  }
  if (m.tweaks !== undefined) {
    const t = validateTweaks(m.tweaks);
    errors.push(...t.errors);
    warnings.push(...t.warnings);
  }
  if (m.tables !== undefined) {
    const t = validateTables(m.tables);
    errors.push(...t.errors);
    warnings.push(...t.warnings);
  }
  if (m.doc !== undefined) {
    const d = validateDoc(m.doc, Array.isArray(m.tables) ? m.tables : []);
    errors.push(...d.errors);
    warnings.push(...d.warnings);
  } else if (opts.release) {
    errors.push("doc: a released engine needs its doc block (type, p1, p2) for the app's engines page");
  }

  const plug = m.plug;
  if (!isObject(plug)) {
    errors.push("plug: missing");
    return { errors, warnings };
  }
  for (const k of Object.keys(plug)) if (!PLUG_KEYS.includes(k)) warnings.push(`unknown field "plug.${k}"`);
  if (!Number.isInteger(plug.id)) errors.push("plug.id: must be an integer");
  else if (!isInt(plug.id, PLUG_IDS.first, PLUG_IDS.last)) {
    errors.push(`plug.id: ${plug.id} is outside zoon's range ${PLUG_IDS.first}–${PLUG_IDS.last}`);
  } else if (isSamplePlugId(plug.id as number)) {
    errors.push(`plug.id: ${plug.id} is a sample plug's (${SAMPLE_PLUG_IDS.first}–${SAMPLE_PLUG_IDS.last})`);
  }
  if (!isInt(plug.version, 1, 127)) errors.push("plug.version: an integer 1–127 (one byte on the device)");
  if (typeof plug.name !== "string" || !plug.name) errors.push("plug.name: missing");
  if (!isInt(plug.trackmask, 1, 0xfff)) errors.push("plug.trackmask: an integer 1–0xfff (bit n = track n)");
  else if (KINDS.includes(kind)) {
    const mask = plug.trackmask as number;
    if (mask & ~KIND_TRACKS[kind]) {
      errors.push(`plug.trackmask: 0x${mask.toString(16)} has tracks a ${kind} engine can't play on`);
    }
    if (mask & TRACKMASK.tape && m.tape !== true) errors.push('plug.trackmask: the tape bit needs "tape": true');
    if (mask & TRACKMASK.master && m.master !== true) {
      errors.push('plug.trackmask: the master bit needs "master": true (renderFX gets out = NULL there: in place)');
    }
    if (m.master === true && !(mask & TRACKMASK.master))
      errors.push('master: "master": true needs the trackmask bit 0x800');
  }
  if (!isInt(plug.flags, 0, 255)) errors.push("plug.flags: an integer 0–255 (one byte on the device)");
  else {
    if (plug.flags & 0x02) errors.push("plug.flags: never set 0x02 (marks a user sample plug the OS may delete)");
    if (plug.flags & 0x21 && kind !== "fx") warnings.push("plug.flags: 0x01 and 0x20 only mean something for effects");
    if (plug.flags & 0xc0) warnings.push("plug.flags: bits 0x40 and 0x80 are unused");
  }
  const names = plug.parameter_names;
  if (!Array.isArray(names) || names.length !== 2 || names.some((n) => typeof n !== "string" || !n)) {
    errors.push("plug.parameter_names: two non-empty strings (P1, P2)");
  } else if (names.some((n: string) => n.length > 12)) {
    warnings.push("plug.parameter_names: longer than 12 characters");
  }
  return { errors, warnings };
}

/**
 * One knob's fields, shared by tweaks and table columns: name (unique in `names`), min ≤ max (and `default` between them
 * for a tweak), step, unit, labels (one per value), decimals, description. Returns the range when it is valid.
 */
function checkKnob(
  t: unknown,
  at: string,
  keys: readonly string[],
  names: Set<string>,
  withDefault: boolean,
  errors: string[],
  warnings: string[],
): { min: number; max: number } | undefined {
  if (!isObject(t)) {
    errors.push(`${at}: must be an object`);
    return undefined;
  }
  for (const k of Object.keys(t)) if (!keys.includes(k)) warnings.push(`${at}: unknown field "${k}"`);
  if (typeof t.name !== "string" || !TWEAK_NAME_RE.test(t.name)) {
    errors.push(`${at}.name: lowercase letters, digits and _, starting with a letter (it becomes a C macro)`);
  } else if (names.has(t.name)) errors.push(`${at}.name: "${t.name}" appears twice`);
  else names.add(t.name);
  const ints = (withDefault ? ["default", "min", "max"] : ["min", "max"]).filter(
    (k) => !isInt(t[k], INT32.min, INT32.max),
  );
  for (const k of ints) errors.push(`${at}.${k}: a 32-bit integer`);
  let range: { min: number; max: number } | undefined;
  if (!ints.length) {
    const lo = t.min as number;
    const hi = t.max as number;
    if (lo > hi) errors.push(`${at}: min is above max`);
    else {
      range = { min: lo, max: hi };
      if (withDefault && ((t.default as number) < lo || (t.default as number) > hi)) {
        errors.push(`${at}.default: ${t.default} is outside ${lo}…${hi}`);
      }
      if (Array.isArray(t.labels) && t.labels.length !== hi - lo + 1) {
        errors.push(`${at}.labels: one label per value ${lo}…${hi} (${hi - lo + 1})`);
      }
    }
  }
  if (t.step !== undefined && !isInt(t.step, 1, INT32.max)) errors.push(`${at}.step: a positive integer`);
  if (t.unit !== undefined && typeof t.unit !== "string") errors.push(`${at}.unit: a string`);
  if (t.decimals !== undefined && !isInt(t.decimals, 0, 3)) errors.push(`${at}.decimals: an integer 0–3`);
  if (t.description !== undefined && typeof t.description !== "string") errors.push(`${at}.description: a string`);
  if (t.labels !== undefined && (!Array.isArray(t.labels) || t.labels.some((l: unknown) => typeof l !== "string"))) {
    errors.push(`${at}.labels: an array of strings`);
  }
  return range;
}

/** Checks `plug.json` "tweaks": integer constants the lab tunes live (dev/sdk/include/opz_tweak.h). */
export function validateTweaks(tweaks: unknown): Validation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!Array.isArray(tweaks)) return { errors: ["tweaks: an array of { name, default, min, max }"], warnings };
  if (tweaks.length > MAX_TWEAKS) errors.push(`tweaks: ${tweaks.length} entries, at most ${MAX_TWEAKS}`);
  const names = new Set<string>();
  tweaks.forEach((t: unknown, i) => {
    checkKnob(t, `tweaks[${i}]`, TWEAK_KEYS, names, true, errors, warnings);
  });
  return { errors, warnings };
}

/**
 * Checks `plug.json` "tables": rows × integer columns the lab edits live (dev/sdk/include/opz_tweak.h): names,
 * columns as tweaks without a default, one label per row, every value an integer within its column, the limits
 * (TABLE_LIMITS).
 */
export function validateTables(tables: unknown): Validation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!Array.isArray(tables)) return { errors: ["tables: an array of { name, rows, columns, values }"], warnings };
  const L = TABLE_LIMITS;
  if (tables.length > L.tables) errors.push(`tables: ${tables.length} tables, at most ${L.tables}`);
  const names = new Set<string>();
  let total = 0;
  tables.forEach((t: unknown, i) => {
    const at = `tables[${i}]`;
    if (!isObject(t)) {
      errors.push(`${at}: must be an object`);
      return;
    }
    for (const k of Object.keys(t)) if (!TABLE_KEYS.includes(k)) warnings.push(`${at}: unknown field "${k}"`);
    if (typeof t.name !== "string" || !TWEAK_NAME_RE.test(t.name)) {
      errors.push(`${at}.name: lowercase letters, digits and _, starting with a letter (it becomes OPZ_TABLE_<NAME>)`);
    } else if (RESERVED_TABLE_NAMES.includes(t.name)) errors.push(`${at}.name: "${t.name}" is reserved`);
    else if (names.has(t.name)) errors.push(`${at}.name: "${t.name}" appears twice`);
    else names.add(t.name);
    if (t.description !== undefined && typeof t.description !== "string") errors.push(`${at}.description: a string`);
    if (t.follow !== undefined && t.follow !== "key") errors.push(`${at}.follow: "key" or absent`);
    const rows = t.rows;
    if (!Array.isArray(rows) || !rows.length || rows.some((r: unknown) => typeof r !== "string")) {
      errors.push(`${at}.rows: an array of row labels (strings)`);
      return;
    }
    if (rows.length > L.rows) errors.push(`${at}.rows: ${rows.length} rows, at most ${L.rows}`);
    if (t.follow === "key" && rows.length < 24) {
      warnings.push(`${at}.follow: "key" picks one of 24 rows (one per drum key); this table has ${rows.length}`);
    }
    const cols = t.columns;
    if (!Array.isArray(cols) || !cols.length) {
      errors.push(`${at}.columns: an array of { name, min, max }`);
      return;
    }
    if (cols.length > L.columns) errors.push(`${at}.columns: ${cols.length} columns, at most ${L.columns}`);
    const colNames = new Set<string>();
    const ranges = cols.map((c: unknown, j) =>
      checkKnob(c, `${at}.columns[${j}]`, COLUMN_KEYS, colNames, false, errors, warnings),
    );
    const cells = rows.length * cols.length;
    total += cells;
    if (cells > L.cells) errors.push(`${at}: ${cells} cells, at most ${L.cells}`);
    const values = t.values;
    if (!Array.isArray(values) || values.length !== rows.length) {
      errors.push(`${at}.values: one array per row (${rows.length})`);
      return;
    }
    values.forEach((row: unknown, r) => {
      if (!Array.isArray(row) || row.length !== cols.length) {
        errors.push(`${at}.values[${r}]: one value per column (${cols.length})`);
        return;
      }
      row.forEach((v: unknown, c) => {
        const range = ranges[c];
        if (!isInt(v, INT32.min, INT32.max)) errors.push(`${at}.values[${r}][${c}]: a 32-bit integer`);
        else if (range && (v < range.min || v > range.max)) {
          const name = (cols[c] as { name?: unknown }).name;
          errors.push(`${at}.values[${r}][${c}]: ${v} is outside ${range.min}…${range.max} (column "${String(name)}")`);
        }
      });
    });
  });
  if (total > L.total) errors.push(`tables: ${total} cells in all, at most ${L.total}`);
  return { errors, warnings };
}

const DOC_KEYS = ["type", "p1", "p2", "knobs", "keys", "notes"];
const DOC_NOTE_KEYS = ["title", "text", "columns", "rows", "keys"];
const DOC_PARAM_KEYS = ["name", "text", "zones"];
const DOC_KEYS_KEYS = ["name", "text", "names"];

function checkText(text: unknown, at: string, errors: string[], warnings: string[]): void {
  if (typeof text !== "string" || !text.trim()) errors.push(`${at}.text: one line on what it does`);
  else if (text.length > 200) warnings.push(`${at}.text: longer than 200 characters (keep it to one line)`);
}

function checkDocParam(p: unknown, at: string, errors: string[], warnings: string[], or = ""): void {
  if (!isObject(p)) {
    errors.push(`${at}: { text, name?, zones? }${or}`);
    return;
  }
  for (const k of Object.keys(p)) if (!DOC_PARAM_KEYS.includes(k)) warnings.push(`${at}: unknown field "${k}"`);
  if (p.name !== undefined && (typeof p.name !== "string" || !p.name.trim())) errors.push(`${at}.name: a string`);
  else if (typeof p.name === "string" && p.name.length > 16) warnings.push(`${at}.name: longer than 16 characters`);
  checkText(p.text, at, errors, warnings);
  if (p.zones === undefined) return;
  if (!Array.isArray(p.zones) || p.zones.length < 2 || p.zones.length > 8) {
    errors.push(`${at}.zones: 2–8 zones { to, name }`);
    return;
  }
  let from = 0;
  p.zones.forEach((z: unknown, i) => {
    if (!isObject(z) || typeof z.name !== "string" || !z.name.trim()) {
      errors.push(`${at}.zones[${i}]: { to, name }`);
      return;
    }
    if (!isInt(z.to, from, 255)) errors.push(`${at}.zones[${i}].to: an integer ${from}–255, after the previous zone`);
    else from = (z.to as number) + 1;
  });
  const last = p.zones[p.zones.length - 1] as { to?: unknown };
  if (isObject(last) && last.to !== 255) errors.push(`${at}.zones: the last zone ends at 255`);
}

/** Checks `plug.json` "doc" (EngineDoc), against the engine's `tables` for its key map. */
export function validateDoc(doc: unknown, tables: readonly unknown[] = []): Validation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isObject(doc)) return { errors: ["doc: an object { type, p1, p2, knobs?, keys?, notes? }"], warnings };
  for (const k of Object.keys(doc)) if (!DOC_KEYS.includes(k)) warnings.push(`doc: unknown field "${k}"`);
  if (typeof doc.type !== "string" || !doc.type.trim()) errors.push("doc.type: TE's type line, a few words");
  else if (doc.type.length > 32) warnings.push("doc.type: longer than 32 characters (two to four words)");
  for (const p of ["p1", "p2"] as const) {
    if (doc[p] !== false) checkDocParam(doc[p], `doc.${p}`, errors, warnings, " or false");
  }
  if (doc.knobs !== undefined) {
    if (!isObject(doc.knobs)) errors.push(`doc.knobs: an object keyed by knob (${DOC_KNOBS.join(", ")})`);
    else {
      for (const [k, p] of Object.entries(doc.knobs)) {
        if (!(DOC_KNOBS as readonly string[]).includes(k)) {
          errors.push(`doc.knobs.${k}: not a knob (${DOC_KNOBS.join(", ")})`);
        } else checkDocParam(p, `doc.knobs.${k}`, errors, warnings);
      }
    }
  }
  checkDocKeys(doc.keys, tables, errors, warnings);
  checkDocNotes(doc.notes, doc.keys === false, errors, warnings);
  return { errors, warnings };
}

function checkDocNotes(notes: unknown, noKeys: boolean, errors: string[], warnings: string[]): void {
  if (notes === undefined) return;
  if (!Array.isArray(notes) || notes.length < 1 || notes.length > 8) {
    errors.push("doc.notes: 1–8 notes { title, text?, columns?, rows?, keys? }");
    return;
  }
  notes.forEach((n: unknown, i) => {
    const at = `doc.notes[${i}]`;
    if (!isObject(n)) {
      errors.push(`${at}: { title, text?, columns?, rows?, keys? }`);
      return;
    }
    for (const k of Object.keys(n)) if (!DOC_NOTE_KEYS.includes(k)) warnings.push(`${at}: unknown field "${k}"`);
    if (typeof n.title !== "string" || !n.title.trim()) errors.push(`${at}.title: what the fold holds, a few words`);
    else if (n.title.length > 40) warnings.push(`${at}.title: longer than 40 characters`);
    if (n.text !== undefined && (typeof n.text !== "string" || !n.text.trim())) errors.push(`${at}.text: a paragraph`);
    else if (typeof n.text === "string" && n.text.length > 600) warnings.push(`${at}.text: longer than 600 characters`);
    if (n.keys !== undefined && typeof n.keys !== "boolean") errors.push(`${at}.keys: true or false`);
    if (n.columns === undefined && n.rows === undefined) {
      if (n.text === undefined) errors.push(`${at}: a text, a table (columns and rows) or both`);
      if (n.keys === true) errors.push(`${at}.keys: a table of 24 rows, one per key`);
      return;
    }
    const columns = n.columns;
    if (!Array.isArray(columns) || columns.length < 1 || columns.length > 6) {
      errors.push(`${at}.columns: 1–6 headers`);
      return;
    }
    if (!columns.every((c) => typeof c === "string" && c.trim())) errors.push(`${at}.columns: each a header`);
    const rows = n.rows;
    if (!Array.isArray(rows) || rows.length < 1 || rows.length > 48) {
      errors.push(`${at}.rows: 1–48 rows, a cell per column`);
      return;
    }
    rows.forEach((row: unknown, r) => {
      if (!Array.isArray(row) || row.length !== columns.length || !row.every((c) => typeof c === "string")) {
        errors.push(`${at}.rows[${r}]: ${columns.length} cells, one per column ("" for none)`);
      } else if (row.some((c: string) => c.length > 200)) {
        warnings.push(`${at}.rows[${r}]: a cell longer than 200 characters`);
      }
    });
    if (n.keys === true) {
      if (rows.length !== 24) errors.push(`${at}.keys: 24 rows, one per key (F to E twice)`);
      if (noKeys) errors.push(`${at}.keys: the doc has no key map (doc.keys is false)`);
    }
  });
}

function checkDocKeys(keys: unknown, tables: readonly unknown[], errors: string[], warnings: string[]): void {
  const table = (match: (t: Record<string, unknown>) => boolean) =>
    tables.find((t) => isObject(t) && match(t)) as Record<string, unknown> | undefined;
  const follow = table((t) => t.follow === "key");
  if (keys === false) return;
  if (keys === undefined) {
    if (follow) errors.push(`doc.keys: { name, text } on what the keys of table "${follow.name}" do, or false`);
    return;
  }
  if (!isObject(keys)) {
    errors.push("doc.keys: { name, text, names? } or false");
    return;
  }
  for (const k of Object.keys(keys)) if (!DOC_KEYS_KEYS.includes(k)) warnings.push(`doc.keys: unknown field "${k}"`);
  if (typeof keys.name !== "string" || !keys.name.trim())
    errors.push("doc.keys.name: what the keys set, a word or two");
  else if (keys.name.length > 16) warnings.push("doc.keys.name: longer than 16 characters");
  checkText(keys.text, "doc.keys", errors, warnings);
  const names = keys.names;
  if (Array.isArray(names)) {
    if (names.length !== 24 || !names.every((k) => typeof k === "string" && k.trim())) {
      errors.push("doc.keys.names: 24 names, one per key (F to E twice)");
    }
    return;
  }
  const t = names === undefined ? follow : typeof names === "string" ? table((x) => x.name === names) : undefined;
  if (!t) errors.push("doc.keys.names: the name of a table or 24 names (no table follows the key)");
  else if (!Array.isArray(t.rows) || t.rows.length !== 24) errors.push(`doc.keys: table "${t.name}" needs 24 rows`);
}

/** Largest `icon.svg` accepted. */
export const ICON_MAX_BYTES = 16 * 1024;

/**
 * What keeps an engine's `icon.svg` out of the catalog: it must be one `<svg>` with a square `viewBox`, at most
 * ICON_MAX_BYTES, with no script, event handler, foreign content, embedded image or reference outside itself. The app
 * draws it as a mask, in the ink colour: only its shapes count, not their colours.
 */
export function svgIconProblems(svg: string): string[] {
  const problems: string[] = [];
  const size = new TextEncoder().encode(svg).length;
  if (size > ICON_MAX_BYTES) problems.push(`${size} bytes, at most ${ICON_MAX_BYTES}`);
  const body = svg.replace(/^\uFEFF?\s*(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*/, "");
  if (!/^<svg[\s>]/.test(body)) problems.push("must start with <svg>");
  const box = /<svg[^>]*\sviewBox\s*=\s*["']\s*([-\d.]+)[\s,]+([-\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/.exec(body);
  if (!box) problems.push("needs a viewBox");
  else if (Number(box[3]) <= 0 || Number(box[3]) !== Number(box[4])) problems.push("its viewBox must be square");
  if (/<script/i.test(svg)) problems.push("no <script>");
  if (/<foreignObject/i.test(svg)) problems.push("no <foreignObject>");
  if (/<image/i.test(svg)) problems.push("no <image>: draw it with shapes");
  if (/\son[a-z]+\s*=/i.test(svg)) problems.push("no event handlers (on…=)");
  if (/(?:xlink:)?href\s*=\s*["'](?!#)/i.test(svg)) problems.push("no links outside the file (href)");
  if (/url\(\s*["']?(?!#)/i.test(svg) || /@import/i.test(svg)) problems.push("no url() outside the file");
  return problems;
}

/** TE's "no LFO" bytes 13–16, which mean something else on the arp track (dev/docs/host.md § Arpeggiator). */
const ARP_LFO_OFF = [128, 100, 255, 0];

/** Checks a parsed `presets.json` for an engine of `kind`. */
export function validatePresets(presets: unknown, kind?: EngineKind): Validation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!Array.isArray(presets)) return { errors: ["presets must be a JSON array"], warnings };
  if (presets.length === 0)
    errors.push("at least one preset is needed (slot 0, index 0 is the preset a track starts with)");
  if (presets.length > 56) errors.push(`${presets.length} presets: the device keeps at most 56 (4 slots × 14)`);
  const seen = new Set<string>();
  presets.forEach((p: unknown, i) => {
    const at = `presets[${i}]`;
    if (!isObject(p)) {
      errors.push(`${at}: must be an object`);
      return;
    }
    for (const k of Object.keys(p)) {
      if (!PRESET_KEYS.includes(k))
        warnings.push(`${at}: unknown field "${k}"${k === "defaultOctave" ? ' (use "default_octave")' : ""}`);
    }
    if (!isInt(p.slot, 0, 3)) errors.push(`${at}.slot: 0–3 (bass, lead, arp, chord)`);
    else if (kind && kind !== "synth" && p.slot !== 0) errors.push(`${at}.slot: ${kind} engines use slot 0 only`);
    if (!isInt(p.index, 0, 13)) errors.push(`${at}.index: 0–13`);
    else if (kind === "fx" && (p.index !== 0 || p.slot !== 0))
      warnings.push(`${at}: FX tracks only apply slot 0, index 0`);
    if (typeof p.name !== "string" || !p.name) errors.push(`${at}.name: missing`);
    else if (p.name.length > 11) warnings.push(`${at}.name: "${p.name}" is cut to 11 characters on the device`);
    if (p.default_octave !== undefined && !isInt(p.default_octave, -4, 4)) errors.push(`${at}.default_octave: −4…4`);
    if (!Array.isArray(p.values) || p.values.length !== 18 || p.values.some((v: unknown) => !isInt(v, 0, 255))) {
      errors.push(`${at}.values: 18 parameter bytes 0–255`);
    }
    if (
      p.slot === 2 &&
      kind !== "drum" &&
      kind !== "fx" &&
      Array.isArray(p.values) &&
      ARP_LFO_OFF.every((b, k) => (p.values as unknown[])[13 + k] === b)
    ) {
      warnings.push(
        `${at}: on the arp track (slot 2) bytes 13–16 are the arpeggiator's speed, pattern, style and range; ` +
          "the LFO's 128, 100, 255, 0 there means 1/16T, down, style 6: use 127, 0, 0, 0 (TE's 1/16, manual)",
      );
    }
    const key = `${p.slot}/${p.index}`;
    if (seen.has(key)) errors.push(`${at}: slot ${p.slot} index ${p.index} appears twice`);
    seen.add(key);
  });
  if (presets.length && !seen.has("0/0")) warnings.push("no preset at slot 0, index 0 (what a track starts with)");
  return { errors, warnings };
}

/** Narrowing helpers for code that has validated first. */
export function asManifest(m: unknown): EngineManifest {
  return m as EngineManifest;
}

export function asPresets(p: unknown): Preset[] {
  return p as Preset[];
}
