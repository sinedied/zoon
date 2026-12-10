/** Drawing sounds on a canvas, shared by the row waveforms and the editor's view. Pure but for the canvas. */

/** The sample nearest `frame` where the wave crosses zero, within `window` frames, else `frame`. */
export function nearestZeroCrossing(pcm: Int16Array, frame: number, window = 88): number {
  for (let d = 0; d <= window; d++) {
    for (const f of [frame - d, frame + d]) {
      if (f <= 0 || f >= pcm.length) continue;
      const a = pcm[f - 1]!;
      const b = pcm[f]!;
      if (b === 0 || (a < 0 && b > 0) || (a > 0 && b < 0)) return f;
    }
  }
  return frame;
}

/** The design tokens a canvas needs, read once from an element (again when the colour scheme changes). */
export function readColours(el: Element, names: readonly string[]): Record<string, string> {
  const cs = getComputedStyle(el);
  return Object.fromEntries(names.map((n) => [n, cs.getPropertyValue(n).trim() || "#888"]));
}

/** Frames a block of the peak cache sums up. */
const BLOCK = 32;

/** Each sound's lowest and highest sample a block, made once (a sound's samples never change in place). */
const blockPeaks = new WeakMap<Int16Array, { lo: Int16Array; hi: Int16Array }>();

