/**
 * Dependency-free PNG plots for `opz ab` reports: line plots (spectra, envelopes, pitch tracks, decay curves) and
 * bars (per-band dB differences), drawn into an RGB raster with an embedded 5×8 bitmap font and encoded with
 * node:zlib.
 */

import { deflateSync } from "node:zlib";

/** One data series: points (x[i], y[i]); non-finite values break the line and are not drawn. */
export interface Series {
  name: string;
  x: ArrayLike<number>;
  y: ArrayLike<number>;
  /** "#rrggbb"; defaults to the next {@link PALETTE} colour. */
  color?: string;
  dashed?: boolean;
  /** "bars" draws a bar from y = 0 at each x; several bar series sit side by side. Default "line". */
  style?: "line" | "bars";
}

export interface PlotOptions {
  title: string;
  xLabel: string;
  yLabel: string;
  series: Series[];
  /** Logarithmic x axis (ticks at 1, 2, 5 × 10ⁿ; x ≤ 0 is not drawn). */
  xLog?: boolean;
  /** Axis ranges; by default the data's extent (x) and a padded, rounded extent (y). */
  xRange?: [number, number];
  yRange?: [number, number];
  /** Image size in pixels (default 960 × 480). */
  width?: number;
  height?: number;
}

/** Default series colours: blue, red, green, orange, purple, teal. */
export const PALETTE = ["#1f6fd1", "#d6372b", "#2a9d4b", "#e8890c", "#8a4fc7", "#1aa3b8"] as const;

type Rgb = [number, number, number];

interface Raster {
  width: number;
  height: number;
  px: Uint8Array;
}

const TEXT: Rgb = [34, 34, 34];
const MUTED: Rgb = [90, 90, 90];
const FRAME: Rgb = [85, 85, 85];
const GRID: Rgb = [221, 221, 221];
const GRID_MINOR: Rgb = [240, 240, 240];
const ZERO: Rgb = [150, 150, 150];
const WHITE: Rgb = [255, 255, 255];

/** Half the line width in pixels (lines are about 2.2 px wide). */
const LINE_HALF_WIDTH = 1.1;
const DASH_ON = 7;
const DASH_PERIOD = 12;
/** Text scale: the 5×8 glyphs drawn at 2×. */
const SCALE = 2;

