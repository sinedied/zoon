// Shape helpers for OP-Z engine icons: a 120x120 viewBox, one colour, greys through fill-opacity.
// Import it from a generator script kept in the session folder:
//
//   import { write, stack, line, circle, LG } from "<repo>/.agents/skills/opz-engine-docs/scripts/shapes.mjs";
//   write("c_knob.svg", "nioh", stack([[null, line([60, 60], [60, 30], 8)], [LG, circle(60, 60, 40)]]));
//
// Shapes are Skia paths (pathkit-wasm), combined with union/inter/diff into flat outlines. Every helper returns a new
// path and leaves its arguments as they were. Points are [x, y]. `node shapes.mjs out.svg` writes a sample icon.
import fs from "node:fs";
import { createRequire } from "node:module";
import PathKitInit from "pathkit-wasm/bin/pathkit.js";

const require = createRequire(import.meta.url);
// Node's fetch can't load a file path, so the wasm is handed over as bytes.
export const PK = await PathKitInit({ wasmBinary: fs.readFileSync(require.resolve("pathkit-wasm/bin/pathkit.wasm")) });

export const LG = 0.72; // the light grey; null = full ink
export const DG = 0.4; // the dark grey
export const K = 0.5523; // cubic handle length of a quarter circle

const CAPS = { butt: PK.StrokeCap.BUTT, round: PK.StrokeCap.ROUND, square: PK.StrokeCap.SQUARE };
const JOINS = { miter: PK.StrokeJoin.MITER, round: PK.StrokeJoin.ROUND, bevel: PK.StrokeJoin.BEVEL };

/** A number with at most one decimal. */
export const f = (v) => {
  const s = v.toFixed(1).replace(/\.0$/, "");
  return s === "-0" ? "0" : s;
};

/**
 * A path's SVG `d`, rounded to one decimal. Skia strokes round ends and joins as conics (circular arcs), which SVG
 * lacks: each becomes one cubic, with the handle ratio of the standard circular-arc fit, 4w / 3(1 + w).
 */
export function pathD(path) {
  const pt = (x, y) => `${f(x)} ${f(y)}`;
  let x0 = 0;
  let y0 = 0;
  return path
    .toCmds()
    .map(([verb, ...a]) => {
      const end = a.length >= 2 ? a.slice(verb === PK.CONIC_VERB ? -3 : -2) : null;
      let d;
      if (verb === PK.MOVE_VERB) d = `M${pt(a[0], a[1])}`;
      else if (verb === PK.LINE_VERB) d = `L${pt(a[0], a[1])}`;
      else if (verb === PK.QUAD_VERB) d = `Q${pt(a[0], a[1])} ${pt(a[2], a[3])}`;
      else if (verb === PK.CUBIC_VERB) d = `C${pt(a[0], a[1])} ${pt(a[2], a[3])} ${pt(a[4], a[5])}`;
      else if (verb === PK.CONIC_VERB) {
        const k = (4 * a[4]) / (3 * (1 + a[4]));
        const c1 = pt(x0 + k * (a[0] - x0), y0 + k * (a[1] - y0));
        const c2 = pt(a[2] + k * (a[0] - a[2]), a[3] + k * (a[1] - a[3]));
        d = `C${c1} ${c2} ${pt(a[2], a[3])}`;
      } else d = "Z";
      if (end) [x0, y0] = end;
      return d;
    })
    .join("");
}

// --- shapes ----------------------------------------------------------------------------------------------------------

/** Closed polygon, each corner rounded by a quadratic of its radius. */
export function rpoly(pts, radii) {
  const p = PK.NewPath();
  const n = pts.length;
  const cut = (a, b, r) => {
    const t = Math.min(r / Math.hypot(b[0] - a[0], b[1] - a[1]), 0.5);
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  };
  pts.forEach((cur, i) => {
    const a = cut(cur, pts[(i - 1 + n) % n], radii[i]);
    const b = cut(cur, pts[(i + 1) % n], radii[i]);
    if (i === 0) p.moveTo(...a);
    else p.lineTo(...a);
    p.quadTo(cur[0], cur[1], b[0], b[1]);
  });
  return p.close();
}

const radii = (r, n) => (Array.isArray(r) ? r : Array(n).fill(r));

/** Closed polygon; r: one corner radius or one per corner. */
export const poly = (pts, r = 0) => rpoly(pts, radii(r, pts.length)).simplify();

/** r: one radius or [top-left, top-right, bottom-right, bottom-left]. */
export const rect = (x0, y0, x1, y1, r = 0) =>
  rpoly(
    [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ],
    radii(r, 4),
  );

