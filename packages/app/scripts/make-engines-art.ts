/**
 * Draws the README's engines art, docs/images/engines.svg and engines-dark.svg (GitHub's light and dark themes): the
 * engines page's released engines on two lines (the instrument and send-effect tracks, then tape and master), each kind
 * a section under its name and a rule in its dial colour, each engine its icon on a grey dial over its name. The text
 * is outlined from the app's Archivo (fontkit), so it reads the same where the font can't load. It also sets the count
 * of the README's engines badge. opz catalog runs it after copying a release. When a released engine of the status
 * table has no folder (the private ones, without internal/: a fork), it draws nothing and exits 3.
 * Run: node packages/app/scripts/make-engines-art.ts
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type EngineGroup, parseEngineStatus } from "@zoon/core";
import { create, type Font } from "fontkit";
import { docSections, documented, docView, GROUP_TITLES } from "../src/services/engine-docs.ts";
import { readCatalog } from "./catalog-plugin.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const FONT = "node_modules/@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2";

export const ART_FILES = { light: "docs/images/engines.svg", dark: "docs/images/engines-dark.svg" } as const;
export const README = "README.md";
export type Theme = keyof typeof ART_FILES;

/** The app's tokens (src/styles/tokens.css), the dial a grey that stands out on GitHub's background in each theme. */
const THEMES: Record<Theme, { ink: string; ink3: string; dial: string }> = {
  light: { ink: "#111214", ink3: "#5f6268", dial: "#e6e7e8" },
  dark: { ink: "#f1f1ef", ink3: "#93969b", dial: "#3a3d42" },
};

/** Each kind's rule: the OP-Z's dial colours (green, blue, yellow, red), master fx in the legend's grey (`ink3`). */
const RULES: Partial<Record<EngineGroup, string>> = {
  synth: "#19b06a",
  drum: "#3b7cf0",
  fx: "#f6c700",
  "tape fx": "#e8392c",
};

/** The two lines: the instrument and send-effect tracks, then the tape and master tracks. */
const LINES: readonly (readonly EngineGroup[])[] = [
  ["synth", "drum", "fx"],
  ["tape fx", "master fx"],
];

/**
 * A section, in px: its name, a `RULE` px rule, then its engines `ITEM` wide (wider when a name needs it), `ITEM_GAP`
 * apart: a `DIAL` dial with its `ICON` icon, the name under it. Sections `SECTION_GAP` apart, lines `LINE_GAP` apart.
 */
const LABEL_BASELINE = 10;
const RULE_Y = 17;
const RULE = 3;
const DIAL_Y = 30;
const DIAL = 58;
const ICON = 32;
const NAME_BASELINE = DIAL_Y + DIAL + 17;
const LINE_HEIGHT = DIAL_Y + DIAL + 19;
const ITEM = 70;
const ITEM_GAP = 4;
const SECTION_GAP = 24;
const LINE_GAP = 18;
/** The kind's name as the OP-Z's legend (`.label`), the engines' names as the engines page prints them. */
const LABEL = { id: "l", size: 11, wdth: 75, wght: 600, tracking: 0.06 };
const NAME = { id: "n", size: 12, wdth: 87.5, wght: 700, tracking: 0 };

type Style = typeof NAME;

export interface ArtEngine {
  name: string;
  kind: EngineGroup;
  icon?: string;
}

/** zoon's engines of the engines page, in its order: released, with a doc block and a `dist/` build (no community one). */
export function artEngines(enginesDir = resolve(ROOT, "engines")): ArtEngine[] {
  const zoon = readCatalog(enginesDir).filter((e) => !e.community);
  return docSections(documented(zoon).map(docView)).flatMap((s) =>
    s.engines.map((v) => ({ name: v.name, kind: v.group, icon: v.icon })),
  );
}

/** The released engines of the status table with no folder under engines/: the private ones, without internal/. */
export function missingReleased(enginesDir = resolve(ROOT, "engines")): string[] {
  const table = join(enginesDir, "README.md");
  if (!existsSync(table)) return [];
  const present = new Set(
    readdirSync(enginesDir).flatMap((folder) => {
      const plug = join(enginesDir, folder, "plug.json");
      if (!existsSync(plug)) return [];
      const name = (JSON.parse(readFileSync(plug, "utf8")) as { name?: unknown }).name;
      return typeof name === "string" ? [folder, name] : [folder];
    }),
  );
  return parseEngineStatus(readFileSync(table, "utf8"))
    .filter((r) => r.status === "released" && !present.has(r.engine))
    .map((r) => r.engine);
}

