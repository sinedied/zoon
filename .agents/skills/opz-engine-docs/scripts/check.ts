// Checks engines-page entries: plug.json's summary and doc (the release validator plus the style the user keeps
// asking for) and icon.svg. Usage: node check.ts <name|engines/name>... Exit 1 on an error, 2 on bad usage.
import { existsSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { svgIconProblems, validateManifest } from "@zoon/core";

interface Param {
  name?: string;
  text?: string;
  zones?: { name?: string }[];
}
interface Doc {
  type?: string;
  p1?: Param | false;
  p2?: Param | false;
  knobs?: Record<string, Param>;
  keys?: { text?: string } | false;
  notes?: { title?: string; text?: string }[];
}

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const UNITS = /\d\s*(?:k?hz|ms|s|sec|db|%|cents?|semitones?|st|oct(?:aves?)?|bpm)(?![a-z])|×\s*[\d¼½¾]/i;
const BRANDS =
  /\b(?:roland|tr-?\d{3}|tb-?303|909|808|303|juno|jupiter|moog|korg|yamaha|elektron|dimension d|open303|devil fish|te's)\b/i;
const FILLER = /^(?:how (?:much|far|long)|this (?:knob|parameter)|controls|adjusts)\b/i;

function styleOf(where: string, text: string, short = true, sentences = 2, chars = 140): string[] {
  const w: string[] = [];
  if (UNITS.test(text)) w.push(`${where}: a number with a unit; say what changes, not by how much`);
  if (BRANDS.test(text)) w.push(`${where}: a brand, model or TE engine; describe the sound instead`);
  if (text.includes("…")) w.push(`${where}: "…" in a range; use →`);
  if (!short) return w;
  if (FILLER.test(text)) w.push(`${where}: filler opening; start with the noun ("Filter envelope depth.")`);
  if (text.length > chars) w.push(`${where}: ${text.length} characters; one short line`);
  const n = (text.match(/[.!?](?:\s|$)/g) ?? []).length;
  if (n > sentences) w.push(`${where}: ${n} sentences; ${sentences} at most`);
  return w;
}

function docStyle(m: { summary?: string; doc?: Doc }): string[] {
  const w: string[] = [];
  if (m.summary && /^(?:a|an|the)\s/i.test(m.summary)) w.push("summary: drop the leading article");
  const doc = m.doc;
  if (!doc) return w;
  if (doc.type) {
    if (doc.type !== doc.type.toLowerCase()) w.push("doc.type: lowercase");
    const n = doc.type.trim().split(/\s+/).length;
    if (n < 2 || n > 4) w.push(`doc.type: ${n} words; two to four`);
    if (BRANDS.test(doc.type)) w.push("doc.type: a brand or model; say what it sounds like");
  }
  const params: [string, Param][] = [];
  for (const p of ["p1", "p2"] as const) if (doc[p]) params.push([`doc.${p}`, doc[p] as Param]);
  for (const [k, p] of Object.entries(doc.knobs ?? {})) params.push([`doc.knobs.${k}`, p]);
  for (const [where, p] of params) {
    if (p.text) w.push(...styleOf(`${where}.text`, p.text));
    for (const z of p.zones ?? [])
      if (z.name && z.name.split(/\s+/).length > 2) w.push(`${where}.zones: "${z.name}"; one or two words`);
  }
  const keyText = doc.keys ? doc.keys.text : undefined;
  if (keyText) w.push(...styleOf("doc.keys.text", keyText, true, 4, 160)); /* one sentence per octave page, plus one */
  if (doc.notes?.length) w.push(`doc.notes: ${doc.notes.length}; keep only what a row can't hold`);
  doc.notes?.forEach((n, i) => {
    if (n.text) w.push(...styleOf(`doc.notes[${i}].text`, n.text, false));
  });
  return w;
}

function iconStyle(svg: string, name: string): string[] {
  const w: string[] = [];
  if (!/viewBox\s*=\s*["']0 0 120 120["']/.test(svg)) w.push('icon: viewBox="0 0 120 120"');
  const title = /<title>([^<]*)<\/title>/.exec(svg)?.[1];
  if (title !== name) w.push(`icon: <title>${name}</title>`);
  if (/<mask[\s>]/.test(svg)) w.push("icon: an inner <mask> (Safari pixelates it); cut the shapes instead");
  if (/<text[\s>]/.test(svg)) w.push("icon: <text>; draw shapes only");
  const greys = new Set([...svg.matchAll(/fill-opacity\s*=\s*["']([\d.]+)["']/g)].map((x) => Number(x[1])));
  if (greys.size > 2) w.push(`icon: ${greys.size} greys; at most two (0.72 and 0.4)`);
  for (const g of greys)
    if (g < 0.3 || g > 0.85) w.push(`icon: fill-opacity ${g} is hard to tell from ink or background`);
  return w;
}

const args = process.argv.slice(2);
if (!args.length || args.includes("--help")) {
  console.error("usage: node check.ts <name|engines/name>...");
  process.exit(2);
}
let failed = false;
for (const arg of args) {
  const dir = existsSync(join(arg, "plug.json")) ? resolve(arg) : join(ROOT, "engines", basename(arg));
  const file = join(dir, "plug.json");
  if (!existsSync(file)) {
    console.error(`${arg}: no plug.json at ${file}`);
    process.exit(2);
  }
  const m = JSON.parse(readFileSync(file, "utf8"));
  const v = validateManifest(m, { release: true });
  const errors = [...v.errors];
  const warnings = [...v.warnings, ...docStyle(m)];
  const icon = join(dir, "icon.svg");
  if (existsSync(icon)) {
    const svg = readFileSync(icon, "utf8");
    errors.push(...svgIconProblems(svg).map((p) => `icon: ${p}`));
    warnings.push(...iconStyle(svg, m.plug?.name ?? m.name));
  } else warnings.push("icon: no icon.svg yet");
  console.log(`${m.plug?.name ?? m.name}: ${errors.length} errors, ${warnings.length} warnings`);
  for (const e of errors) console.log(`  error ${e}`);
  for (const w of warnings) console.log(`  warn  ${w}`);
  failed ||= errors.length > 0;
}
process.exit(failed ? 1 : 0);
