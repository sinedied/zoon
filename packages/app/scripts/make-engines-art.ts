/**
 * Draws the README's engines art, docs/images/engines.svg and engines-dark.svg (GitHub's light and dark themes): the
 * engines page's released engines as a spec sheet, a column per kind in its order (its title, its count, a heavy
 * rule), then each engine's icon and name, in the app's colours. The text is outlined from the app's Archivo
 * (fontkit), so it reads the same where the font can't load. It also sets the count of the README's engines badge.
 * opz catalog runs it after copying a release. Run: node packages/app/scripts/make-engines-art.ts
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { EngineGroup } from "@zoon/core";
import { create, type Font } from "fontkit";
import { docSections, documented, docView, GROUP_TITLES } from "../src/services/engine-docs.ts";
import { readCatalog } from "./catalog-plugin.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const FONT = "node_modules/@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2";

export const ART_FILES = { light: "docs/images/engines.svg", dark: "docs/images/engines-dark.svg" } as const;
export const README = "README.md";
export type Theme = keyof typeof ART_FILES;

/** The app's tokens (src/styles/tokens.css); the canvas stays transparent, on GitHub's own background. */
const THEMES: Record<Theme, { ink: string; ink3: string; rule: string }> = {
  light: { ink: "#111214", ink3: "#5f6268", rule: "#c3c5c8" },
  dark: { ink: "#f1f1ef", ink3: "#93969b", rule: "#2b2d31" },
};

/** A column, in px: its head (title, count, a 2 px rule), then a row per engine (8 px, the icon, 8 px, a 1 px rule). */
const COLUMN = 152;
const GAP = 20;
const HEAD_BASELINE = 14;
const HEAD_RULE = 25;
const HEAD = HEAD_RULE + 2;
const ICON = 24;
const ICON_GAP = 10;
const PAD = 8;
const ROW = PAD + ICON + PAD + 1;
/** The kind's title and the names as the engines page prints them, the count as the OP-Z's legend (`.label`). */
const TITLE = { id: "h", size: 16, wdth: 87.5, wght: 700, tracking: 0 };
const NAME = { id: "n", size: 14, wdth: 87.5, wght: 700, tracking: 0 };
const COUNT = { id: "c", size: 11, wdth: 75, wght: 600, tracking: 0.06 };

type Style = typeof NAME;

export interface ArtEngine {
  name: string;
  kind: EngineGroup;
  icon?: string;
}

/** The engines page's engines, in its order: released, with a doc block and a `dist/` build. */
export function artEngines(enginesDir = resolve(ROOT, "engines")): ArtEngine[] {
  return docSections(documented(readCatalog(enginesDir)).map(docView)).flatMap((s) =>
    s.engines.map((v) => ({ name: v.name, kind: v.group, icon: v.icon })),
  );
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

/** The art for `theme`: a column per kind, in the order `engines` come in. */
export function renderEnginesArt(theme: Theme, engines: readonly ArtEngine[] = artEngines()): string {
  const c = THEMES[theme];
  const text = new Text();
  const kinds: Array<{ kind: EngineGroup; engines: ArtEngine[] }> = [];
  for (const e of engines) {
    const last = kinds.at(-1);
    if (last?.kind === e.kind) last.engines.push(e);
    else kinds.push({ kind: e.kind, engines: [e] });
  }
  const width = kinds.length * COLUMN + (kinds.length - 1) * GAP;
  const height = HEAD + Math.max(...kinds.map((k) => k.engines.length)) * ROW;
  const name = fontFor(NAME);
  // the name's caps centred on the icon
  const nameBaseline = PAD + ICON / 2 + ((name.capHeight / name.unitsPerEm) * NAME.size) / 2;

  const columns = kinds.map(({ kind, engines: list }, i) => {
    const x = i * (COLUMN + GAP);
    const count = String(list.length);
    const head = [
      `<g fill="${c.ink}">${text.draw(GROUP_TITLES[kind], TITLE, x, HEAD_BASELINE)}</g>`,
      `<g fill="${c.ink3}">${text.draw(count, COUNT, x + COLUMN - text.measure(count, COUNT), HEAD_BASELINE)}</g>`,
      `<rect x="${x}" y="${HEAD_RULE}" width="${COLUMN}" height="2" fill="${c.ink}"/>`,
    ];
    const rows = list.map((e, row) => {
      const y = HEAD + row * ROW;
      const iconY = y + PAD;
      const icon = e.icon
        ? iconShapes(e.name, e.icon, x, iconY, c.ink)
        : `<rect x="${num(x + 0.5)}" y="${num(iconY + 0.5)}" width="${ICON - 1}" height="${ICON - 1}" fill="none" stroke="${c.rule}" stroke-dasharray="3 3"/>`;
      return [
        icon,
        `<g fill="${c.ink}">${text.draw(e.name, NAME, x + ICON + ICON_GAP, y + nameBaseline)}</g>`,
        `<rect x="${x}" y="${y + ROW - 1}" width="${COLUMN}" height="1" fill="${c.rule}"/>`,
      ].join("");
    });
    return `<g>${head.join("")}${rows.join("")}</g>`;
  });

  const glyphs = [...text.defs].map(([id, d]) => `<path id="${id}" d="${d}"/>`);
  const list = kinds.map((k) => `${GROUP_TITLES[k.kind]}: ${k.engines.map((e) => e.name).join(", ")}.`).join(" ");
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title desc">`,
    `<title id="title">zoon's engines, by kind</title>`,
    `<desc id="desc">${xml(list)}</desc>`,
    `<defs>${glyphs.join("")}</defs>`,
    ...columns,
    `</svg>`,
    "",
  ].join("\n");
}

/** `readme` with its engines badge (`img.shields.io/badge/engines-<count>-…`) counting `count` engines. */
export function withEngineCount(readme: string, count: number): string {
  return readme.replace(/(img\.shields\.io\/badge\/engines-)\d+-/, `$1${count}-`);
}

if (import.meta.main) {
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
