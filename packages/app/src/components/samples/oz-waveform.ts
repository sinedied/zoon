import { OPZ_SAMPLE_RATE } from "@zoon/core";
import { css, html, LitElement } from "lit";
import { base } from "../../styles/shared.ts";
import { drawPeaks, fitCanvas, nearestZeroCrossing } from "./wave.ts";

/** A point on the waveform, drawn as a full-height line with a flag on top, in its dial's colour. */
export interface WaveMarker {
  id: string;
  frame: number;
  colour: "green" | "blue";
  /** Which way its flag points: into the stretch it opens or closes. */
  flag: "right" | "left";
  /** Loop points are dashed. */
  dashed?: boolean;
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
      .bar {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        align-items: center;
        gap: var(--s1);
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
        ["--ink", "--ink-2", "--ink-3", "--rule", "--surface-2", "--green-fill", "--blue-fill", "--key-off"].map(
          (n) => [n, cs.getPropertyValue(n).trim() || "#888"],
        ),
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
      const inside = (f: number) => !this.region || (f >= this.region[0] && f < this.region[1]);
      const perPx = (e - s) / w;
      const scale = (mid - 4) / 32768;
      for (const pass of [false, true]) {
        g.strokeStyle = this.#colour(pass ? "--ink" : "--ink-3");
        g.fillStyle = g.strokeStyle;
        g.globalAlpha = pass ? 1 : 0.5;
        g.beginPath();
        if (perPx >= 1) {
          for (let x = 0; x < w; x++) {
            const f0 = Math.floor(s + x * perPx);
            if (inside(f0) !== pass) continue;
            const f1 = Math.min(pcm.length, Math.max(f0 + 1, Math.floor(s + (x + 1) * perPx)));
            let lo = 32767;
            let hi = -32768;
            for (let f = f0; f < f1; f++) {
              const v = pcm[f]!;
              if (v < lo) lo = v;
              if (v > hi) hi = v;
            }
            if (lo > hi) continue;
            g.moveTo(x + 0.5, mid - hi * scale);
            g.lineTo(x + 0.5, mid - lo * scale + 1);
          }
          g.lineWidth = 1;
          g.stroke();
        } else {
          // zoomed in past one frame a pixel: the samples themselves, joined
          let open = false;
          for (let f = Math.floor(s); f <= Math.min(pcm.length - 1, Math.ceil(e)); f++) {
            const x = this.#xOf(f + 0.5, w);
            const y = mid - pcm[f]! * scale;
            if (inside(f) !== pass) {
              open = false;
              continue;
            }
            if (open) g.lineTo(x, y);
            else g.moveTo(x, y);
            open = true;
            if (perPx < 0.12) g.fillRect(x - 1.5, y - 1.5, 3, 3);
          }
          g.lineWidth = 1.5;
          g.stroke();
        }
      }
      g.globalAlpha = 1;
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

    for (const m of this.markers) {
      const x = Math.round(this.#xOf(m.frame, w));
      if (x < -12 || x > w + 12) continue;
      const colour = this.#colour(m.colour === "green" ? "--green-fill" : "--blue-fill");
      g.strokeStyle = colour;
      g.fillStyle = colour;
      g.lineWidth = 2;
      g.setLineDash(m.dashed ? [5, 4] : []);
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, waveH);
      g.stroke();
      g.setLineDash([]);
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
    drawPeaks(g, pcm, {
      f0: 0,
      f1: n,
      width: w,
      mid: h / 2,
      half: h / 2 - 2,
      isInside: (f) => !region || (f >= region[0] && f < region[1]),
      inside: this.#colour("--ink-2"),
      outside: this.#colour("--ink-3"),
      outsideAlpha: 0.35,
    });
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

  #hit(clientX: number, touch: boolean): WaveMarker | null {
    const rect = this.#canvas!.getBoundingClientRect();
    const reach = touch ? 18 : 9;
    let best: WaveMarker | null = null;
    let dist = reach;
    for (const m of this.markers) {
      const d = Math.abs(rect.left + this.#xOf(m.frame, rect.width) - clientX);
      if (d <= dist) [best, dist] = [m, d];
    }
    return best;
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
    const marker = this.#hit(e.clientX, e.pointerType !== "mouse");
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
    const drag = this.#drag;
    if (!drag) {
      const over = e.pointerType === "mouse" && this.#canvas ? this.#hit(e.clientX, false) : null;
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
    this.#pointers.delete(e.pointerId);
    if (this.#pointers.size < 2) this.#pinch = null;
    if (this.#drag) {
      this.#drag = null;
      this.requestUpdate();
    }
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
      </div>`;
  }
}

customElements.define("oz-waveform", OzWaveform);

declare global {
  interface HTMLElementTagNameMap {
    "oz-waveform": OzWaveform;
  }
}