/** Renders a line (and bar) plot as PNG bytes. */
export function linePlot(o: PlotOptions): Uint8Array {
  const width = Math.max(64, Math.round(o.width ?? 960));
  const height = Math.max(64, Math.round(o.height ?? 480));
  const img: Raster = { width, height, px: new Uint8Array(width * height * 3).fill(255) };
  const log = !!o.xLog;
  const series = o.series.map((s, i) => ({ ...s, rgb: parseColor(s.color ?? PALETTE[i % PALETTE.length]) }));
  const bars = series.filter((s) => s.style === "bars");
  const fx = (v: number) => (log ? Math.log10(v) : v);

  const [xLo, xHi] = xExtent(o, log, bars);
  const [yLo, yHi, yTicks] = yExtent(o, log, xLo, xHi, bars.length > 0, height);

  const lineH = 8 * SCALE;
  const top = 14 + lineH + 14;
  const bottom = height - (6 + lineH + 10 + lineH + 12);
  const ph = Math.max(8, bottom - top);
  const yLabels = yTicks.values.map((v) => formatTick(v, yTicks.step ?? v));
  const yLabelW = Math.max(0, ...yLabels.map((s) => textWidth(s)));
  const left = 12 + lineH + 10 + yLabelW + 8;
  const right = width - 24;
  const pw = Math.max(8, right - left);
  const toX = (v: number) => ((fx(v) - fx(xLo)) / (fx(xHi) - fx(xLo))) * pw;
  const toY = (v: number) => ph - ((v - yLo) / (yHi - yLo)) * ph;

  const xTicks = bars.length
    ? barTicks(bars, log, xLo, xHi)
    : log
      ? logTicks(xLo, xHi, pw)
      : linearTicks(xLo, xHi, Math.max(2, pw / 110));
  for (const v of xTicks.minor) vline(img, left + Math.round(toX(v)), top, top + ph, GRID_MINOR);
  for (const v of yTicks.values) hline(img, left, left + pw, top + Math.round(toY(v)), GRID);
  for (const v of xTicks.values) vline(img, left + Math.round(toX(v)), top, top + ph, GRID);
  if (yLo < 0 && yHi > 0) hline(img, left, left + pw, top + Math.round(toY(0)), ZERO);

  drawBars(img, bars, { left, top, pw, ph }, toX, toY, Math.min(Math.max(0, yLo), yHi), log);
  const cov = new Float32Array(pw * ph);
  for (const s of series) if (s.style !== "bars") drawLine(img, cov, s, s.rgb, { left, top, pw, ph }, toX, toY, log);

  rectOutline(img, left - 1, top - 1, left + pw, top + ph, FRAME);
  yTicks.values.forEach((v, i) => {
    const y = top + Math.round(toY(v));
    hline(img, left - 6, left - 1, y, FRAME);
    const label = yLabels[i];
    drawText(img, label, left - 9 - textWidth(label), y - lineH / 2, TEXT);
  });
  let lastRight = Number.NEGATIVE_INFINITY;
  for (const v of xTicks.values) {
    const x = left + Math.round(toX(v));
    vline(img, x, top + ph, top + ph + 6, FRAME);
    const label = formatTick(v, xTicks.step ?? v);
    const w = textWidth(label);
    const x0 = Math.min(width - 2 - w, Math.max(2, x - w / 2));
    if (x0 < lastRight + 10) continue;
    drawText(img, label, x0, top + ph + 10, TEXT);
    lastRight = x0 + w;
  }
  drawText(img, o.xLabel, left + pw / 2 - textWidth(o.xLabel) / 2, height - 12 - lineH, MUTED);
  drawText(img, o.yLabel, 12, top + ph / 2 + textWidth(o.yLabel) / 2, MUTED, true);
  drawText(img, o.title, Math.max(4, width / 2 - textWidth(o.title) / 2), 14, TEXT);
  drawLegend(img, series, { left, top, pw, ph });
  return encodePng(img);
}

interface Area {
  left: number;
  top: number;
  pw: number;
  ph: number;
}

type Painted = Series & { rgb: Rgb };

function finitePoints(s: Series, log: boolean, each: (x: number, y: number) => void): void {
  const n = Math.min(s.x.length, s.y.length);
  for (let i = 0; i < n; i++) {
    const x = s.x[i];
    const y = s.y[i];
    if (Number.isFinite(x) && Number.isFinite(y) && (!log || x > 0)) each(x, y);
  }
}

function xExtent(o: PlotOptions, log: boolean, bars: Series[]): [number, number] {
  if (o.xRange) return checkRange(o.xRange, "x", log);
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const s of o.series) {
    finitePoints(s, log, (x) => {
      lo = Math.min(lo, x);
      hi = Math.max(hi, x);
    });
  }
  if (lo > hi) return log ? [10, 10000] : [0, 1];
  if (lo === hi) return log ? [lo / 2, hi * 2] : [lo - Math.max(0.5, Math.abs(lo) * 0.1), hi + Math.max(0.5, hi * 0.1)];
  const xs = [...new Set(bars.flatMap((s) => collect(s, log)))].map((v) => (log ? Math.log10(v) : v));
  if (xs.length > 1) {
    xs.sort((a, b) => a - b);
    let gap = Number.POSITIVE_INFINITY;
    for (let i = 1; i < xs.length; i++) gap = Math.min(gap, xs[i] - xs[i - 1]);
    return log ? [lo / 10 ** (gap / 2), hi * 10 ** (gap / 2)] : [lo - gap / 2, hi + gap / 2];
  }
  return [lo, hi];
}

function collect(s: Series, log: boolean): number[] {
  const xs: number[] = [];
  finitePoints(s, log, (x) => xs.push(x));
  return xs;
}