export function circle(cx, cy, r) {
  const k = K * r;
  return PK.NewPath()
    .moveTo(cx + r, cy)
    .cubicTo(cx + r, cy + k, cx + k, cy + r, cx, cy + r)
    .cubicTo(cx - k, cy + r, cx - r, cy + k, cx - r, cy)
    .cubicTo(cx - r, cy - k, cx - k, cy - r, cx, cy - r)
    .cubicTo(cx + k, cy - r, cx + r, cy - k, cx + r, cy)
    .close();
}

/** Points along an ellipse rotated by deg, from angle a0 to a1: an arc to stroke() or poly(). */
export function ell(cx, cy, rx, ry, deg = 0, a0 = 0, a1 = 360, n = 180) {
  const c = Math.cos((deg * Math.PI) / 180);
  const s = Math.sin((deg * Math.PI) / 180);
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
    const x = rx * Math.cos(t);
    const y = ry * Math.sin(t);
    return [cx + c * x - s * y, cy + s * x + c * y];
  });
}

export const ellipse = (cx, cy, rx, ry, deg = 0) => poly(ell(cx, cy, rx, ry, deg).slice(0, -1));

/** A polyline of width w as a filled outline. cap: butt, round or square; join: miter, round or bevel. */
export function stroke(pts, w, { cap = "round", join = "round", closed = false } = {}) {
  const p = PK.NewPath().moveTo(...pts[0]);
  for (const q of pts.slice(1)) p.lineTo(...q);
  if (closed) p.close();
  return p.stroke({ width: w, cap: CAPS[cap], join: JOINS[join], miter_limit: 4 }).simplify();
}

export const line = (a, b, w) => stroke([a, b], w);

// --- booleans and transforms -----------------------------------------------------------------------------------------

export const union = (...ps) => ps.slice(1).reduce((out, q) => PK.MakeFromOp(out, q, PK.PathOp.UNION), ps[0].copy());
export const inter = (a, b) => PK.MakeFromOp(a, b, PK.PathOp.INTERSECT);
export const diff = (a, b) => PK.MakeFromOp(a, b, PK.PathOp.DIFFERENCE);

/**
 * Rotates by deg and scales by s about (cx, cy), then moves by (dx, dy). Strokes scale too: redraw them at their width
 * instead of scaling when the icon's line widths must match.
 */
export function xf(path, deg = 0, s = 1, cx = 60, cy = 60, dx = 0, dy = 0) {
  const c = Math.cos((deg * Math.PI) / 180) * s;
  const si = Math.sin((deg * Math.PI) / 180) * s;
  const tx = cx - c * cx + si * cy + dx;
  const ty = cy - si * cx - c * cy + dy;
  return path.copy().transform(c, -si, tx, si, c, ty, 0, 0, 1);
}

/** The outline pushed out by g on every side. */
export const grow = (path, g) =>
  union(
    path,
    path
      .copy()
      .stroke({ width: 2 * g, cap: CAPS.round, join: JOINS.round, miter_limit: 4 })
      .simplify(),
  );

/**
 * Layers front to back as [opacity, path]. Each is cut by everything in front of it plus a gap, so no two shades
 * overlap (overlapping translucent paths add up into darker seams). Returns them back to front.
 */
export function stack(layers, gap = 2.6) {
  const out = [];
  let front = null;
  for (const [o, p] of layers) {
    out.push([o, front ? diff(p, grow(front, gap)) : p]);
    front = front ? union(front, p) : p;
  }
  return out.reverse();
}

// --- output ----------------------------------------------------------------------------------------------------------

/**
 * Writes [opacity, path] layers, back to front, as an icon SVG; prints its path and size. Skia's booleans don't orient
 * a hole against its outline, so each layer is simplified (no overlapping contours) and filled even-odd.
 */
export function write(out, title, layers) {
  const body = layers
    .map(([o, p]) => `<path${o == null ? "" : ` fill-opacity="${o}"`} d="${pathD(p.copy().simplify())}"/>`)
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" fill-rule="evenodd"><title>${title}</title>${body}</svg>\n`;
  fs.writeFileSync(out, svg);
  const size = Buffer.byteLength(svg);
  console.log(out, size, "bytes");
  if (size > 16384) console.error(`${out}: over the 16 KB limit`);
}

if (import.meta.main) {
  // A knob: a light ring, a full-ink pointer and centre, a dark scale of ticks behind.
  const ticks = union(...[-135, -90, -45, 0, 45, 90, 135].map((a) => xf(line([60, 8], [60, 14], 3), a)));
  const knob = stack([
    [null, union(line([60, 60], [60, 26], 8), circle(60, 60, 9))],
    [LG, circle(60, 60, 38)],
    [DG, ticks],
  ]);
  write(process.argv[2] ?? "shapes-demo.svg", "demo", knob);
}
