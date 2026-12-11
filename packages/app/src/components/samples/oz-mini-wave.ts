import { OPZ_SAMPLE_RATE } from "@zoon/core";
import { css, html, LitElement } from "lit";
import { base } from "../../styles/shared.ts";
import { lofiMarkStyles } from "./lofi-mark.ts";
import { drawRegionWave, fitCanvas, nearestZeroCrossing, readColours, samePoints } from "./wave.ts";

/** A handle on the row's waveform. */
export type TrimHandle = "start" | "end" | "in" | "out";

const COLOURS = ["--ink", "--ink-3", "--green-fill", "--blue-fill"] as const;

/**
 * A row's waveform: the sound (or the stretch `view` asks for), the stretch that plays bright and the rest faint, its
 * start (green) and end (blue) as lines with a grip on top. A loop is a faint ink band between its dashed loop in and
 * out. Dragging a line moves it, snapped to the nearest zero crossing unless alt is held: `trim` with the handle and
 * its frame. The view holds still while a line is dragged, so a line dragged past an edge goes on into the sound. The
 * length that plays sits in the corner, and `setPlayhead` shows where it plays.
 */
export class OzMiniWave extends LitElement {
  static properties = {
    pcm: { attribute: false },
    region: { attribute: false, hasChanged: (a: number[], b: number[]) => !samePoints(a, b) },
    loop: { attribute: false, hasChanged: (a: number[] | null, b: number[] | null) => !samePoints(a, b) },
    view: { attribute: false, hasChanged: (a: number[] | null, b: number[] | null) => !samePoints(a, b) },
    label: { type: String },
    mark: { type: String },
  };
  declare pcm: Int16Array | null;
  /** [start, end) in frames. */
  declare region: [number, number];
  /** [in, out] in frames, or null. */
  declare loop: [number, number] | null;
  /** The frames shown, [from, to), or null for the whole sound. */
  declare view: [number, number] | null;
  declare label: string;
  /** A lo-fi mark on its length (`lofiMark`), or "". */
  declare mark: string;

  #canvas: HTMLCanvasElement | null = null;
  #resize: ResizeObserver | null = null;
  #drag: { handle: TrimHandle; view: [number, number] } | null = null;
  #playhead: number | null = null;
  #colours: Record<string, string> | null = null;
  #scheme = globalThis.matchMedia?.("(prefers-color-scheme: dark)");

  static styles = [
    base,
    css`
      :host {
        display: block;
        position: relative;
        min-width: 0;
        height: 32px;
        touch-action: pan-y;
      }
      canvas {
        display: block;
        width: 100%;
        height: 100%;
      }
      .ph {
        position: absolute;
        top: 0;
        left: 0;
        width: 1px;
        height: 100%;
        background: var(--ink);
        pointer-events: none;
        will-change: transform;
      }
      .len {
        position: absolute;
        right: 3px;
        bottom: 0;
        padding: 0 2px;
        background: color-mix(in srgb, var(--bg) 80%, transparent);
        color: var(--ink-3);
        font-stretch: 75%;
        font-weight: 600;
        font-size: 0.625rem;
        line-height: 1.3;
        pointer-events: none;
      }
    `,
    lofiMarkStyles,
    // the length badge is already a chip in the corner: it keeps its padding and place
    css`
      .len:is(.x2, .x4, .x8) {
        margin: 0;
        padding: 0 2px;
      }
    `,
  ];

  constructor() {
    super();
    this.pcm = null;
    this.region = [0, 0];
    this.loop = null;
    this.view = null;
    this.label = "";
    this.mark = "";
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
    this.#canvas = this.renderRoot.querySelector("canvas");
    this.#resize = new ResizeObserver(() => this.#draw());
    this.#resize.observe(this);
  }

  updated(): void {
    this.#draw();
  }

  /** The frames drawn: the view the drag started with while one runs. */
  #shown(): [number, number] {
    if (this.#drag) return this.#drag.view;
    const n = this.pcm?.length ?? 0;
    const v = this.view;
    return v && v[1] > v[0] ? [Math.max(0, v[0]), Math.min(n, v[1])] : [0, n];
  }

  /** Where a voice plays now, in the sound's frames (null: it doesn't), drawn at once. */
  setPlayhead(frame: number | null): void {
    if (frame === this.#playhead) return;
    this.#playhead = frame;
    this.#placePlayhead();
  }

  #placePlayhead(): void {
    const ph = this.renderRoot.querySelector<HTMLElement>(".ph");
    if (!ph) return;
    const [f0, f1] = this.#shown();
    const f = this.#playhead;
    const w = this.#canvas?.clientWidth ?? 0;
    if (f === null || f < f0 || f >= f1 || !w) {
      ph.hidden = true;
      return;
    }
    ph.hidden = false;
    ph.style.transform = `translateX(${Math.round(((f - f0) / (f1 - f0)) * w)}px)`;
  }

