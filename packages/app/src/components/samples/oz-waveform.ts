import { OPZ_SAMPLE_RATE } from "@zoon/core";
import { css, html, LitElement } from "lit";
import { base } from "../../styles/shared.ts";
import { drawRegionWave, fitCanvas, nearestZeroCrossing } from "./wave.ts";

/**
 * A point on the waveform: a full-height line with a flag on top in its dial's colour, a slice's ink line with its
 * number, or a grip (a small ink square on the bottom edge, a fade's end, grabbed there).
 */
export interface WaveMarker {
  id: string;
  frame: number;
  colour: "green" | "blue" | "ink";
  /** Which way its flag points (into the stretch it opens or closes), none, or a grip. */
  flag: "right" | "left" | "none" | "grip";
  /** Loop points are dashed, and slices past the last key. */
  dashed?: boolean;
  /** A slice's number, by its line's top. */
  label?: string;
  /** A grip kept 5px inside the region's start (1) or end (−1), so it can be grabbed at 0. */
  inset?: 1 | -1;
}

/** A loop's crossfade: the stretch it fades (`to`) and the one it fades in from (`from`), in frames. */
export interface WaveCrossfade {
  to: [number, number];
  from: [number, number];
}

/** Frames per second of every sample here. */
const RATE = OPZ_SAMPLE_RATE;
/** The narrowest view, in frames. */
const MIN_SPAN = 48;
/** Steps of the time ruler, in seconds. */
const STEPS = [0.0005, 0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20];
const RULER = 18;

/**
 * A sound's waveform with its markers (start and end, loop in and out), zoomed and scrolled: ctrl/⌘ + wheel or a
 * pinch zooms around the pointer, a sideways wheel or a drag on the wave scrolls, the buttons under it zoom in, out,
 * onto the region or out to the whole sound. Under the wave, the whole sound with the view's window: drag the window
 * to scroll, press beside it to jump there. Dragging a marker moves it (snapped to the nearest zero crossing when
 * `snap`, unless alt is held): `marker-move` with its id and frame. The playhead is set from outside, per frame. A
 * loop is a faint ink band.
 */
export class OzWaveform extends LitElement {
  static properties = {
    pcm: { attribute: false },
    markers: { attribute: false },
    region: { attribute: false },
    loop: { attribute: false },
    ghosts: { attribute: false },
    fades: { attribute: false },
    crossfade: { attribute: false },
    fitKey: { type: String },
    snap: { type: Boolean },
    label: { type: String },
    span: { state: true },
  };
  declare pcm: Int16Array | null;
  declare markers: WaveMarker[];
  /** The stretch that plays: the rest is dimmed. */
  declare region: [number, number] | null;
  /** The loop, bracketed under the wave. */
  declare loop: [number, number] | null;
  /** Other keys' regions on the same sound, as marks along the bottom. */
  declare ghosts: [number, number][];
  /**
   * Where the fade in ends and the fade out begins (frames), or null. Each is a line from silence at the region's edge
   * to full volume, what it leaves darkened under it and what it takes away lightened over it.
   */
  declare fades: { in: number; out: number } | null;
  declare crossfade: WaveCrossfade | null;
  /** When it changes, the view fits the region again (another key, another sound). */
  declare fitKey: string;
  declare snap: boolean;
  declare label: string;
  /** The view, in frames: [first, last + 1). */
  declare span: [number, number];

  #canvas: HTMLCanvasElement | null = null;
  #over: HTMLCanvasElement | null = null;
  #overDrag: { id: number; x: number; span: [number, number] } | null = null;
  #resize: ResizeObserver | null = null;
  #drag: { kind: "marker"; id: string } | { kind: "pan"; x: number; span: [number, number] } | null = null;
  /** A press on the wave away from a marker: a click (`wave-press`) unless it moves. */
  #press: { id: number; x: number } | null = null;
  #pointers = new Map<number, number>();
  #pinch: { distance: number; span: [number, number]; centre: number } | null = null;
  #playhead: number | null = null;
  #fitted = "";
  #colours: Record<string, string> | null = null;
  #scheme = globalThis.matchMedia?.("(prefers-color-scheme: dark)");

