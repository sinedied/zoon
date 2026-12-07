/**
 * Draws the README's engines art, docs/images/engines.svg and engines-dark.svg (GitHub's light and dark themes): the
 * engines page's released engines, in its order, as pills of icon, name and kind, in the app's colours. The text is
 * outlined from the app's Archivo (fontkit), so it reads the same where the font can't load. opz catalog runs it
 * after copying a release. Run: node packages/app/scripts/make-engines-art.ts
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { create, type Font } from "fontkit";
import { docSections, documented, docView } from "../src/services/engine-docs.ts";
import { readCatalog } from "./catalog-plugin.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const FONT = "node_modules/@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2";

export const ART_FILES = { light: "docs/images/engines.svg", dark: "docs/images/engines-dark.svg" } as const;
export type Theme = keyof typeof ART_FILES;

/** The app's tokens (src/styles/tokens.css); the canvas stays transparent, on GitHub's own background. */
const THEMES: Record<Theme, { surface: string; rule: string; ink: string; ink3: string }> = {
  light: { surface: "#f4f4f3", rule: "#c3c5c8", ink: "#111214", ink3: "#5f6268" },
  dark: { surface: "#151618", rule: "#2b2d31", ink: "#f1f1ef", ink3: "#93969b" },
};

/** A pill, in px: the icon with `PAD` around it, then the name over the kind, centred on the icon. */
const COLUMNS = 5;
const GAP = 10;
const ICON = 32;
const PAD = 10;
const PAD_END = 14;
const HEIGHT = ICON + 2 * PAD;
const RADIUS = 10;
/** The name as the engines page prints it, the kind as the OP-Z's legend (`.label`). */
const NAME = { id: "n", size: 15, wdth: 87.5, wght: 700, tracking: 0 };
const KIND = { id: "k", size: 11, wdth: 75, wght: 600, tracking: 0.06 };
/** The name's baseline to the kind's. */
const LEADING = 15;

type Style = typeof NAME;

export interface ArtEngine {
  name: string;
  kind: string;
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

/** An icon as a mask at x, y, as the app draws it: its shapes' alpha, whatever colours the file uses. */
function iconMask(name: string, svg: string, x: number, y: number): string {
  const root = /<svg\b([^>]*)>/.exec(svg)?.[1] ?? "";
  const [minX = 0, minY = 0, size = 120] = (/\sviewBox\s*=\s*["']([^"']+)["']/.exec(root)?.[1] ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  // the root's own presentation attributes (fill-rule…) still apply to its shapes
  const inherited = root.replace(/\s(xmlns(:\w+)?|viewBox|width|height|x|y)\s*=\s*("[^"]*"|'[^']*')/g, "").trim();
  const inner = svg
    .replace(/^[\s\S]*?<svg[^>]*>/, "")
    .replace(/<\/svg>\s*$/, "")
    .replace(/<title>[\s\S]*?<\/title>/g, "")
    .replace(/\bid="([^"]+)"/g, `id="${name}-$1"`)
    .replace(/(url\(\s*['"]?#|href="#)/g, `$1${name}-`);
  const k = ICON / size;
  const place = `translate(${num(x - minX * k)} ${num(y - minY * k)}) scale(${Number(k.toFixed(6))})`;
  return `<mask id="icon-${name}" mask-type="alpha" maskUnits="userSpaceOnUse" x="${num(x)}" y="${num(y)}" width="${ICON}" height="${ICON}"><g transform="${place}"${inherited ? ` ${inherited}` : ""}>${inner}</g></mask>`;
}

/** The art for `theme`: equal pills, `COLUMNS` to a row, the last row centred. */
export function renderEnginesArt(theme: Theme, engines: readonly ArtEngine[] = artEngines()): string {
  const c = THEMES[theme];
  const text = new Text();
  const textX = PAD + ICON + PAD;
  const widest = Math.max(...engines.flatMap((e) => [text.measure(e.name, NAME), text.measure(e.kind, KIND)]));
  const pill = Math.ceil(textX + widest + PAD_END);
  const columns = Math.min(COLUMNS, engines.length);
  const rows = Math.ceil(engines.length / columns);
  const width = columns * pill + (columns - 1) * GAP;
  const height = rows * HEIGHT + (rows - 1) * GAP;

  // the name's cap height to the kind's baseline, centred on the pill
  const name = fontFor(NAME);
  const cap = (name.capHeight / name.unitsPerEm) * NAME.size;
  const nameBaseline = (HEIGHT - cap - LEADING) / 2 + cap;

  const masks: string[] = [];
  const pills = engines.map((e, i) => {
    const row = Math.floor(i / columns);
    const inRow = Math.min(columns, engines.length - row * columns);
    const x = (width - (inRow * pill + (inRow - 1) * GAP)) / 2 + (i % columns) * (pill + GAP);
    const y = row * (HEIGHT + GAP);
    const iconX = x + PAD;
    const iconY = y + PAD;
    let icon: string;
    if (e.icon) {
      masks.push(iconMask(e.name, e.icon, iconX, iconY));
      icon = `<rect x="${num(iconX)}" y="${num(iconY)}" width="${ICON}" height="${ICON}" fill="${c.ink}" mask="url(#icon-${e.name})"/>`;
    } else {
      icon = `<rect x="${num(iconX + 0.5)}" y="${num(iconY + 0.5)}" width="${ICON - 1}" height="${ICON - 1}" fill="none" stroke="${c.rule}" stroke-dasharray="3 3"/>`;
    }
    return [
      `<g>`,
      `<rect x="${num(x + 0.5)}" y="${num(y + 0.5)}" width="${pill - 1}" height="${HEIGHT - 1}" rx="${RADIUS - 0.5}" fill="${c.surface}" stroke="${c.rule}"/>`,
      icon,
      `<g fill="${c.ink}">${text.draw(e.name, NAME, x + textX, y + nameBaseline)}</g>`,
      `<g fill="${c.ink3}">${text.draw(e.kind, KIND, x + textX, y + nameBaseline + LEADING)}</g>`,
      `</g>`,
    ].join("");
  });

  const glyphs = [...text.defs].map(([id, d]) => `<path id="${id}" d="${d}"/>`);
  const list = engines.map((e) => `${e.name} (${e.kind})`).join(", ");
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title desc">`,
    `<title id="title">zoon's engines</title>`,
    `<desc id="desc">${xml(list)}.</desc>`,
    `<defs>${glyphs.join("")}${masks.join("")}</defs>`,
    ...pills,
    `</svg>`,
    "",
  ].join("\n");
}

if (import.meta.main) {
  const engines = artEngines();
  for (const theme of Object.keys(ART_FILES) as Theme[]) {
    const file = resolve(ROOT, ART_FILES[theme]);
    writeFileSync(file, renderEnginesArt(theme, engines));
    console.log(file);
  }
}
