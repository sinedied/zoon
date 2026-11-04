/** How dials turn: pointer drags, the wheel and the keyboard move a byte 0–255. Pure: no DOM. */

/** Bytes per pixel of drag: right and up turn clockwise; fine (Shift) is a quarter. */
export function dragValue(start: number, dx: number, dy: number, fine: boolean): number {
  return clamp(start + (dx - dy) * (fine ? 0.25 : 1));
}

/** One wheel event: 4 bytes per notch (1 with Shift), up = clockwise. */
export function wheelValue(value: number, deltaY: number, fine: boolean): number {
  if (!deltaY) return value;
  return clamp(value - Math.sign(deltaY) * (fine ? 1 : 4));
}

/** A key on a focused dial; null when the key isn't one of the dial's. */
export function keyValue(value: number, key: string, shift: boolean): number | null {
  const step = shift ? 16 : 1;
  switch (key) {
    case "ArrowUp":
    case "ArrowRight":
      return clamp(value + step);
    case "ArrowDown":
    case "ArrowLeft":
      return clamp(value - step);
    case "PageUp":
      return clamp(value + 32);
    case "PageDown":
      return clamp(value - 32);
    case "Home":
      return 0;
    case "End":
      return 255;
    default:
      return null;
  }
}

function clamp(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

/** The dial's arc: 270° from 7:30 (0) to 4:30 (255), in degrees clockwise from 12 o'clock. */
export function dialAngle(value: number): number {
  return -135 + (clamp(value) / 255) * 270;
}

/** SVG path of an arc on a circle of radius r centred at (cx, cy), between two angles (degrees from 12 o'clock). */
export function arcPath(cx: number, cy: number, r: number, from: number, to: number): string {
  const a = Math.min(from, to);
  const b = Math.max(from, to);
  const p = (deg: number) => {
    const t = ((deg - 90) * Math.PI) / 180;
    return `${(cx + r * Math.cos(t)).toFixed(2)} ${(cy + r * Math.sin(t)).toFixed(2)}`;
  };
  if (b - a < 0.01) return `M ${p(a)}`;
  return `M ${p(a)} A ${r} ${r} 0 ${b - a > 180 ? 1 : 0} 1 ${p(b)}`;
}
