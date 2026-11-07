/**
 * How knobs turn: pointer drags, the wheel and the keyboard move a value over a range, continuous (a byte) or in
 * detents (a few named options, a small integer range). Pure: no DOM.
 */

export interface KnobRange {
  min: number;
  max: number;
  /** Size of one step (1 for bytes and indices). */
  step: number;
}

/** A parameter byte. */
export const BYTE_RANGE: KnobRange = { min: 0, max: 255, step: 1 };

/** Ranges with at most this many steps turn in detents (and draw them). */
export const DETENT_STEPS = 32;

export function knobRange(min = 0, max = 255, step = 1): KnobRange {
  return { min, max: Math.max(min, max), step: step > 0 ? step : 1 };
}

/** The range of a knob stepping through `count` named options (index 0 … count − 1). */
export function optionRange(count: number): KnobRange {
  return knobRange(0, Math.max(0, count - 1), 1);
}

export function knobSteps(r: KnobRange): number {
  return Math.max(1, Math.round((r.max - r.min) / r.step));
}

export function isDetented(r: KnobRange): boolean {
  return knobSteps(r) <= DETENT_STEPS;
}

/** A value on the range: snapped to a step, clamped. */
export function snapKnob(r: KnobRange, v: number): number {
  if (!Number.isFinite(v)) return r.min;
  const n = Math.round((v - r.min) / r.step);
  return Math.max(r.min, Math.min(r.max, r.min + n * r.step));
}

/** Pixels of drag per step: a byte moves one per pixel; a few detents need a longer throw each. */
export function pixelsPerStep(r: KnobRange): number {
  return Math.min(36, 255 / knobSteps(r));
}

/** A drag from where it started: right and up turn clockwise; fine (Shift) is a quarter of the speed. */
export function dragKnob(r: KnobRange, start: number, dx: number, dy: number, fine: boolean): number {
  const steps = ((dx - dy) * (fine ? 0.25 : 1)) / pixelsPerStep(r);
  return snapKnob(r, start + Math.trunc(steps) * r.step);
}

/**
 * Wheel deltas (pixels) accumulate into steps: a mouse notch (100) is four steps of a byte (one with Shift) and one
 * detent; a trackpad's small deltas add up to the same. Returns the steps to move (up = clockwise) and what is left.
 */
export function wheelSteps(r: KnobRange, acc: number, deltaY: number, fine: boolean): { steps: number; acc: number } {
  const per = isDetented(r) ? 60 : fine ? 100 : 25;
  const total = acc - deltaY;
  const steps = Math.trunc(total / per);
  return { steps, acc: total - steps * per };
}

/** How long a wheel gesture holds on to what it moves (ms): the page as it scrolls, or a knob as it turns. */
export const WHEEL_LATCH_MS = 400;

/**
 * Whether a wheel event over a knob turns it, else the page scrolls on (scroll latching): a knob the wheel is turning
 * keeps it until it rests; a page that scrolled within the latch keeps it too (the wheel only passed over the knob);
 * otherwise the knob takes it. Times in ms, one clock.
 */
export function wheelTurnsKnob(now: number, knobLatchedUntil: number, pageScrolledAt: number): boolean {
  if (now < knobLatchedUntil) return true;
  return now - pageScrolledAt >= WHEEL_LATCH_MS;
}

/** A key on a focused knob; null when the key isn't one of the knob's (letters never are: they play notes). */
export function keyKnob(r: KnobRange, value: number, key: string, shift: boolean): number | null {
  const detents = isDetented(r);
  const big = detents ? 1 : 16;
  const page = detents ? 1 : 32;
  const by = (n: number) => snapKnob(r, value + n * r.step);
  switch (key) {
    case "ArrowUp":
    case "ArrowRight":
      return by(shift ? big : 1);
    case "ArrowDown":
    case "ArrowLeft":
      return by(shift ? -big : -1);
    case "PageUp":
      return by(page);
    case "PageDown":
      return by(-page);
    case "Home":
      return r.min;
    case "End":
      return r.max;
    default:
      return null;
  }
}

/** Where the pointer of a knob sits: 270° from 7:30 (min) to 4:30 (max), in degrees clockwise from 12 o'clock. */
export function knobAngle(r: KnobRange, value: number): number {
  const span = r.max - r.min;
  return -135 + (span > 0 ? (snapKnob(r, value) - r.min) / span : 0) * 270;
}

/** The angles of a detented knob's steps (its tick marks). */
export function detentAngles(r: KnobRange): number[] {
  const n = knobSteps(r);
  return Array.from({ length: n + 1 }, (_, i) => -135 + (i / n) * 270);
}

/** A point at `deg` (clockwise from 12 o'clock) on a circle. */
export function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const t = ((deg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(t), cy + r * Math.sin(t)];
}

/** SVG path of an arc on a circle of radius r centred at (cx, cy), between two angles (degrees from 12 o'clock). */
export function arcPath(cx: number, cy: number, r: number, from: number, to: number): string {
  const a = Math.min(from, to);
  const b = Math.max(from, to);
  const p = (deg: number) =>
    polar(cx, cy, r, deg)
      .map((x) => x.toFixed(2))
      .join(" ");
  if (b - a < 0.01) return `M ${p(a)}`;
  return `M ${p(a)} A ${r} ${r} 0 ${b - a > 180 ? 1 : 0} 1 ${p(b)}`;
}

/**
 * The LEGO cross-axle socket of an OP-Z encoder's hub (the op-zoo logo's dials): a plus of arms `len` from the centre
 * and `w` wide, turned by `deg`.
 */
export function crossPath(cx: number, cy: number, len: number, w: number, deg: number): string {
  const h = w / 2;
  const pts: Array<[number, number]> = [
    [-h, -len],
    [h, -len],
    [h, -h],
    [len, -h],
    [len, h],
    [h, h],
    [h, len],
    [-h, len],
    [-h, h],
    [-len, h],
    [-len, -h],
    [-h, -h],
  ];
  const t = (deg * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  return `M ${pts
    .map(([x, y]) => `${(cx + x * c - y * s).toFixed(2)} ${(cy + x * s + y * c).toFixed(2)}`)
    .join(" L ")} Z`;
}