function yExtent(
  o: PlotOptions,
  log: boolean,
  xLo: number,
  xHi: number,
  bars: boolean,
  height: number,
): [number, number, Ticks] {
  const target = Math.max(2, height / 70);
  if (o.yRange) {
    const [lo, hi] = checkRange(o.yRange, "y", false);
    return [lo, hi, linearTicks(lo, hi, target)];
  }
  let lo = bars ? 0 : Number.POSITIVE_INFINITY;
  let hi = bars ? 0 : Number.NEGATIVE_INFINITY;
  for (const s of o.series) {
    finitePoints(s, log, (x, y) => {
      if (x < Math.min(xLo, xHi) || x > Math.max(xLo, xHi)) return;
      lo = Math.min(lo, y);
      hi = Math.max(hi, y);
    });
  }
  if (lo > hi) [lo, hi] = [0, 1];
  if (lo === hi) [lo, hi] = [lo - Math.max(1, Math.abs(lo) * 0.1), hi + Math.max(1, Math.abs(hi) * 0.1)];
  const pad = (hi - lo) * 0.04;
  const step = niceStep(hi - lo + 2 * pad, target);
  const nlo = lo === 0 ? 0 : Math.floor((lo - pad) / step) * step;
  const nhi = hi === 0 ? 0 : Math.ceil((hi + pad) / step) * step;
  return [nlo, nhi, linearTicks(nlo, nhi, target)];
}

function checkRange([lo, hi]: [number, number], axis: string, log: boolean): [number, number] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo === hi || (log && (lo <= 0 || hi <= 0))) {
    throw new Error(`Invalid ${axis} range ${lo}..${hi}`);
  }
  return [lo, hi];
}

interface Ticks {
  values: number[];
  minor: number[];
  /** Spacing used to format labels; undefined for log ticks (formatted from each value). */
  step?: number;
}

function niceStep(span: number, target: number): number {
  const rough = Math.abs(span) / target;
  const mag = 10 ** Math.floor(Math.log10(rough));
  const r = rough / mag;
  return (r < 1.5 ? 1 : r < 3 ? 2 : r < 7 ? 5 : 10) * mag;
}

function linearTicks(lo: number, hi: number, target: number): Ticks {
  const [a, b] = lo < hi ? [lo, hi] : [hi, lo];
  const step = niceStep(b - a, target);
  const values: number[] = [];
  for (let k = Math.ceil(a / step - 1e-9); k * step <= b + step * 1e-9; k++) values.push(k * step || 0);
  return { values, minor: [], step };
}

function logTicks(lo: number, hi: number, pw: number): Ticks {
  const [a, b] = lo < hi ? [lo, hi] : [hi, lo];
  const decades = Math.log10(b / a);
  const labelled = decades * 3 <= pw / 60 ? [1, 2, 5] : [1];
  const values: number[] = [];
  const minor: number[] = [];
  for (let d = Math.floor(Math.log10(a)); d <= Math.ceil(Math.log10(b)); d++) {
    for (let m = 1; m <= 9; m++) {
      const v = Number((m * 10 ** d).toPrecision(12));
      if (v < a * (1 - 1e-9) || v > b * (1 + 1e-9)) continue;
      (labelled.includes(m) ? values : minor).push(v);
    }
  }
  if (values.length < 2) return { ...linearTicks(a, b, Math.max(2, pw / 110)), minor };
  return { values, minor };
}

/** With bars, the ticks are the bar positions (band centres), labelled with their own precision. */
function barTicks(bars: Series[], log: boolean, lo: number, hi: number): Ticks {
  const [a, b] = lo < hi ? [lo, hi] : [hi, lo];
  const values = [...new Set(bars.flatMap((s) => collect(s, log)))].filter((v) => v >= a && v <= b);
  return { values: values.sort((p, q) => p - q), minor: [] };
}

function decimals(v: number): number {
  for (let d = 0; d < 10; d++) {
    const s = Math.abs(v) * 10 ** d;
    if (Math.abs(s - Math.round(s)) < 1e-6 * Math.max(1, s)) return d;
  }
  return 10;
}

