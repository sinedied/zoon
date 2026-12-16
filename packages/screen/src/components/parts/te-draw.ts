/**
 * TE's drawings, in its own geometry (the OP-Z app 1.3.1, measured): the dial glyph (a disc with a "+", its line out
 * at the value: 0 at six o'clock, 270° clockwise to three, TE's guide), the envelope (PUIEnvelopeADSR: attack and
 * decay at most a quarter of the width each, release a third. PUIEnvelopeSAHD: start, attack in half the rest, hold,
 * decay bending when over half), the LFO's destination dot, shape glyph and running preview. SVG, no state.
 */

import { ARP_PATTERNS, arpParam, lfoDepth, lfoShape, lfoSpeedHz, P } from "@zoon/core/play/params.ts";
import { svg } from "lit";
import type { Dial } from "./screen-state.ts";

/** A point on a circle, 0° up, clockwise. */
function at(cx: number, cy: number, r: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [cx + r * Math.sin(a), cy - r * Math.cos(a)];
}

/** TE's dial: 0 points down, 255 to three o'clock, clockwise. */
export function teAngle(value: number): number {
  return 180 + (270 * Math.max(0, Math.min(255, value))) / 255;
}

const f = (n: number) => n.toFixed(1);

/**
 * The dial glyph. `dial` colours it when its page is the one the dials are on, `fresh` turns its "+" to TE's "×"
 * (the knob being turned), `inert` (unused by this engine) leaves a ring.
 */
export function teDial(
  value: number,
  opts: { dial?: Dial | null; lit?: boolean; fresh?: boolean; inert?: boolean } = {},
) {
  const cls = `te-dial ${opts.lit && opts.dial ? opts.dial : "off"}${opts.fresh ? " fresh" : ""}`;
  if (opts.inert) {
    return svg`<svg class=${cls} viewBox="0 0 100 100" aria-hidden="true"><circle class="ring" cx="50" cy="50" r="27" /></svg>`;
  }
  const a = teAngle(value);
  const [x0, y0] = at(50, 50, 24, a);
  const [x1, y1] = at(50, 50, 49, a);
  const turn = opts.fresh ? 45 : 0;
  return svg`<svg class=${cls} viewBox="0 0 100 100" aria-hidden="true">
    <line class="arm" x1=${f(x0)} y1=${f(y0)} x2=${f(x1)} y2=${f(y1)} />
    <circle class="disc" cx="50" cy="50" r="27" />
    <g class="plus" transform=${`rotate(${turn} 50 50)`}>
      <line x1="50" y1="38" x2="50" y2="62" /><line x1="38" y1="50" x2="62" y2="50" />
    </g>
  </svg>`;
}

const SEGMENTS: readonly Dial[] = ["green", "blue", "yellow", "red"];

function handle(x: number, y: number, colour: string) {
  return svg`<g class=${`handle ${colour}`}>
    <circle cx=${f(x)} cy=${f(y)} r="26" />
    <line x1=${f(x - 11)} y1=${f(y)} x2=${f(x + 11)} y2=${f(y)} />
    <line x1=${f(x)} y1=${f(y - 11)} x2=${f(x)} y2=${f(y + 11)} />
  </g>`;
}

/**
 * The envelope in a 1000 × 300 box (TE's), its baseline, end marks and the guides under its handles. A synth's
 * ADSR, a drum's SAHD. `lit`: the envelope page is on the dials, each segment in its dial's colour.
 */