  static styles = [
    base,
    css`
      :host {
        display: grid;
        gap: var(--s2);
      }
      .wave {
        position: relative;
        height: 176px;
        background: var(--surface);
        box-shadow: inset 0 0 0 1px var(--rule);
        touch-action: pan-y;
        cursor: crosshair;
        overflow: hidden;
      }
      .wave.zoomed {
        cursor: grab;
      }
      .wave.dragging {
        cursor: grabbing;
      }
      canvas {
        display: block;
        width: 100%;
        height: 100%;
      }
      /* the whole sound, the view's window on it */
      .over {
        height: 24px;
        cursor: pointer;
        touch-action: none;
      }
      /* tabs (slotted) on its hairline, as the navbar's, the zoom on the right */
      .bar {
        display: flex;
        flex-wrap: wrap;
        justify-content: space-between;
        align-items: stretch;
        gap: 0 var(--s3);
        border-bottom: 1px solid var(--rule);
      }
      .zoom {
        display: flex;
        align-items: center;
        gap: var(--s1);
        margin-left: auto;
      }
      .bar .btn {
        min-width: 36px;
      }
      @media (max-width: 599px) {
        .wave {
          height: 136px;
        }
      }
    `,
  ];

  constructor() {
    super();
    this.pcm = null;
    this.markers = [];
    this.region = null;
    this.loop = null;
    this.ghosts = [];
    this.fades = null;
    this.crossfade = null;
    this.fitKey = "";
    this.snap = true;
    this.label = "waveform";
    this.span = [0, 1];
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.#scheme?.addEventListener("change", this.#onScheme);
  }

  disconnectedCallback(): void {
    this.#resize?.disconnect();
    this.#resize = null;
    this.#scheme?.removeEventListener("change", this.#onScheme);
    super.disconnectedCallback();
  }