/** Tick label: values from 1000 up get a "k" suffix (1500 → "1.5k"); decimals follow the tick spacing. */
function formatTick(v: number, step: number): string {
  if (Math.abs(v) < Math.abs(step) * 1e-9) return "0";
  if (Math.abs(v) >= 1000) return `${(v / 1000).toFixed(decimals(step / 1000))}k`;
  return v.toFixed(decimals(step));
}

function drawBars(
  img: Raster,
  bars: Painted[],
  a: Area,
  toX: (v: number) => number,
  toY: (v: number) => number,
  baseline: number,
  log: boolean,
): void {
  if (!bars.length) return;
  const centres = [...new Set(bars.flatMap((s) => collect(s, log)).map(toX))].sort((p, q) => p - q);
  let gap = centres.length > 1 ? Number.POSITIVE_INFINITY : 50;
  for (let i = 1; i < centres.length; i++) gap = Math.min(gap, centres[i] - centres[i - 1]);
  const group = Math.max(2, Math.min(80, gap * 0.8));
  const barW = group / bars.length;
  const y0 = toY(baseline);
  bars.forEach((s, j) => {
    finitePoints(s, log, (x, y) => {
      const xa = toX(x) - group / 2 + j * barW;
      const xb = xa + barW - (bars.length > 1 ? 1 : 0);
      const y1 = toY(y);
      const l = Math.max(0, Math.round(xa));
      const r = Math.min(a.pw, Math.round(xb));
      const t = Math.max(0, Math.round(Math.min(y0, y1)));
      const b = Math.min(a.ph, Math.round(Math.max(y0, y1)));
      fillRect(img, a.left + l, a.top + t, a.left + Math.max(r, l + 1), a.top + Math.max(b, t + 1), s.rgb, 0.85);
    });
  });
}

function drawLine(
  img: Raster,
  cov: Float32Array,
  s: Series,
  rgb: Rgb,
  a: Area,
  toX: (v: number) => number,
  toY: (v: number) => number,
  log: boolean,
): void {
  cov.fill(0);
  const n = Math.min(s.x.length, s.y.length);
  let xs: Float64Array = new Float64Array(n);
  let ys: Float64Array = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const xv = s.x[i];
    const yv = s.y[i];
    xs[i] = Number.isFinite(xv) && (!log || xv > 0) ? toX(xv) : Number.NaN;
    ys[i] = Number.isFinite(yv) ? toY(yv) : Number.NaN;
  }
  if (n > 4 * a.pw) [xs, ys] = decimate(xs, ys);
  let px = 0;
  let py = 0;
  let open = false;
  let arc = 0;
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i];
    const y = ys[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      open = false;
      continue;
    }
    if (!open) {
      segment(cov, a.pw, a.ph, x, y, x, y, s.dashed ? 0 : -1);
      arc = 0;
    } else {
      segment(cov, a.pw, a.ph, px, py, x, y, s.dashed ? arc : -1);
      arc += Math.hypot(x - px, y - py);
    }
    px = x;
    py = y;
    open = true;
  }
  for (let j = 0; j < a.ph; j++) {
    for (let i = 0; i < a.pw; i++) {
      const c = cov[j * a.pw + i];
      if (c > 0) blend(img, a.left + i, a.top + j, rgb, c);
    }
  }
}

/**
 * Thins a dense polyline (pixel coordinates, NaN = break): consecutive points in the same pixel column shrink to
 * their first, lowest, highest and last points, which draw the same column.
 */
function decimate(xs: Float64Array, ys: Float64Array): [Float64Array, Float64Array] {
  const ox: number[] = [];
  const oy: number[] = [];
  let col = Number.NaN;
  let picks: number[] = [];
  const flush = () => {
    for (const i of [...new Set(picks)].sort((p, q) => p - q)) {
      ox.push(xs[i]);
      oy.push(ys[i]);
    }
    picks = [];
  };
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < xs.length; i++) {
    if (!Number.isFinite(xs[i]) || !Number.isFinite(ys[i])) {
      flush();
      ox.push(Number.NaN);
      oy.push(Number.NaN);
      col = Number.NaN;
      continue;
    }
    const c = Math.floor(xs[i]);
    if (c !== col) {
      flush();
      col = c;
      lo = i;
      hi = i;
      picks = [i, i, i, i];
      continue;
    }
    if (ys[i] < ys[lo]) lo = i;
    if (ys[i] > ys[hi]) hi = i;
    picks = [picks[0], lo, hi, i];
  }
  flush();
  return [Float64Array.from(ox), Float64Array.from(oy)];
}