function peaksOf(pcm: Int16Array): { lo: Int16Array; hi: Int16Array } {
  let p = blockPeaks.get(pcm);
  if (p) return p;
  const n = Math.ceil(pcm.length / BLOCK);
  p = { lo: new Int16Array(n), hi: new Int16Array(n) };
  for (let b = 0; b < n; b++) {
    let lo = 32767;
    let hi = -32768;
    for (let f = b * BLOCK, end = Math.min(pcm.length, f + BLOCK); f < end; f++) {
      const v = pcm[f]!;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    p.lo[b] = lo;
    p.hi[b] = hi;
  }
  blockPeaks.set(pcm, p);
  return p;
}

/** The lowest and highest sample of frames `[a, b)`, every one counted (whole blocks from the cache), or null. */
export function peakOf(pcm: Int16Array, a: number, b: number): [number, number] | null {
  const from = Math.max(0, Math.floor(a));
  const to = Math.min(pcm.length, Math.ceil(b));
  if (to <= from) return null;
  let lo = 32767;
  let hi = -32768;
  const raw = (x: number, y: number) => {
    for (let f = x; f < y; f++) {
      const v = pcm[f]!;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  };
  const first = Math.ceil(from / BLOCK);
  const last = Math.floor(to / BLOCK);
  if (first >= last) raw(from, to);
  else {
    const p = peaksOf(pcm);
    raw(from, first * BLOCK);
    for (let k = first; k < last; k++) {
      if (p.lo[k]! < lo) lo = p.lo[k]!;
      if (p.hi[k]! > hi) hi = p.hi[k]!;
    }
    raw(last * BLOCK, to);
  }
  return [lo, hi];
}

/**
 * Frames `f0`–`f1` as `cols` columns, each its lowest and highest sample, the next column's first sample included so
 * neighbours always meet (a steep wave draws no gap). NaN where a column is past the sound.
 */
export function peakColumns(
  pcm: Int16Array,
  f0: number,
  f1: number,
  cols: number,
): { lo: Float32Array; hi: Float32Array } {
  const lo = new Float32Array(cols).fill(Number.NaN);
  const hi = new Float32Array(cols).fill(Number.NaN);
  const per = (f1 - f0) / cols;
  for (let i = 0; i < cols; i++) {
    const a = Math.floor(f0 + i * per);
    const p = peakOf(pcm, a, Math.max(a + 1, Math.floor(f0 + (i + 1) * per)) + 1);
    if (!p) continue;
    lo[i] = p[0];
    hi[i] = p[1];
  }
  return { lo, hi };
}

/** Fewer frames than this a device pixel: the samples are drawn as a line, else as their outline. */
const LINE_BELOW = 1.5;

export interface WaveLook {
  colour: string;
  alpha: number;
  /** The line's width when zoomed in, in CSS pixels. */
  line: number;
  /** Below this many frames a CSS pixel, each sample is a dot too (null: never). */
  dotsBelow?: number;
}

/**
 * A sound, frames `f0`–`f1` over `width` CSS pixels around `mid`, at the screen's resolution. Zoomed in, a line
 * through its samples. Zoomed out, its outline: each device pixel column's lowest and highest sample, joined to its
 * neighbours, filled and edged with a hairline (silence stays a line). Anti-aliased both ways.
 */
export function drawWave(
  g: CanvasRenderingContext2D,
  pcm: Int16Array,
  view: { f0: number; f1: number; width: number; mid: number; half: number },
  look: WaveLook,
): void {
  const { f0, f1, width, mid, half } = view;
  if (!(f1 > f0) || !(width > 0) || !pcm.length) return;
  const dpr = globalThis.devicePixelRatio || 1;
  const cols = Math.max(1, Math.round(width * dpr));
  const per = (f1 - f0) / cols;
  const scale = half / 32768;
  g.save();
  g.globalAlpha = look.alpha;
  g.fillStyle = look.colour;
  g.strokeStyle = look.colour;
  g.lineJoin = "round";
  g.lineCap = "round";
  g.beginPath();
  if (per < LINE_BELOW) {
    const xOf = (f: number) => ((f + 0.5 - f0) / (f1 - f0)) * width;
    const first = Math.max(0, Math.floor(f0) - 1);
    const last = Math.min(pcm.length - 1, Math.ceil(f1) + 1);
    for (let f = first; f <= last; f++) {
      const x = xOf(f);
      const y = mid - pcm[f]! * scale;
      if (f === first) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.lineWidth = look.line;
    g.stroke();
    if (look.dotsBelow && (f1 - f0) / width < look.dotsBelow) {
      for (let f = first; f <= last; f++) g.fillRect(xOf(f) - 1.5, mid - pcm[f]! * scale - 1.5, 3, 3);
    }
  } else {
    const { lo, hi } = peakColumns(pcm, f0, f1, cols);
    // each run of columns inside the sound, as one shape: along its highs, back along its lows
    let i = 0;
    while (i < cols) {
      while (i < cols && Number.isNaN(hi[i]!)) i++;
      const start = i;
      while (i < cols && !Number.isNaN(hi[i]!)) i++;
      if (i === start) break;
      for (let k = start; k < i; k++) {
        const x = (k + 0.5) / dpr;
        if (k === start) g.moveTo(x, mid - hi[k]! * scale);
        else g.lineTo(x, mid - hi[k]! * scale);
      }
      for (let k = i - 1; k >= start; k--) g.lineTo((k + 0.5) / dpr, mid - lo[k]! * scale);
      g.closePath();
    }
    g.fill();
    g.lineWidth = 1 / dpr;
    g.stroke();
  }
  g.restore();
}

/**
 * A sound with the stretch that plays (`region`, frames) in `inside`'s look and the rest in `outside`'s, each through
 * its own clip so their edge is crisp. The whole sound in `inside` without a region.
 */
export function drawRegionWave(
  g: CanvasRenderingContext2D,
  pcm: Int16Array,
  view: { f0: number; f1: number; width: number; mid: number; half: number },
  region: readonly [number, number] | null,
  inside: WaveLook,
  outside: WaveLook,
): void {
  if (!region) {
    drawWave(g, pcm, view, inside);
    return;
  }
  const { f0, f1, width, mid } = view;
  const x = (f: number) => Math.max(0, Math.min(width, ((f - f0) / (f1 - f0)) * width));
  const [x0, x1] = [x(region[0]), x(region[1])];
  const h = mid * 2;
  g.save();
  g.beginPath();
  g.rect(0, 0, x0, h);
  g.rect(x1, 0, width - x1, h);
  g.clip();
  drawWave(g, pcm, view, outside);
  g.restore();
  g.save();
  g.beginPath();
  g.rect(x0, 0, x1 - x0, h);
  g.clip();
  drawWave(g, pcm, view, inside);
  g.restore();
}

/** Size a canvas's backing store to its box and the screen; false when it has no size yet. */
export function fitCanvas(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  const dpr = globalThis.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return null;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const g = canvas.getContext("2d");
  if (!g) return null;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  return g;
}

/** Two arrays of numbers hold the same values (Lit's `hasChanged` for points passed as fresh arrays). */
export function samePoints(a: readonly number[] | null | undefined, b: readonly number[] | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}
