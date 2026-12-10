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

/**
 * A sound's outline, min and max a pixel column, frames `f0`–`f1` over `width` pixels around `mid`, each column in
 * `inside` or `outside` style as `isInside(frame)` says. Long stretches are read with a stride (an outline, not a
 * measure): at most 256 frames a column.
 */
export function drawPeaks(
  g: CanvasRenderingContext2D,
  pcm: Int16Array,
  opts: {
    f0: number;
    f1: number;
    width: number;
    mid: number;
    half: number;
    isInside: (frame: number) => boolean;
    inside: string;
    outside: string;
    outsideAlpha: number;
  },
): void {
  const { f0, f1, width, mid, half } = opts;
  const per = (f1 - f0) / Math.max(1, width);
  const scale = half / 32768;
  for (let x = 0; x < width; x++) {
    const a = Math.floor(f0 + x * per);
    const b = Math.min(pcm.length, Math.max(a + 1, Math.floor(f0 + (x + 1) * per)));
    if (a >= pcm.length) break;
    const stride = Math.max(1, Math.floor((b - a) / 256));
    let lo = 32767;
    let hi = -32768;
    for (let f = a; f < b; f += stride) {
      const v = pcm[f]!;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (lo > hi) continue;
    const inside = opts.isInside(a);
    g.fillStyle = inside ? opts.inside : opts.outside;
    g.globalAlpha = inside ? 1 : opts.outsideAlpha;
    const y0 = mid - hi * scale;
    g.fillRect(x, y0, 1, Math.max(1, mid - lo * scale - y0));
  }
  g.globalAlpha = 1;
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

/** A key's part of a sound with a little of what's around it: 6% of its length each side, at least 32 frames. */
export function partView(start: number, end: number, length: number): [number, number] {
  const margin = Math.max(32, Math.round((end - start) * 0.06));
  return [Math.max(0, start - margin), Math.min(length, end + margin)];
}