/**
 * Adds an anti-aliased, round-capped segment to a coverage buffer (max per pixel, so joints don't double up),
 * clipped to the buffer. `dashStart` is the arc length at (x0, y0) for dashed lines, or −1 for solid ones.
 */
function segment(
  cov: Float32Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  dashStart: number,
): void {
  const margin = LINE_HALF_WIDTH + 2;
  const clip = clipSegment(x0, y0, x1, y1, -margin, -margin, w + margin, h + margin);
  if (!clip) return;
  const fullLen = Math.hypot(x1 - x0, y1 - y0);
  const [t0, t1] = clip;
  const ax = x0 + (x1 - x0) * t0;
  const ay = y0 + (y1 - y0) * t0;
  const bx = x0 + (x1 - x0) * t1;
  const by = y0 + (y1 - y0) * t1;
  const dash = dashStart >= 0 ? dashStart + t0 * fullLen : -1;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const len = Math.sqrt(len2);
  const minX = Math.max(0, Math.floor(Math.min(ax, bx) - LINE_HALF_WIDTH - 1));
  const maxX = Math.min(w - 1, Math.ceil(Math.max(ax, bx) + LINE_HALF_WIDTH + 1));
  const minY = Math.max(0, Math.floor(Math.min(ay, by) - LINE_HALF_WIDTH - 1));
  const maxY = Math.min(h - 1, Math.ceil(Math.max(ay, by) + LINE_HALF_WIDTH + 1));
  for (let j = minY; j <= maxY; j++) {
    const cy = j + 0.5;
    for (let i = minX; i <= maxX; i++) {
      const cx = i + 0.5;
      let t = len2 > 0 ? ((cx - ax) * dx + (cy - ay) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(ax + t * dx - cx, ay + t * dy - cy);
      const c = LINE_HALF_WIDTH + 0.5 - d;
      if (c <= 0) continue;
      if (dash >= 0 && (dash + t * len) % DASH_PERIOD >= DASH_ON) continue;
      const k = j * w + i;
      if (c > cov[k]) cov[k] = Math.min(1, c);
    }
  }
}

/** Liang–Barsky: the parameter range [t0, t1] of the segment inside the rectangle, or null. */
function clipSegment(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  xmin: number,
  ymin: number,
  xmax: number,
  ymax: number,
): [number, number] | null {
  const dx = x1 - x0;
  const dy = y1 - y0;
  let t0 = 0;
  let t1 = 1;
  const edges: [number, number][] = [
    [-dx, x0 - xmin],
    [dx, xmax - x0],
    [-dy, y0 - ymin],
    [dy, ymax - y0],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return null;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return null;
      if (r < t1) t1 = r;
    }
  }
  return [t0, t1];
}