  #onScheme = () => {
    this.#colours = null;
    this.#draw();
  };

  firstUpdated(): void {
    this.#canvas = this.renderRoot.querySelector(".wave canvas");
    this.#over = this.renderRoot.querySelector("canvas.over");
    this.#resize = new ResizeObserver(() => this.#draw());
    this.#resize.observe(this.renderRoot.querySelector(".wave")!);
  }

  get #length(): number {
    return this.pcm?.length ?? 1;
  }

  willUpdate(): void {
    const key = `${this.fitKey}:${this.#length}`;
    if (key !== this.#fitted) {
      this.#fitted = key;
      this.fit();
    }
  }

  updated(): void {
    this.#draw();
  }

  #setSpan(start: number, end: number): void {
    const length = this.#length;
    let width = Math.max(Math.min(MIN_SPAN, length), Math.min(length, end - start));
    width = Math.round(width);
    const s = Math.round(Math.max(0, Math.min(start, length - width)));
    this.span = [s, s + width];
  }

  /** Zoom onto the region (a margin around it), or the whole sound without one. */
  fit(): void {
    if (!this.region) {
      this.showAll();
      return;
    }
    const [a, b] = this.region;
    const margin = Math.max(MIN_SPAN, (b - a) * 0.08);
    this.#setSpan(a - margin, b + margin);
  }

  showAll(): void {
    this.#setSpan(0, this.#length);
  }

  /** Zoom by `factor` (< 1 in) around a frame (the view's centre by default). */
  zoom(factor: number, centre = (this.span[0] + this.span[1]) / 2): void {
    const [s, e] = this.span;
    const width = (e - s) * factor;
    const at = (centre - s) / (e - s);
    this.#setSpan(centre - width * at, centre - width * at + width);
  }

  /** The playhead in frames (null: none), drawn at once. */
  setPlayhead(frame: number | null): void {
    if (frame === this.#playhead) return;
    this.#playhead = frame;
    this.#draw();
  }

  #colour(name: string): string {
    if (!this.#colours) {
      const cs = getComputedStyle(this);
      this.#colours = Object.fromEntries(
        [
          "--ink",
          "--ink-2",
          "--ink-3",
          "--rule",
          "--surface",
          "--surface-2",
          "--green-fill",
          "--blue-fill",
          "--key-off",
        ].map((n) => [n, cs.getPropertyValue(n).trim() || "#888"]),
      );
    }
    return this.#colours[name] ?? "#888";
  }

  #frameAt(clientX: number): number {
    const rect = this.#canvas!.getBoundingClientRect();
    const [s, e] = this.span;
    return s + ((clientX - rect.left) / Math.max(1, rect.width)) * (e - s);
  }

  #xOf(frame: number, width: number): number {
    const [s, e] = this.span;
    return ((frame - s) / (e - s)) * width;
  }

  /** Where a grip is drawn and grabbed: at its frame, kept inside the region's edge it belongs to. */
  #gripX(m: WaveMarker, width: number): number {
    const x = this.#xOf(m.frame, width);
    if (!m.inset || !this.region) return x;
    return m.inset > 0
      ? Math.max(x, this.#xOf(this.region[0], width) + 5)
      : Math.min(x, this.#xOf(this.region[1], width) - 5);
  }

  #draw(): void {
    const canvas = this.#canvas;
    if (!canvas) return;
    const dpr = globalThis.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const g = canvas.getContext("2d");
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const waveH = h - RULER;
    const mid = waveH / 2;
    const [s, e] = this.span;
    const pcm = this.pcm;

    if (this.region) {
      const x0 = this.#xOf(this.region[0], w);
      const x1 = this.#xOf(this.region[1], w);
      g.fillStyle = this.#colour("--surface-2");
      g.fillRect(x0, 0, x1 - x0, waveH);
    }
    g.fillStyle = this.#colour("--rule");
    g.fillRect(0, Math.round(mid), w, 1);

    if (pcm?.length) {
      drawRegionWave(
        g,
        pcm,
        { f0: s, f1: e, width: w, mid, half: mid - 4 },
        this.region,
        { colour: this.#colour("--ink"), alpha: 1, line: 1.5, dotsBelow: 0.12 },
        { colour: this.#colour("--ink-3"), alpha: 0.5, line: 1.5, dotsBelow: 0.12 },
      );
    }

    // other keys on this sound, along the bottom of the wave
    g.fillStyle = this.#colour("--ink-3");
    g.globalAlpha = 0.45;
    for (const [a, b] of this.ghosts) {
      const x0 = this.#xOf(a, w);
      const x1 = this.#xOf(b, w);
      if (x1 < 0 || x0 > w) continue;
      g.fillRect(x0, waveH - 4, Math.max(1, x1 - x0), 3);
    }
    g.globalAlpha = 1;

    if (this.loop) {
      const x0 = this.#xOf(this.loop[0], w);
      const x1 = this.#xOf(this.loop[1], w);
      g.fillStyle = this.#colour("--ink");
      g.globalAlpha = 0.1;
      g.fillRect(x0, 0, x1 - x0, waveH);
      g.globalAlpha = 1;
    }

    if (this.crossfade) {
      // the stretch it fades hatched one way, the audio it mixes in the other, the same weight
      const band = ([a, b]: [number, number], dir: 1 | -1) => {
        const x0 = this.#xOf(a, w);
        const x1 = this.#xOf(b, w);
        g.save();
        g.beginPath();
        g.rect(x0, 0, x1 - x0, waveH);
        g.clip();
        g.globalAlpha = 0.3;
        g.lineWidth = 1;
        g.strokeStyle = this.#colour("--ink");
        for (let x = x0 - waveH; x < x1 + waveH; x += 6) {
          g.beginPath();
          g.moveTo(x, dir > 0 ? waveH : 0);
          g.lineTo(x + waveH * 0.6, dir > 0 ? 0 : waveH);
          g.stroke();
        }
        g.restore();
      };
      band(this.crossfade.from, -1);
      band(this.crossfade.to, 1);
    }

    if (this.fades && this.region) {
      // a line from silence at the edge to full volume where the fade ends, darkened under, lightened over
      const [rs, re] = this.region;
      const fade = (edge: number, full: number) => {
        const xe = this.#xOf(edge, w);
        const xf = this.#xOf(full, w);
        if (Math.abs(xf - xe) < 0.5) return;
        const shade = (corner: number, colour: string, alpha: number) => {
          g.fillStyle = this.#colour(colour);
          g.globalAlpha = alpha;
          g.beginPath();
          g.moveTo(xe, waveH);
          g.lineTo(xf, 0);
          g.lineTo(corner === 0 ? xe : xf, corner === 0 ? 0 : waveH);
          g.closePath();
          g.fill();
        };
        shade(0, "--surface", 0.6);
        shade(1, "--ink", 0.1);
        g.globalAlpha = 1;
        g.strokeStyle = this.#colour("--ink");
        g.lineWidth = 1.5;
        g.beginPath();
        g.moveTo(xe, waveH);
        g.lineTo(xf, 0);
        g.stroke();
      };
      fade(rs, this.fades.in);
      fade(re, this.fades.out);
    }

    for (const m of this.markers) {
      const x = Math.round(this.#xOf(m.frame, w));
      if (x < -12 || x > w + 12) continue;
      if (m.flag === "grip") {
        g.fillStyle = this.#colour("--ink");
        g.fillRect(Math.round(this.#gripX(m, w)) - 4.5, waveH - 9, 9, 9);
        continue;
      }
      const colour = this.#colour(
        m.colour === "green" ? "--green-fill" : m.colour === "blue" ? "--blue-fill" : "--ink",
      );
      g.strokeStyle = colour;
      g.fillStyle = colour;
      g.lineWidth = m.colour === "ink" ? 1.5 : 2;
      g.setLineDash(m.dashed ? [5, 4] : []);
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, waveH);
      g.stroke();
      g.setLineDash([]);
      if (m.label) {
        g.font = "700 10px Archivo, system-ui, sans-serif";
        g.textBaseline = "top";
        g.fillText(m.label, x + 4, 3);
      }
      if (m.flag === "none") continue;
      const dir = m.flag === "right" ? 1 : -1;
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x + dir * 12, 0);
      g.lineTo(x + dir * 12, 10);
      g.lineTo(x, 16);
      g.closePath();
      g.fill();
    }

    if (this.#playhead !== null) {
      const x = Math.round(this.#xOf(this.#playhead, w)) + 0.5;
      g.strokeStyle = this.#colour("--ink");
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, waveH);
      g.stroke();
    }

    // the time ruler
    g.fillStyle = this.#colour("--rule");
    g.fillRect(0, waveH, w, 1);
    const seconds = (e - s) / RATE;
    const step = STEPS.find((st) => (st / seconds) * w >= 72) ?? STEPS.at(-1)!;
    const digits = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
    g.font = "600 10px Archivo, system-ui, sans-serif";
    g.textBaseline = "middle";
    g.fillStyle = this.#colour("--ink-3");
    for (let t = Math.ceil(s / RATE / step) * step; t * RATE <= e; t += step) {
      const x = Math.round(this.#xOf(t * RATE, w)) + 0.5;
      g.fillRect(x - 0.5, waveH, 1, 4);
      g.fillText(`${t.toFixed(digits)} s`, x + 3, waveH + RULER / 2 + 1);
    }
    this.#drawOver();
  }

  #drawOver(): void {
    const canvas = this.#over;
    const pcm = this.pcm;
    if (!canvas || !pcm?.length) return;
    const g = fitCanvas(canvas);
    if (!g) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const n = pcm.length;
    const region = this.region;
    drawRegionWave(
      g,
      pcm,
      { f0: 0, f1: n, width: w, mid: h / 2, half: h / 2 - 2 },
      region,
      { colour: this.#colour("--ink-2"), alpha: 1, line: 1 },
      { colour: this.#colour("--ink-3"), alpha: 0.35, line: 1 },
    );
    const [s, e] = this.span;
    const x0 = Math.round((s / n) * w);
    const x1 = Math.max(x0 + 4, Math.round((e / n) * w));
    g.fillStyle = this.#colour("--ink");
    g.globalAlpha = 0.06;
    g.fillRect(x0, 0, x1 - x0, h);
    g.globalAlpha = 1;
    g.strokeStyle = this.#colour("--ink");
    g.lineWidth = 1.5;
    g.strokeRect(x0 + 0.75, 0.75, x1 - x0 - 1.5, h - 1.5);
  }

  /** Press on the overview: inside the window drags it, beside it moves the view there first. */
  #overDown = (e: PointerEvent) => {
    if (e.button > 0 || !this.#over) return;
    const rect = this.#over.getBoundingClientRect();
    const n = this.#length;
    const at = ((e.clientX - rect.left) / Math.max(1, rect.width)) * n;
    const [s, end] = this.span;
    if (at < s || at > end) {
      const width = end - s;
      this.#setSpan(at - width / 2, at + width / 2);
    }
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    this.#overDrag = { id: e.pointerId, x: e.clientX, span: [...this.span] };
    e.preventDefault();
  };

  #overMove = (e: PointerEvent) => {
    const d = this.#overDrag;
    if (!d || d.id !== e.pointerId || !this.#over) return;
    const rect = this.#over.getBoundingClientRect();
    const shift = ((e.clientX - d.x) / Math.max(1, rect.width)) * this.#length;
    this.#setSpan(d.span[0] + shift, d.span[1] + shift);
  };

  #overUp = () => {
    this.#overDrag = null;
  };

  /** The marker under the pointer: a grip only in the wave's top band, where it sits, the lines elsewhere. */
  #hit(clientX: number, touch: boolean, clientY = Number.NEGATIVE_INFINITY): WaveMarker | null {
    const rect = this.#canvas!.getBoundingClientRect();
    const reach = touch ? 18 : 9;
    const near = (list: WaveMarker[]) => {
      let best: WaveMarker | null = null;
      let dist = reach;
      for (const m of list) {
        const d = Math.abs(rect.left + this.#gripX(m, rect.width) - clientX);
        if (d <= dist) [best, dist] = [m, d];
      }
      return best;
    };
    const bottom = clientY - rect.top >= rect.height - RULER - (touch ? 22 : 14);
    const grip = bottom ? near(this.markers.filter((m) => m.flag === "grip")) : null;
    return grip ?? near(this.markers.filter((m) => m.flag !== "grip"));
  }

  get #zoomed(): boolean {
    return this.span[1] - this.span[0] < this.#length;
  }

  #onDown = (e: PointerEvent) => {
    if (!this.#canvas || e.button > 0) return;
    this.#pointers.set(e.pointerId, e.clientX);
    if (this.#pointers.size === 2) {
      const [a, b] = [...this.#pointers.values()];
      this.#drag = null;
      this.#pinch = { distance: Math.abs(a! - b!), span: [...this.span], centre: this.#frameAt((a! + b!) / 2) };
      return;
    }
    const marker = this.#hit(e.clientX, e.pointerType !== "mouse", e.clientY);
    this.#press = marker ? null : { id: e.pointerId, x: e.clientX };
    if (marker) this.#drag = { kind: "marker", id: marker.id };
    else if (this.#zoomed) this.#drag = { kind: "pan", x: e.clientX, span: [...this.span] };
    else return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    e.preventDefault();
    this.requestUpdate();
  };

  #onMove = (e: PointerEvent) => {
    if (this.#pointers.has(e.pointerId)) this.#pointers.set(e.pointerId, e.clientX);
    if (this.#pinch && this.#pointers.size === 2) {
      const [a, b] = [...this.#pointers.values()];
      const ratio = this.#pinch.distance / Math.max(8, Math.abs(a! - b!));
      const [s, end] = this.#pinch.span;
      const width = (end - s) * ratio;
      const at = (this.#pinch.centre - s) / (end - s);
      this.#setSpan(this.#pinch.centre - width * at, this.#pinch.centre - width * at + width);
      return;
    }
    if (this.#press && Math.abs(e.clientX - this.#press.x) > 4) this.#press = null;
    const drag = this.#drag;
    if (!drag) {
      const over = e.pointerType === "mouse" && this.#canvas ? this.#hit(e.clientX, false, e.clientY) : null;
      this.#canvas?.style.setProperty("cursor", over ? "ew-resize" : "");
      return;
    }
    if (drag.kind === "pan") {
      const rect = this.#canvas!.getBoundingClientRect();
      const [s, end] = drag.span;
      const shift = ((drag.x - e.clientX) / Math.max(1, rect.width)) * (end - s);
      this.#setSpan(s + shift, end + shift);
      return;
    }
    let frame = Math.round(Math.max(0, Math.min(this.#length, this.#frameAt(e.clientX))));
    if (this.snap && !e.altKey && this.pcm) frame = nearestZeroCrossing(this.pcm, frame);
    this.dispatchEvent(
      new CustomEvent("marker-move", { detail: { id: drag.id, frame }, bubbles: true, composed: true }),
    );
  };

  #onUp = (e: PointerEvent) => {
    const press = this.#press;
    this.#press = null;
    if (press?.id === e.pointerId && e.type === "pointerup" && this.#pointers.size === 1) {
      const frame = Math.round(Math.max(0, Math.min(this.#length, this.#frameAt(e.clientX))));
      this.dispatchEvent(new CustomEvent("wave-press", { detail: { frame }, bubbles: true, composed: true }));
    }
    this.#pointers.delete(e.pointerId);
    if (this.#pointers.size < 2) this.#pinch = null;
    if (this.#drag) {
      this.#drag = null;
      this.requestUpdate();
    }
  };

  /** A double-click on a marker: `marker-dblclick` with its id (a slice placed by hand goes). */
  #onDblClick = (e: MouseEvent) => {
    const m = this.#canvas ? this.#hit(e.clientX, false, e.clientY) : null;
    if (m)
      this.dispatchEvent(new CustomEvent("marker-dblclick", { detail: { id: m.id }, bubbles: true, composed: true }));
  };

  #onWheel = (e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      this.zoom(Math.exp(e.deltaY * 0.01), this.#frameAt(e.clientX));
    } else if (this.#zoomed && (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY))) {
      e.preventDefault();
      const rect = this.#canvas!.getBoundingClientRect();
      const [s, end] = this.span;
      const shift = (((e.shiftKey ? e.deltaY : 0) + e.deltaX) / Math.max(1, rect.width)) * (end - s);
      this.#setSpan(s + shift, end + shift);
    }
  };

  render() {
    const [s, e] = this.span;
    const all = !this.#zoomed;
    return html`<div
        class="wave ${all ? "" : "zoomed"} ${this.#drag ? "dragging" : ""}"
        @pointerdown=${this.#onDown}
        @pointermove=${this.#onMove}
        @pointerup=${this.#onUp}
        @pointercancel=${this.#onUp}
        @wheel=${this.#onWheel}
        @dblclick=${this.#onDblClick}
      >
        <canvas role="img" aria-label=${this.label}></canvas>
      </div>
      <canvas
        class="over"
        aria-hidden="true"
        @pointerdown=${this.#overDown}
        @pointermove=${this.#overMove}
        @pointerup=${this.#overUp}
        @pointercancel=${this.#overUp}
      ></canvas>
      <div class="bar">
        <slot name="bar"></slot>
        <span class="zoom">
        <button class="btn quiet small" aria-label="zoom out" title="zoom out (ctrl + wheel)" ?disabled=${all} @click=${() => this.zoom(2)}>−</button>
        <button
          class="btn quiet small"
          aria-label="zoom in"
          title="zoom in (ctrl + wheel)"
          ?disabled=${e - s <= MIN_SPAN}
          @click=${() => this.zoom(0.5)}
        >+</button>
        <button class="btn quiet small" ?disabled=${!this.region} @click=${() => this.fit()}>fit</button>
        <button class="btn quiet small" ?disabled=${all} @click=${() => this.showAll()}>all</button>
        </span>
      </div>`;
  }
}

customElements.define("oz-waveform", OzWaveform);

declare global {
  interface HTMLElementTagNameMap {
    "oz-waveform": OzWaveform;
  }
}
