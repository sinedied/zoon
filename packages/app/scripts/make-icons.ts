/**
 * Generates the app icons (public/icon-{180,192,512}.png) from docs/icons/app-icon.svg: the yellow dial on a black
 * square, full bleed so the same file works as a maskable icon (the dial sits inside the safe zone) and as the iOS
 * home-screen icon. No dependencies: the SVG's few shapes (rect, filled or stroked circle, paths of lines and arcs)
 * are flattened to polygons, scan-converted with anti-aliasing and encoded as PNG with node:zlib.
 * Run: node packages/app/scripts/make-icons.ts
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";

type Point = [number, number];
type Rgb = [number, number, number];
interface Shape {
  color: Rgb;
  evenOdd: boolean;
  rings: Point[][];
}

const SOURCE = resolve(import.meta.dirname, "../../../docs/icons/app-icon.svg");
const SEGMENTS = 720;
const SUBROWS = 16;

function rgb(color: string): Rgb {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!m) throw new Error(`unsupported colour: ${color}`);
  return [Number.parseInt(m[1], 16), Number.parseInt(m[2], 16), Number.parseInt(m[3], 16)];
}

function circle(cx: number, cy: number, r: number): Point[] {
  return Array.from({ length: SEGMENTS }, (_, i): Point => {
    const t = (i / SEGMENTS) * Math.PI * 2;
    return [cx + r * Math.cos(t), cy + r * Math.sin(t)];
  });
}

/** SVG elliptical arc from `p0` to `p1` as points (endpoint to centre parameterisation, SVG spec B.2.4). */
function arc(p0: Point, rx: number, ry: number, deg: number, large: boolean, sweep: boolean, p1: Point): Point[] {
  const phi = (deg * Math.PI) / 180;
  const [cos, sin] = [Math.cos(phi), Math.sin(phi)];
  const dx = (p0[0] - p1[0]) / 2;
  const dy = (p0[1] - p1[1]) / 2;
  const x1 = cos * dx + sin * dy;
  const y1 = -sin * dx + cos * dy;
  const scale = Math.max(1, Math.sqrt((x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)));
  rx *= scale;
  ry *= scale;
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / (rx * rx * y1 * y1 + ry * ry * x1 * x1)));
  const cx1 = (k * rx * y1) / ry;
  const cy1 = (-k * ry * x1) / rx;
  const cx = cos * cx1 - sin * cy1 + (p0[0] + p1[0]) / 2;
  const cy = sin * cx1 + cos * cy1 + (p0[1] + p1[1]) / 2;
  const angle = (ux: number, uy: number) => Math.atan2(uy, ux);
  const t0 = angle((x1 - cx1) / rx, (y1 - cy1) / ry);
  let dt = angle((-x1 - cx1) / rx, (-y1 - cy1) / ry) - t0;
  if (sweep && dt < 0) dt += Math.PI * 2;
  if (!sweep && dt > 0) dt -= Math.PI * 2;
  const n = Math.max(2, Math.ceil((Math.abs(dt) / (Math.PI * 2)) * SEGMENTS));
  return Array.from({ length: n }, (_, i): Point => {
    const t = t0 + (dt * (i + 1)) / n;
    const [ex, ey] = [rx * Math.cos(t), ry * Math.sin(t)];
    return [cos * ex - sin * ey + cx, sin * ex + cos * ey + cy];
  });
}