function drawLegend(img: Raster, series: Painted[], a: Area): void {
  const named = series.filter((s) => s.name);
  if (!named.length) return;
  const rowH = 8 * SCALE + 6;
  const sample = 26;
  const boxW = 10 + sample + 8 + Math.max(...named.map((s) => textWidth(s.name))) + 10;
  const boxH = named.length * rowH + 10;
  const corners: [number, number][] = [
    [a.left + a.pw - boxW - 10, a.top + 10],
    [a.left + 10, a.top + 10],
    [a.left + a.pw - boxW - 10, a.top + a.ph - boxH - 10],
    [a.left + 10, a.top + a.ph - boxH - 10],
  ];
  const ink = ([cx, cy]: [number, number]) => {
    let count = 0;
    for (let y = Math.max(0, cy); y < Math.min(img.height, cy + boxH); y++) {
      for (let x = Math.max(0, cx); x < Math.min(img.width, cx + boxW); x++) {
        const i = (y * img.width + x) * 3;
        const [r, g, b] = [img.px[i], img.px[i + 1], img.px[i + 2]];
        if (Math.abs(r - g) + Math.abs(g - b) > 30) count++;
      }
    }
    return count;
  };
  const inks = corners.map(ink);
  const [x, y] = corners[inks.indexOf(Math.min(...inks))];
  fillRect(img, x, y, x + boxW, y + boxH, WHITE, 0.88);
  rectOutline(img, x, y, x + boxW, y + boxH, [200, 200, 200]);
  named.forEach((s, i) => {
    const ry = y + 6 + i * rowH;
    const mid = ry + Math.round((8 * SCALE) / 2);
    if (s.style === "bars") fillRect(img, x + 10 + 6, ry + 2, x + 10 + sample - 6, ry + 8 * SCALE - 2, s.rgb, 0.85);
    else {
      for (let k = 0; k < sample; k++) {
        if (s.dashed && k % DASH_PERIOD >= DASH_ON) continue;
        fillRect(img, x + 10 + k, mid - 1, x + 11 + k, mid + 1, s.rgb);
      }
    }
    drawText(img, s.name, x + 10 + sample + 8, ry, TEXT);
  });
}

function parseColor(hex: string): Rgb {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`Invalid colour ${hex} (expected #rrggbb)`);
  const v = Number.parseInt(m[1], 16);
  return [v >> 16, (v >> 8) & 0xff, v & 0xff];
}

function blend(img: Raster, x: number, y: number, c: Rgb, alpha: number): void {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height || !(alpha > 0)) return;
  const i = (y * img.width + x) * 3;
  const a = Math.min(1, alpha);
  for (let k = 0; k < 3; k++) img.px[i + k] = Math.round(img.px[i + k] + (c[k] - img.px[i + k]) * a);
}

/** Fills [x0, x1) × [y0, y1) (rounded to pixels). */
function fillRect(img: Raster, x0: number, y0: number, x1: number, y1: number, c: Rgb, alpha = 1): void {
  const xa = Math.max(0, Math.round(x0));
  const xb = Math.min(img.width, Math.round(x1));
  const ya = Math.max(0, Math.round(y0));
  const yb = Math.min(img.height, Math.round(y1));
  for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) blend(img, x, y, c, alpha);
}

function hline(img: Raster, x0: number, x1: number, y: number, c: Rgb): void {
  fillRect(img, x0, y, x1, y + 1, c);
}

function vline(img: Raster, x: number, y0: number, y1: number, c: Rgb): void {
  fillRect(img, x, y0, x + 1, y1, c);
}

function rectOutline(img: Raster, x0: number, y0: number, x1: number, y1: number, c: Rgb): void {
  hline(img, x0, x1 + 1, y0, c);
  hline(img, x0, x1 + 1, y1, c);
  vline(img, x0, y0, y1 + 1, c);
  vline(img, x1, y0, y1 + 1, c);
}

/**
 * 5×8 glyphs for ASCII 32–126, rows top to bottom separated by spaces ("#" = ink). Capitals and digits sit on rows
 * 0–6; the optional eighth row holds descenders.
 */