const num = (n: number) => String(Number(n.toFixed(2)));
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

let archivo: Font | undefined;
const instances = new Map<Style, Font>();
function fontFor(style: Style): Font {
  if (!archivo) {
    const font = create(readFileSync(resolve(ROOT, FONT)));
    if (!("layout" in font)) throw new Error(`${FONT} is a font collection`);
    archivo = font;
  }
  let instance = instances.get(style);
  if (!instance) {
    instance = archivo.getVariation({ wdth: style.wdth, wght: style.wght });
    instances.set(style, instance);
  }
  return instance;
}

/** A line of text as glyph uses: each glyph a path drawn once in <defs>, origin on its baseline. */
class Text {
  readonly defs = new Map<string, string>();

  measure(text: string, style: Style): number {
    const font = fontFor(style);
    const run = font.layout(text);
    const scale = style.size / font.unitsPerEm;
    return run.positions.reduce((w, p) => w + p.xAdvance * scale + style.tracking * style.size, 0);
  }

  draw(text: string, style: Style, x: number, baseline: number): string {
    const font = fontFor(style);
    const run = font.layout(text);
    const scale = style.size / font.unitsPerEm;
    let at = x;
    const uses: string[] = [];
    run.glyphs.forEach((glyph, i) => {
      const p = run.positions[i]!;
      const id = `${style.id}${glyph.id}`;
      if (!this.defs.has(id)) this.defs.set(id, glyphPath(glyph.path.commands, scale));
      if (glyph.path.commands.length) {
        uses.push(`<use href="#${id}" x="${num(at + p.xOffset * scale)}" y="${num(baseline - p.yOffset * scale)}"/>`);
      }
      at += p.xAdvance * scale + style.tracking * style.size;
    });
    return uses.join("");
  }
}

/** A glyph's outline in px, y down, origin on the baseline. */
function glyphPath(commands: ReadonlyArray<{ command: string; args: number[] }>, scale: number): string {
  const letters: Record<string, string> = {
    moveTo: "M",
    lineTo: "L",
    quadraticCurveTo: "Q",
    bezierCurveTo: "C",
    closePath: "Z",
  };
  return commands
    .map(({ command, args }) => {
      const points: string[] = [];
      for (let i = 0; i < args.length; i += 2) points.push(`${num(args[i]! * scale)} ${num(-args[i + 1]! * scale)}`);
      return letters[command] + points.join(" ");
    })
    .join("");
}

/**
 * An icon's shapes at x, y in `ink`: icons are one colour (greys by fill-opacity), so its colours are swapped for the
 * ink's, as the app's mask draws them (a <mask> would pixelate in Safari).
 */
