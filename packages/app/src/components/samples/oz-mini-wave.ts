import { OPZ_SAMPLE_RATE } from "@zoon/core";
import { css, html, LitElement } from "lit";
import { base } from "../../styles/shared.ts";
import { drawPeaks, fitCanvas, nearestZeroCrossing, readColours, samePoints } from "./wave.ts";

/** A handle on the row's waveform. */
export type TrimHandle = "start" | "end" | "in" | "out";

const COLOURS = ["--ink", "--ink-3", "--green-fill", "--blue-fill"] as const;

/**
 * A row's waveform: the whole sound, the stretch that plays bright and the rest faint, its start (green) and end
 * (blue) as lines with a grip on top. A loop is a faint ink band between its dashed loop in and out. Dragging a line
 * moves it, snapped to the nearest zero crossing unless alt is held: `trim` with the handle and its frame. The length
 * that plays sits in the corner.
 */
export class OzMiniWave extends LitElement {
  static properties = {
    pcm: { attribute: false },
    region: { attribute: false, hasChanged: (a: number[], b: number[]) => !samePoints(a, b) },
    loop: { attribute: false, hasChanged: (a: number[] | null, b: number[] | null) => !samePoints(a, b) },
    label: { type: String },
  };
  declare pcm: Int16Array | null;
  /** [start, end) in frames. */
  declare region: [number, number];
  /** [in, out] in frames, or null. */
  declare loop: [number, number] | null;
  declare label: string;

  #canvas: HTMLCanvasElement | null = null;
  #resize: ResizeObserver | null = null;
  #drag: TrimHandle | null = null;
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
  ];

  constructor() {
    super();
    this.pcm = null;
    this.region = [0, 0];
    this.loop = null;
    this.label = "";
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
    const n = pcm.length;
    const x = (f: number) => (f / n) * w;
    const [s, e] = this.region;
    if (this.loop) {
      g.fillStyle = this.#c("--ink");
      g.globalAlpha = 0.1;
      g.fillRect(x(this.loop[0]), 0, x(this.loop[1]) - x(this.loop[0]), h);
      g.globalAlpha = 1;
    }
    drawPeaks(g, pcm, {
      f0: 0,
      f1: n,
      width: w,
      mid: h / 2,
      half: h / 2 - 2,
      isInside: (f) => f >= s && f < e,
      inside: this.#c("--ink"),
      outside: this.#c("--ink-3"),
      outsideAlpha: 0.35,
    });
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
  }

  #handles(): [TrimHandle, number][] {
    const out: [TrimHandle, number][] = [
      ["start", this.region[0]],
      ["end", this.region[1]],
    ];
    if (this.loop) out.push(["in", this.loop[0]], ["out", this.loop[1]]);
    return out;
  }

  #frameAt(clientX: number): number {
    const rect = this.#canvas!.getBoundingClientRect();
    const n = this.pcm?.length ?? 1;
    return Math.round(Math.max(0, Math.min(n, ((clientX - rect.left) / Math.max(1, rect.width)) * n)));
  }

  #hit(clientX: number, touch: boolean): TrimHandle | null {
    const rect = this.#canvas!.getBoundingClientRect();
    const n = this.pcm?.length ?? 1;
    let best: TrimHandle | null = null;
    let dist = touch ? 14 : 7;
    for (const [id, f] of this.#handles()) {
      const d = Math.abs(rect.left + (f / n) * rect.width - clientX);
      if (d <= dist) [best, dist] = [id, d];
    }
    return best;
  }

  #down = (e: PointerEvent) => {
    if (e.button > 0 || !this.#canvas || !this.pcm) return;
    const hit = this.#hit(e.clientX, e.pointerType !== "mouse");
    if (!hit) return;
    this.#drag = hit;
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
      new CustomEvent("trim", { detail: { handle: this.#drag, frame }, bubbles: true, composed: true }),
    );
  };

  #up = () => {
    this.#drag = null;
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
      ><span class="len" aria-hidden="true">${seconds.toFixed(2)}</span>`;
  }
}

customElements.define("oz-mini-wave", OzMiniWave);

declare global {
  interface HTMLElementTagNameMap {
    "oz-mini-wave": OzMiniWave;
  }
}