export function teEnvelope(bytes: readonly number[], drum: boolean, lit: boolean) {
  const W = 1000;
  const H = 300;
  const v = (i: number) => Math.max(0, Math.min(255, bytes[i] ?? 0)) / 255;
  const pts: [number, number][] = [];
  let decay = "";
  if (drum) {
    const s = v(2);
    const rest = 1 - s;
    const pS: [number, number] = [W * s, H];
    const pA: [number, number] = [pS[0] + W * rest * v(3) * 0.5, 0];
    const pH: [number, number] = [Math.max(pS[0] + W * rest * v(4), pA[0]), 0];
    const reach = Math.min(1, 2 * v(5));
    const bend = Math.max(0, Math.min(1, 2 * v(5) - 1));
    const pD: [number, number] = [pH[0] + (W - pH[0]) * reach, H];
    pts.push([0, H], pS, pA, pH, pD);
    decay = `M${f(pH[0])} ${f(pH[1])}C${f(pH[0])} ${f(pH[1])} ${f(pD[0])} ${f(H - bend * H)} ${f(pD[0])} ${f(pD[1])}`;
  } else {
    const pA: [number, number] = [W * 0.25 * v(2), 0];
    const sy = H - H * v(4);
    const pD: [number, number] = [pA[0] + W * 0.25 * v(3), sy];
    const pR: [number, number] = [W - W * 0.33 * v(5), sy];
    pts.push([0, H], pA, pD, pR, [W, H]);
  }
  const colour = (i: number) => (lit ? SEGMENTS[i]! : "off");
  const lines = [0, 1, 2, 3].map((i) => {
    if (drum && i === 3) return svg`<path class=${`seg ${colour(i)}`} d=${decay} />`;
    const [a, b] = [pts[i]!, pts[i + 1]!];
    return svg`<line class=${`seg ${colour(i)}`} x1=${f(a[0])} y1=${f(a[1])} x2=${f(b[0])} y2=${f(b[1])} />`;
  });
  // the handles: on a synth A, D, the middle of S, R. On a drum S, A, H, D
  const knobs: [number, number][] = drum
    ? [pts[1]!, pts[2]!, pts[3]!, pts[4]!]
    : [pts[1]!, pts[2]!, [(pts[2]![0] + pts[3]![0]) / 2, pts[2]![1]], pts[3]!];
  const guides = knobs.filter(([, y]) => y < H - 1);
  const grid = [1, 2, 3, 4].map(
    (i) => svg`<line class="dash" x1="-50" y1=${(i * H) / 5} x2=${W + 50} y2=${(i * H) / 5} />`,
  );
  const cols = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(
    (i) => svg`<line class="dash" x1=${(i * W) / 10} y1="-40" x2=${(i * W) / 10} y2=${H} />`,
  );
  return svg`<svg class="te-env" viewBox="-60 -50 1120 380" aria-hidden="true">
    ${grid}${cols}
    ${guides.map(([x, y]) => svg`<line class="guide" x1=${f(x)} y1=${f(y)} x2=${f(x)} y2=${H} />`)}
    <line class="base" x1="0" y1=${H} x2=${W} y2=${H} />
    ${lines}
    <rect class="mark" x="-18" y=${H - 18} width="36" height="36" />
    <rect class="mark" x=${W - 18} y=${H - 18} width="36" height="36" />
    ${knobs.map(([x, y], i) => handle(x, y, colour(i)))}
  </svg>`;
}

/** One value of a wave at `x` cycles, −1..1. */
export function waveAt(name: string, x: number): number {
  const p = x - Math.floor(x);
  switch (name) {
    case "triangle":
      return 1 - 4 * Math.abs(p - 0.5);
    case "square":
      return p < 0.5 ? 1 : -1;
    case "saw":
    case "saw (single)":
      return 1 - 2 * p;
    case "random": {
      const step = Math.floor(x * 4);
      const r = Math.sin(step * 12.9898) * 43758.5453;
      return 2 * (r - Math.floor(r)) - 1;
    }
    case "gyro":
      return 0.65 * Math.sin(2 * Math.PI * x) + 0.35 * Math.sin(5 * Math.PI * x + 1);
    case "bell":
      return Math.cos(2 * Math.PI * x);
    default:
      return Math.sin(2 * Math.PI * x);
  }
}

function wavePath(name: string, cycles: number, w: number, h: number, amp: number, oneShot: boolean): string {
  const n = 96;
  const pts: string[] = [];
  for (let i = 0; i <= n; i++) {
    const x = (i / n) * cycles;
    const y = oneShot ? (x < 1 ? 1 - 2 * x : -1) : waveAt(name, x);
    pts.push(`${f((i / n) * w)} ${f(h / 2 - (h / 2) * amp * y)}`);
  }
  return `M${pts.join("L")}`;
}

/** The shape byte as TE's glyph: two cycles of its wave, the one-shot saw a single ramp. */
export function teShape(byte: number, lit: boolean, dial: Dial = "red") {
  const s = lfoShape(byte);
  return svg`<svg class=${`te-shape ${lit ? dial : "off"}`} viewBox="-6 -6 112 72" aria-hidden="true">
    <path d=${wavePath(s.name, s.mode === "one-shot" ? 1 : 2, 100, 60, 1, s.mode === "one-shot")} />
  </svg>`;
}

/**
 * The arpeggiator's run (TE hides the LFO preview on the arp track): one held chord's three notes over its octaves,
 * in the pattern's order, eight steps a bar. Manual plays them as held.
 */