const FONT: Record<string, string> = {
  " ": "..... ..... ..... ..... ..... ..... .....",
  "!": "..#.. ..#.. ..#.. ..#.. ..#.. ..... ..#..",
  '"': ".#.#. .#.#. ..... ..... ..... ..... .....",
  "#": ".#.#. .#.#. ##### .#.#. ##### .#.#. .#.#.",
  $: "..#.. .#### #.#.. .###. ..#.# ####. ..#..",
  "%": "##... ##..# ...#. ..#.. .#... #..## ...##",
  "&": ".##.. #..#. #.#.. .#... #.#.# #..#. .##.#",
  "'": "..#.. ..#.. ..... ..... ..... ..... .....",
  "(": "...#. ..#.. .#... .#... .#... ..#.. ...#.",
  ")": ".#... ..#.. ...#. ...#. ...#. ..#.. .#...",
  "*": "..... ..#.. #.#.# .###. #.#.# ..#.. .....",
  "+": "..... ..#.. ..#.. ##### ..#.. ..#.. .....",
  ",": "..... ..... ..... ..... ..... ..#.. ..#.. .#...",
  "-": "..... ..... ..... .###. ..... ..... .....",
  ".": "..... ..... ..... ..... ..... ..... ..#..",
  "/": "..... ....# ...#. ..#.. .#... #.... .....",
  "0": ".###. #...# #..## #.#.# ##..# #...# .###.",
  "1": "..#.. .##.. ..#.. ..#.. ..#.. ..#.. .###.",
  "2": ".###. #...# ....# ...#. ..#.. .#... #####",
  "3": ".###. #...# ....# ..##. ....# #...# .###.",
  "4": "...#. ..##. .#.#. #..#. ##### ...#. ...#.",
  "5": "##### #.... ####. ....# ....# #...# .###.",
  "6": "..##. .#... #.... ####. #...# #...# .###.",
  "7": "##### ....# ...#. ..#.. .#... .#... .#...",
  "8": ".###. #...# #...# .###. #...# #...# .###.",
  "9": ".###. #...# #...# .#### ....# ...#. .##..",
  ":": "..... ..... ..#.. ..... ..... ..#.. .....",
  ";": "..... ..... ..#.. ..... ..... ..#.. ..#.. .#...",
  "<": "....# ...#. ..#.. .#... ..#.. ...#. ....#",
  "=": "..... ..... ##### ..... ##### ..... .....",
  ">": "#.... .#... ..#.. ...#. ..#.. .#... #....",
  "?": ".###. #...# ....# ...#. ..#.. ..... ..#..",
  "@": ".###. #...# #.### #.#.# #.### #.... .###.",
  A: ".###. #...# #...# ##### #...# #...# #...#",
  B: "####. #...# #...# ####. #...# #...# ####.",
  C: ".###. #...# #.... #.... #.... #...# .###.",
  D: "###.. #..#. #...# #...# #...# #..#. ###..",
  E: "##### #.... #.... ####. #.... #.... #####",
  F: "##### #.... #.... ####. #.... #.... #....",
  G: ".###. #...# #.... #.### #...# #...# .####",
  H: "#...# #...# #...# ##### #...# #...# #...#",
  I: ".###. ..#.. ..#.. ..#.. ..#.. ..#.. .###.",
  J: "..### ...#. ...#. ...#. ...#. #..#. .##..",
  K: "#...# #..#. #.#.. ##... #.#.. #..#. #...#",
  L: "#.... #.... #.... #.... #.... #.... #####",
  M: "#...# ##.## #.#.# #.#.# #...# #...# #...#",
  N: "#...# #...# ##..# #.#.# #..## #...# #...#",
  O: ".###. #...# #...# #...# #...# #...# .###.",
  P: "####. #...# #...# ####. #.... #.... #....",
  Q: ".###. #...# #...# #...# #.#.# #..#. .##.#",
  R: "####. #...# #...# ####. #.#.. #..#. #...#",
  S: ".#### #.... #.... .###. ....# ....# ####.",
  T: "##### ..#.. ..#.. ..#.. ..#.. ..#.. ..#..",
  U: "#...# #...# #...# #...# #...# #...# .###.",
  V: "#...# #...# #...# #...# #...# .#.#. ..#..",
  W: "#...# #...# #...# #.#.# #.#.# #.#.# .#.#.",
  X: "#...# #...# .#.#. ..#.. .#.#. #...# #...#",
  Y: "#...# #...# .#.#. ..#.. ..#.. ..#.. ..#..",
  Z: "##### ....# ...#. ..#.. .#... #.... #####",
  "[": ".###. .#... .#... .#... .#... .#... .###.",
  "\\": "..... #.... .#... ..#.. ...#. ....# .....",
  "]": ".###. ...#. ...#. ...#. ...#. ...#. .###.",
  "^": "..#.. .#.#. #...# ..... ..... ..... .....",
  _: "..... ..... ..... ..... ..... ..... ..... #####",
  "`": ".#... ..#.. ..... ..... ..... ..... .....",
  a: "..... ..... .###. ....# .#### #...# .####",
  b: "#.... #.... #.##. ##..# #...# #...# ####.",
  c: "..... ..... .###. #.... #.... #...# .###.",
  d: "....# ....# .##.# #..## #...# #...# .####",
  e: "..... ..... .###. #...# ##### #.... .###.",
  f: "..##. .#..# .#... ###.. .#... .#... .#...",
  g: "..... ..... .#### #...# #...# .#### ....# .###.",
  h: "#.... #.... #.##. ##..# #...# #...# #...#",
  i: "..#.. ..... .##.. ..#.. ..#.. ..#.. .###.",
  j: "...#. ..... ..##. ...#. ...#. ...#. #..#. .##..",
  k: "#.... #.... #..#. #.#.. ##... #.#.. #..#.",
  l: ".##.. ..#.. ..#.. ..#.. ..#.. ..#.. .###.",
  m: "..... ..... ##.#. #.#.# #.#.# #...# #...#",
  n: "..... ..... #.##. ##..# #...# #...# #...#",
  o: "..... ..... .###. #...# #...# #...# .###.",
  p: "..... ..... ####. #...# #...# ####. #.... #....",
  q: "..... ..... .#### #...# #...# .#### ....# ....#",
  r: "..... ..... #.##. ##..# #.... #.... #....",
  s: "..... ..... .#### #.... .###. ....# ####.",
  t: ".#... .#... ###.. .#... .#... .#..# ..##.",
  u: "..... ..... #...# #...# #...# #..## .##.#",
  v: "..... ..... #...# #...# #...# .#.#. ..#..",
  w: "..... ..... #...# #...# #.#.# #.#.# .#.#.",
  x: "..... ..... #...# .#.#. ..#.. .#.#. #...#",
  y: "..... ..... #...# #...# #...# .#### ....# .###.",
  z: "..... ..... ##### ...#. ..#.. .#... #####",
  "{": "...## ..#.. ..#.. .#... ..#.. ..#.. ...##",
  "|": "..#.. ..#.. ..#.. ..#.. ..#.. ..#.. ..#..",
  "}": "##... ..#.. ..#.. ...#. ..#.. ..#.. ##...",
  "~": "..... ..... .#... #.#.# ...#. ..... .....",
};