  #c(name: (typeof COLOURS)[number]): string {
    this.#colours ??= readColours(this, COLOURS);
    return this.#colours[name]!;
  }

  #draw(): void {
    const canvas = this.#canvas;
    const pcm = this.pcm;
    if (!canvas || !pcm?.length) return;
    const g = fitCanvas(canvas);
    if (!g) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const [f0, f1] = this.#shown();
    const x = (f: number) => ((f - f0) / Math.max(1, f1 - f0)) * w;
    const [s, e] = this.region;
    if (this.loop) {
      g.fillStyle = this.#c("--ink");
      g.globalAlpha = 0.1;
      g.fillRect(x(this.loop[0]), 0, x(this.loop[1]) - x(this.loop[0]), h);
      g.globalAlpha = 1;
    }
    drawRegionWave(
      g,
      pcm,
      { f0, f1, width: w, mid: h / 2, half: h / 2 - 2 },
      [s, e],
      { colour: this.#c("--ink"), alpha: 1, line: 1.25 },
      { colour: this.#c("--ink-3"), alpha: 0.35, line: 1.25 },
    );
    const line = (f: number, colour: string, dir: 1 | -1, dashed: boolean) => {
      const px = Math.round(x(f)) + (dir > 0 ? 1 : -1);
      g.strokeStyle = colour;
      g.fillStyle = colour;
      g.lineWidth = 2;
      g.setLineDash(dashed ? [3, 3] : []);
      g.beginPath();
      g.moveTo(px, 0);
      g.lineTo(px, h);
      g.stroke();
      g.setLineDash([]);
      g.beginPath();
      g.moveTo(px, 0);
      g.lineTo(px + dir * 5, 0);
      g.lineTo(px, 5);
      g.fill();
    };
    line(s, this.#c("--green-fill"), 1, false);
    line(e, this.#c("--blue-fill"), -1, false);
    if (this.loop) {
      line(this.loop[0], this.#c("--green-fill"), 1, true);
      line(this.loop[1], this.#c("--blue-fill"), -1, true);
    }
    this.#placePlayhead();
  }

  #handles(): [TrimHandle, number][] {
    const out: [TrimHandle, number][] = [
      ["start", this.region[0]],
      ["end", this.region[1]],
    ];
    if (this.loop) out.push(["in", this.loop[0]], ["out", this.loop[1]]);
    return out;
  }

  /** The frame under the pointer, past the view's edges too (into the rest of the sound). */
  #frameAt(clientX: number): number {
    const rect = this.#canvas!.getBoundingClientRect();
    const n = this.pcm?.length ?? 1;
    const [f0, f1] = this.#shown();
    return Math.round(Math.max(0, Math.min(n, f0 + ((clientX - rect.left) / Math.max(1, rect.width)) * (f1 - f0))));
  }

  #hit(clientX: number, touch: boolean): TrimHandle | null {
    const rect = this.#canvas!.getBoundingClientRect();
    const [f0, f1] = this.#shown();
    let best: TrimHandle | null = null;
    let dist = touch ? 14 : 7;
    for (const [id, f] of this.#handles()) {
      if (f < f0 || f > f1) continue;
      const d = Math.abs(rect.left + ((f - f0) / Math.max(1, f1 - f0)) * rect.width - clientX);
      if (d <= dist) [best, dist] = [id, d];
    }
    return best;
  }

  #down = (e: PointerEvent) => {
    if (e.button > 0 || !this.#canvas || !this.pcm) return;
    const hit = this.#hit(e.clientX, e.pointerType !== "mouse");
    if (!hit) return;
    this.#drag = { handle: hit, view: this.#shown() };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    e.preventDefault();
  };

  #move = (e: PointerEvent) => {
    if (!this.#drag) {
      if (e.pointerType === "mouse" && this.#canvas) {
        this.#canvas.style.cursor = this.#hit(e.clientX, false) ? "ew-resize" : "";
      }
      return;
    }
    let frame = this.#frameAt(e.clientX);
    if (!e.altKey && this.pcm) frame = nearestZeroCrossing(this.pcm, frame);
    this.dispatchEvent(
      new CustomEvent("trim", { detail: { handle: this.#drag.handle, frame }, bubbles: true, composed: true }),
    );
  };

  #up = () => {
    if (!this.#drag) return;
    this.#drag = null;
    this.#draw();
  };

  render() {
    const seconds = (this.region[1] - this.region[0]) / OPZ_SAMPLE_RATE;
    return html`<canvas
        role="img"
        aria-label=${this.label}
        @pointerdown=${this.#down}
        @pointermove=${this.#move}
        @pointerup=${this.#up}
        @pointercancel=${this.#up}
      ></canvas
      ><i class="ph" hidden></i><span class="len ${this.mark}" aria-hidden="true">${seconds.toFixed(2)}</span>`;
  }
}

customElements.define("oz-mini-wave", OzMiniWave);

declare global {
  interface HTMLElementTagNameMap {
    "oz-mini-wave": OzMiniWave;
  }
}