export function teArp(bytes: readonly number[], lit: boolean) {
  const pattern = arpParam(P.lfoSpeed)!.index(bytes[P.lfoSpeed] ?? 0);
  const octaves = 1 + Math.floor((3 * Math.max(0, Math.min(255, bytes[P.lfoShape] ?? 0))) / 256);
  const notes = Array.from({ length: 3 * octaves }, (_, i) => i);
  let run: number[];
  switch (ARP_PATTERNS[pattern]) {
    case "up":
      run = notes;
      break;
    case "down":
      run = [...notes].reverse();
      break;
    case "up/down":
      run = [...notes, ...notes.slice(1, -1).reverse()];
      break;
    case "down/up":
      run = [...[...notes].reverse(), ...notes.slice(1, -1)];
      break;
    case "random":
      run = Array.from({ length: Math.max(8, 2 * notes.length) }, (_, i) => {
        const x = Math.sin(i * 78.233 + 1) * 43758.5453;
        return Math.floor((x - Math.floor(x)) * notes.length);
      });
      break;
    default:
      run = [0, 1, 2];
  }
  const W = 1000;
  const H = 200;
  const steps = Math.max(8, Math.min(24, run.length * 2));
  const sw = W / steps;
  const rows = 3 * octaves;
  const rh = H / rows;
  const cells = Array.from({ length: steps }, (_, i) => {
    const n = run[i % run.length]!;
    if (ARP_PATTERNS[pattern] === "manual") {
      return [0, 1, 2].map(
        (k) => svg`<rect x=${f(i * sw + 3)} y=${f(H - (k + 1) * rh + 3)} width=${f(sw - 6)} height=${f(rh - 6)} />`,
      );
    }
    return svg`<rect x=${f(i * sw + 3)} y=${f(H - (n + 1) * rh + 3)} width=${f(sw - 6)} height=${f(rh - 6)} />`;
  });
  const lines = Array.from({ length: octaves - 1 }, (_, k) => {
    const y = H - (k + 1) * 3 * rh;
    return svg`<line class="oct" x1="0" y1=${f(y)} x2=${W} y2=${f(y)} />`;
  });
  return svg`<svg class=${`te-arp ${lit ? "lit" : "off"}`} viewBox="-10 -10 1020 220" aria-hidden="true">
    ${lines}${cells}
  </svg>`;
}

/** Cycles a second of the LFO at `tempo`: the synced speeds per bar fraction, the free ones in Hz. */
export function lfoHz(speedByte: number, tempo: number): number {
  const hz = lfoSpeedHz(speedByte);
  if (hz !== null) return hz;
  const bars = [1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 4, 8][Math.max(0, Math.min(127, speedByte)) >> 4]! / 4;
  return tempo / 240 / bars;
}

/**
 * TE's LFO preview: the wave at its depth (a flat line when off) and a dot running along it at its speed, `t` in
 * seconds. Lit in the LFO page's colour (TE: purple).
 */
export function teLfoPreview(bytes: readonly number[], t: number, tempo: number, lit: boolean) {
  const depth = lfoDepth(bytes[13] ?? 128);
  const s = lfoShape(bytes[16] ?? 0);
  const oneShot = s.mode === "one-shot";
  const W = 1000;
  const H = 200;
  const cycles = oneShot ? 1 : 2;
  const amp = Math.abs(depth) * Math.sign(depth || 1);
  const path = wavePath(s.name, cycles, W, H, amp, oneShot);
  const hz = lfoHz(bytes[14] ?? 0, tempo);
  const phase = oneShot ? Math.min(1, (t * hz) % 2) : (t * hz) % cycles;
  const y = oneShot ? (phase < 1 ? 1 - 2 * phase : -1) : waveAt(s.name, phase);
  const dx = (phase / cycles) * W;
  const dy = H / 2 - (H / 2) * amp * y;
  return svg`<svg class=${`te-preview ${lit ? "lit" : "off"}`} viewBox="-20 -20 1040 240" aria-hidden="true">
    <line class="axis" x1="0" y1=${H / 2} x2=${W} y2=${H / 2} />
    <path class=${depth ? "wave" : "wave flat"} d=${path} />
    ${depth ? svg`<circle class="run" cx=${f(dx)} cy=${f(dy)} r="14" />` : null}
  </svg>`;
}

/** zoon's glyph for a step component (TE's icons are its own artwork): 100 × 100, drawn in the current colour. */
export function componentGlyph(name: string) {
  const p = (d: string) => svg`<path d=${d} />`;
  let body: unknown;
  switch (name) {
    case "pulse":
      body = p("M22 30v40M50 30v40M78 30v40");
      break;
    case "hold":
      body = p("M18 50h64M18 38v24M82 38v24");
      break;
    case "multiply":
      body = p("M28 28l44 44M72 28l-44 44");
      break;
    case "velocity":
      body = p("M24 76v-14M44 76v-28M64 76v-42M84 76v-56");
      break;
    case "ramp up":
      body = p("M16 78h22v-18h22v-18h22v-18");
      break;
    case "ramp down":
      body = p("M16 22h22v18h22v18h22v18");
      break;
    case "random":
      body = svg`<g class="dots"><circle cx="24" cy="66" r="7" /><circle cx="44" cy="30" r="7" /><circle cx="62" cy="58" r="7" /><circle cx="80" cy="36" r="7" /></g>`;
      break;
    case "glide":
      body = p("M14 72C44 72 56 28 86 28");
      break;
    case "sweep":
      body = p("M12 50C24 18 38 18 50 50S76 82 88 50");
      break;
    case "tonality":
      body = p("M16 74h14v-10h14v-10h14v-10h14v-10h14");
      break;
    case "jump":
      body = p("M16 70C24 24 72 24 80 64M70 56l10 10 10-12");
      break;
    default: {
      const letter = name[0]!.toUpperCase();
      body = svg`${p("M50 14l8 22 22 8-22 8-8 22-8-22-22-8 22-8z")}<text x="50" y="96" text-anchor="middle">${letter}</text>`;
    }
  }
  return svg`<svg class="cglyph" viewBox="0 0 100 100" aria-hidden="true">${body}</svg>`;
}