/** Glyph rows as 5-bit masks (bit 4 = leftmost column). */
const GLYPHS = new Map(
  Object.entries(FONT).map(([ch, rows]) => [
    ch,
    rows.split(" ").map((r) => Number.parseInt(r.replace(/\./g, "0").replace(/#/g, "1"), 2)),
  ]),
);

function textWidth(s: string): number {
  return s.length ? (s.length * 6 - 1) * SCALE : 0;
}

/**
 * Draws text with its top-left corner at (x, y), or, when `vertical`, rotated a quarter turn counter-clockwise
 * (reading bottom to top) with its bottom-left corner at (x, y). Unknown characters print as "?".
 */
function drawText(img: Raster, s: string, x: number, y: number, c: Rgb, vertical = false): void {
  const x0 = Math.round(x);
  const y0 = Math.round(y);
  for (let i = 0; i < s.length; i++) {
    const rows = GLYPHS.get(s[i]) ?? GLYPHS.get("?")!;
    rows.forEach((bits, row) => {
      for (let col = 0; col < 5; col++) {
        if (!(bits & (16 >> col))) continue;
        const u = (i * 6 + col) * SCALE;
        const v = row * SCALE;
        if (vertical) fillRect(img, x0 + v, y0 - u - SCALE, x0 + v + SCALE, y0 - u, c);
        else fillRect(img, x0 + u, y0 + v, x0 + u + SCALE, y0 + v + SCALE, c);
      }
    });
  }
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** 8-bit RGB PNG: IHDR, one IDAT (unfiltered scanlines, deflated), IEND. */
function encodePng(img: Raster): Uint8Array {
  const stride = img.width * 3;
  const raw = new Uint8Array(img.height * (stride + 1));
  for (let y = 0; y < img.height; y++) raw.set(img.px.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, img.width);
  view.setUint32(4, img.height);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const parts = [
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", new Uint8Array(deflateSync(raw))),
    pngChunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