/** Path data with M, L, H, V, A and Z (absolute or relative) as closed rings. */
function pathRings(d: string): Point[][] {
  const tokens = d.match(/[MLHVAZ]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? [];
  const rings: Point[][] = [];
  let ring: Point[] = [];
  let at: Point = [0, 0];
  let command = "";
  let i = 0;
  const num = () => Number(tokens[i++]);
  while (i < tokens.length) {
    if (/^[a-z]$/i.test(tokens[i])) command = tokens[i++];
    const rel = command === command.toLowerCase();
    const base = (p: Point): Point => (rel ? [at[0] + p[0], at[1] + p[1]] : p);
    switch (command.toUpperCase()) {
      case "M":
        if (ring.length) rings.push(ring);
        at = base([num(), num()]);
        ring = [at];
        command = rel ? "l" : "L";
        break;
      case "L":
        at = base([num(), num()]);
        ring.push(at);
        break;
      case "H":
        at = [rel ? at[0] + num() : num(), at[1]];
        ring.push(at);
        break;
      case "V":
        at = [at[0], rel ? at[1] + num() : num()];
        ring.push(at);
        break;
      case "A": {
        const [rx, ry, deg, large, sweep] = [num(), num(), num(), num(), num()];
        const to = base([num(), num()]);
        ring.push(...arc(at, rx, ry, deg, large !== 0, sweep !== 0, to));
        at = to;
        break;
      }
      case "Z":
        if (ring.length) rings.push(ring);
        at = ring[0] ?? at;
        ring = [];
        break;
      default:
        throw new Error(`unsupported path command: ${command}`);
    }
  }
  if (ring.length) rings.push(ring);
  return rings;
}

/** The shapes of the icon SVG in paint order, and its viewBox width. */
function parse(svg: string): { width: number; shapes: Shape[] } {
  const shapes: Shape[] = [];
  const fills: string[] = ["#000000"];
  let width = 0;
  for (const [, close, tag, rest] of svg.matchAll(/<(\/?)(\w+)([^>]*)>/g)) {
    const a = Object.fromEntries([...rest.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    const fill = a.fill ?? fills[fills.length - 1];
    const n = (key: string) => Number(a[key] ?? 0);
    if (tag === "g") {
      if (close) fills.pop();
      else if (!rest.trim().endsWith("/")) fills.push(fill);
    } else if (tag === "svg" && !close) {
      width = Number(a.viewBox.split(/\s+/)[2]);
    } else if (tag === "rect") {
      const [x, y, w, h] = [n("x"), n("y"), n("width"), n("height")];
      const rect: Point[] = [
        [x, y],
        [x + w, y],
        [x + w, y + h],
        [x, y + h],
      ];
      shapes.push({ color: rgb(fill), evenOdd: false, rings: [rect] });
    } else if (tag === "circle") {
      const [cx, cy, r] = [n("cx"), n("cy"), n("r")];
      if (fill !== "none") shapes.push({ color: rgb(fill), evenOdd: false, rings: [circle(cx, cy, r)] });
      if (a.stroke && a.stroke !== "none") {
        const half = n("stroke-width") / 2;
        const rings = [circle(cx, cy, r + half), circle(cx, cy, r - half)];
        shapes.push({ color: rgb(a.stroke), evenOdd: true, rings });
      }
    } else if (tag === "path") {
      shapes.push({ color: rgb(fill), evenOdd: a["fill-rule"] === "evenodd", rings: pathRings(a.d) });
    }
  }
  return { width, shapes };
}

function addSpan(row: Float32Array, from: number, to: number, weight: number) {
  const a = Math.max(0, from);
  const b = Math.min(row.length, to);
  if (b <= a) return;
  const ia = Math.floor(a);
  const ib = Math.floor(b);
  if (ia === ib) {
    row[ia] += (b - a) * weight;
    return;
  }
  row[ia] += (ia + 1 - a) * weight;
  for (let x = ia + 1; x < ib; x++) row[x] += weight;
  if (ib < row.length) row[ib] += (b - ib) * weight;
}

/** Anti-aliased coverage (0..1) of a shape: exact horizontally, SUBROWS samples vertically. */
function coverage(shape: Shape, size: number, scale: number): Float32Array {
  const edges: number[][] = [];
  for (const ring of shape.rings) {
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length];
      if (p[1] !== q[1]) edges.push([p[0] * scale, p[1] * scale, q[0] * scale, q[1] * scale]);
    });
  }
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const row = out.subarray(y * size, (y + 1) * size);
    for (let s = 0; s < SUBROWS; s++) {
      const sy = y + (s + 0.5) / SUBROWS;
      const crossings: Array<[number, number]> = [];
      for (const [x0, y0, x1, y1] of edges) {
        if ((y0 <= sy && y1 > sy) || (y1 <= sy && y0 > sy)) {
          crossings.push([x0 + ((sy - y0) * (x1 - x0)) / (y1 - y0), y1 > y0 ? 1 : -1]);
        }
      }
      crossings.sort((p, q) => p[0] - q[0]);
      let winding = 0;
      for (let i = 0; i < crossings.length - 1; i++) {
        winding += shape.evenOdd ? 1 : crossings[i][1];
        const inside = shape.evenOdd ? winding % 2 === 1 : winding !== 0;
        if (inside) addSpan(row, crossings[i][0], crossings[i + 1][0], 1 / SUBROWS);
      }
    }
  }
  return out;
}

function render(svg: string, size: number): Uint8Array {
  const { width, shapes } = parse(svg);
  const pixels = new Float32Array(size * size * 3);
  for (const shape of shapes) {
    const cover = coverage(shape, size, size / width);
    for (let i = 0; i < cover.length; i++) {
      const c = Math.min(1, cover[i]);
      if (c <= 0) continue;
      for (let k = 0; k < 3; k++) pixels[i * 3 + k] += (shape.color[k] - pixels[i * 3 + k]) * c;
    }
  }
  const raw = new Uint8Array(size * (1 + size * 3));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size * 3; x++) raw[y * (1 + size * 3) + 1 + x] = Math.round(pixels[y * size * 3 + x]);
  }
  return png(size, size, raw);
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function png(width: number, height: number, raw: Uint8Array): Uint8Array {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8);
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const svg = readFileSync(SOURCE, "utf8");
for (const size of [180, 192, 512]) {
  const file = resolve(import.meta.dirname, `../public/icon-${size}.png`);
  writeFileSync(file, render(svg, size));
  console.log(`wrote ${file}`);
}
