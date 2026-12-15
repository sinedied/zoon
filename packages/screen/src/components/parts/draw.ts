/**
 * The screen's drawings, in the OP-Z's own grammar: a dial's ring with its value arc in the dial's colour, the
 * envelope and the LFO as the OS reads their bytes, the 16 step lights. SVG templates, no state.
 */

import { lfoDepth, lfoShape } from "@zoon/core/play/params.ts";
import { html, svg } from "lit";
import type { Dial } from "./screen-state.ts";

/** A point on a circle, 0° up, clockwise. */
function at(cx: number, cy: number, r: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [cx + r * Math.sin(a), cy - r * Math.cos(a)];
}

function arc(cx: number, cy: number, r: number, from: number, to: number): string {
  if (Math.abs(to - from) < 0.01) return "";
  const [x0, y0] = at(cx, cy, r, from);
  const [x1, y1] = at(cx, cy, r, to);
  const large = Math.abs(to - from) > 180 ? 1 : 0;
  const sweep = to > from ? 1 : 0;
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${large} ${sweep} ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

/** The OP-Z encoders' travel: 270°, from −135° (7:30) to +135° (4:30), as TE's app draws it. */
export function knobAngle(value: number): number {
  return -135 + (270 * Math.max(0, Math.min(255, value))) / 255;
}

/**
 * A dial: its track, its value as an arc in the dial's colour (from the top on a bipolar knob, the centre), a pointer.
 * `dial` null draws a knob the page has but no encoder colour gives (the track page's settings).
 */
export function knob(value: number, opts: { dial?: Dial | null; bipolar?: boolean; inert?: boolean } = {}) {
  const a = knobAngle(value);
  const from = opts.bipolar ? 0 : -135;
  const [px, py] = at(50, 50, 30, a);
  const [qx, qy] = at(50, 50, 12, a);
  const cls = `knob ${opts.dial ?? "plain"}${opts.inert ? " inert" : ""}`;
  return svg`<svg class=${cls} viewBox="0 0 100 100" aria-hidden="true">
    <path class="track" d=${arc(50, 50, 42, -135, 135)} />
    ${opts.inert ? null : svg`<path class="value" d=${arc(50, 50, 42, Math.min(from, a), Math.max(from, a))} />`}
    ${opts.bipolar ? svg`<line class="tick" x1="50" y1="2" x2="50" y2="11" />` : null}
    <circle class="hub" cx="50" cy="50" r="22" />
    ${opts.inert ? null : svg`<line class="pointer" x1=${qx} y1=${qy} x2=${px} y2=${py} />`}
  </svg>`;
}

/**
 * The envelope as the OS shapes it: attack, decay, sustain, release on a synth; on a drum start (where the sample
 * starts), attack, hold, decay.
 */
export function envelope(bytes: readonly number[], drum: boolean) {
  const f = (i: number) => (bytes[i] ?? 0) / 255;
  const bottom = 74;
  const top = 6;
  let d: string;
  if (drum) {
    const s = 34 * f(2);
    const a = 4 + 40 * f(3);
    const h = 60 * f(4);
    const k = 6 + 80 * f(5);
    d = `M${4 + s} ${bottom}L${4 + s + a} ${top}L${4 + s + a + h} ${top}L${4 + s + a + h + k} ${bottom}`;
  } else {
    const a = 48 * f(2);
    const dec = 4 + 44 * f(3);
    const sy = bottom - (bottom - top) * f(4);
    const r = 4 + 52 * f(5);
    const x1 = 4 + a;
    const x2 = x1 + dec;
    const x3 = x2 + 40;
    d = `M4 ${bottom}L${x1} ${top}L${x2} ${sy}L${x3} ${sy}L${x3 + r} ${bottom}`;
  }
  return svg`<svg class="curve" viewBox="0 0 200 80" preserveAspectRatio="none" aria-hidden="true">
    <line class="base" x1="0" y1="74" x2="200" y2="74" />
    <path class="fill" d=${`${d}Z`} />
    <path class="line" d=${d} />
  </svg>`;
}

function wave(name: string, x: number): number {
  const p = x - Math.floor(x);
  switch (name) {
    case "triangle":
      return 1 - 4 * Math.abs(p - 0.5);
    case "square":
      return p < 0.5 ? 1 : -1;
    case "saw":
      return 1 - 2 * p;
    case "random": {
      const step = Math.floor(x * 8);
      const r = Math.sin(step * 12.9898) * 43758.5453;
      return 2 * (r - Math.floor(r)) - 1;
    }
    case "gyro":
      return 0.65 * Math.sin(2 * Math.PI * x) + 0.35 * Math.sin(5 * Math.PI * x + 1);
    default:
      return Math.sin(2 * Math.PI * x);
  }
}

/** The LFO as its bytes set it: the shape (two cycles, one ramp for the one-shot saw), its depth and sign. */
export function lfo(bytes: readonly number[]) {
  const depth = lfoDepth(bytes[13] ?? 128);
  const shape = lfoShape(bytes[16] ?? 0);
  const amp = 32 * depth;
  const pts: string[] = [];
  const n = 120;
  for (let i = 0; i <= n; i++) {
    const x = (i / n) * 2;
    let v: number;
    if (shape.mode === "one-shot") v = x < 1 ? 1 - 2 * x : -1;
    else v = wave(shape.name, x);
    pts.push(`${((i / n) * 196 + 2).toFixed(1)} ${(40 - amp * v).toFixed(1)}`);
  }
  return svg`<svg class="curve" viewBox="0 0 200 80" preserveAspectRatio="none" aria-hidden="true">
    <line class="base" x1="0" y1="40" x2="200" y2="40" />
    <path class=${depth ? "line" : "line off"} d=${`M${pts.join("L")}`} />
  </svg>`;
}

/**
 * The 16 step lights: a step with a note lit, the playhead white, the held step red, past the track's step count
 * dimmed.
 */
export function steps(
  trigs: readonly boolean[] | null,
  opts: { playhead?: number | null; held?: number | null; count?: number } = {},
) {
  const count = opts.count ?? 16;
  return html`<div class="steps" role="img" aria-label=${`${trigs?.filter(Boolean).length ?? 0} steps with notes`}>
    ${Array.from({ length: 16 }, (_, i) => {
      const cls = [
        "step",
        trigs?.[i] ? "trig" : "",
        opts.playhead === i ? "head" : "",
        opts.held === i ? "held" : "",
        i >= count ? "past" : "",
        i % 4 === 0 ? "bar" : "",
      ].join(" ");
      return html`<span class=${cls}></span>`;
    })}
  </div>`;
}