function iconShapes(name: string, svg: string, x: number, y: number, ink: string): string {
  const root = /<svg\b([^>]*)>/.exec(svg)?.[1] ?? "";
  const [minX = 0, minY = 0, size = 120] = (/\sviewBox\s*=\s*["']([^"']+)["']/.exec(root)?.[1] ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const inked = (attrs: string) => attrs.replace(/\b(fill|stroke)="(?!none")[^"]*"/g, `$1="${ink}"`);
  // the root's own presentation attributes (fill-rule…) still apply to its shapes
  const inherited = root.replace(/\s(xmlns(:\w+)?|viewBox|width|height|x|y|fill)\s*=\s*("[^"]*"|'[^']*')/g, "").trim();
  const inner = inked(
    svg
      .replace(/^[\s\S]*?<svg[^>]*>/, "")
      .replace(/<\/svg>\s*$/, "")
      .replace(/<title>[\s\S]*?<\/title>/g, "")
      .replace(/\bid="([^"]+)"/g, `id="${name}-$1"`)
      .replace(/(url\(\s*['"]?#|href="#)/g, `$1${name}-`),
  );
  const k = ICON / size;
  const place = `translate(${num(x - minX * k)} ${num(y - minY * k)}) scale(${Number(k.toFixed(6))})`;
  return `<g transform="${place}" fill="${ink}"${inherited ? ` ${inked(inherited)}` : ""}>${inner}</g>`;
}

/** The art for `theme`: the kinds `engines` come in, on `LINES`, each line centred. */
export function renderEnginesArt(theme: Theme, engines: readonly ArtEngine[] = artEngines()): string {
  const c = THEMES[theme];
  const text = new Text();
  const kinds: Array<{ kind: EngineGroup; engines: ArtEngine[] }> = [];
  for (const e of engines) {
    const last = kinds.at(-1);
    if (last?.kind === e.kind) last.engines.push(e);
    else kinds.push({ kind: e.kind, engines: [e] });
  }
  const lines = LINES.map((line) => kinds.filter((k) => line.includes(k.kind))).filter((line) => line.length > 0);
  const item = Math.max(ITEM, ...engines.map((e) => Math.ceil(text.measure(e.name, NAME)) + 8));
  const sectionWidth = (n: number) => n * item + (n - 1) * ITEM_GAP;
  const lineWidth = (line: typeof kinds) =>
    line.reduce((w, k) => w + sectionWidth(k.engines.length), 0) + (line.length - 1) * SECTION_GAP;
  const width = Math.max(...lines.map(lineWidth));
  const height = lines.length * LINE_HEIGHT + (lines.length - 1) * LINE_GAP;

  const drawn = lines.flatMap((line, l) => {
    const y = l * (LINE_HEIGHT + LINE_GAP);
    let x = (width - lineWidth(line)) / 2;
    return line.map(({ kind, engines: list }) => {
      const w = sectionWidth(list.length);
      const rule = RULES[kind] ?? c.ink3;
      const head = [
        `<g fill="${c.ink3}">${text.draw(GROUP_TITLES[kind], LABEL, x, y + LABEL_BASELINE)}</g>`,
        `<rect x="${num(x)}" y="${y + RULE_Y}" width="${w}" height="${RULE}" fill="${rule}"/>`,
      ];
      const items = list.map((e, i) => {
        const cx = x + i * (item + ITEM_GAP) + item / 2;
        const cy = y + DIAL_Y + DIAL / 2;
        const icon = e.icon ? iconShapes(e.name, e.icon, cx - ICON / 2, cy - ICON / 2, c.ink) : "";
        const nameX = cx - text.measure(e.name, NAME) / 2;
        return [
          `<circle cx="${num(cx)}" cy="${num(cy)}" r="${DIAL / 2}" fill="${c.dial}"/>`,
          icon,
          `<g fill="${c.ink}">${text.draw(e.name, NAME, nameX, y + NAME_BASELINE)}</g>`,
        ].join("");
      });
      x += w + SECTION_GAP;
      return `<g>${head.join("")}${items.join("")}</g>`;
    });
  });

  const glyphs = [...text.defs].map(([id, d]) => `<path id="${id}" d="${d}"/>`);
  const list = kinds.map((k) => `${GROUP_TITLES[k.kind]}: ${k.engines.map((e) => e.name).join(", ")}.`).join(" ");
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title desc">`,
    `<title id="title">zoon's engines, by kind</title>`,
    `<desc id="desc">${xml(list)}</desc>`,
    `<defs>${glyphs.join("")}</defs>`,
    ...drawn,
    `</svg>`,
    "",
  ].join("\n");
}

/** `readme` with its engines badge (`img.shields.io/badge/engines-<count>-…`) counting `count` engines. */
export function withEngineCount(readme: string, count: number): string {
  return readme.replace(/(img\.shields\.io\/badge\/engines-)\d+-/, `$1${count}-`);
}

if (import.meta.main) {
  const missing = missingReleased();
  if (missing.length) {
    console.error(
      `the README's engines art needs every released engine: ${missing.join(", ")} missing from engines/ (npm run internal)`,
    );
    process.exit(3);
  }
  const engines = artEngines();
  for (const theme of Object.keys(ART_FILES) as Theme[]) {
    const file = resolve(ROOT, ART_FILES[theme]);
    writeFileSync(file, renderEnginesArt(theme, engines));
    console.log(file);
  }
  const readme = resolve(ROOT, README);
  const text = readFileSync(readme, "utf8");
  const counted = withEngineCount(text, engines.length);
  if (counted !== text) {
    writeFileSync(readme, counted);
    console.log(readme);
  }
}
