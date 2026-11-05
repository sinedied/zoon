import { css, html, LitElement } from "lit";
import { base } from "../../../../app/src/styles/shared.ts";
import type { Meter } from "../audio/messages.ts";
import { bench } from "../bench.ts";
import { noteName } from "../model/keys.ts";

const HISTORY = 240; // envelope view: meter messages kept (~4 s)
const STAGES = ["idle", "attack", "decay", "sustain", "release", "fade", "fade", "hold"];

function db(x: number): number {
  return x > 0 ? 20 * Math.log10(x) : Number.NEGATIVE_INFINITY;
}

function fmtDb(x: number): string {
  const d = db(x);
  return Number.isFinite(d) ? `${d.toFixed(1)}` : "−∞";
}

/**
 * What the engine does: oscilloscope and spectrum (an AnalyserNode after the worklet), peak and RMS meters per
 * channel in dBFS (from the worklet, exact Q31 values), and the envelope of every voice of the track over time.
 * In that order: scope, spectrum, envelopes, meters.
 */
export class WbScope extends LitElement {
  static properties = { meter: { state: true } };
  declare meter: Meter | null;

  #frame = 0;
  #off: (() => void) | null = null;
  #history: Array<Meter["voices"]> = [];
  #hold = [0, 0];
  #holdAt = [0, 0];
  #time = new Float32Array(4096);
  #freq = new Float32Array(2048);

  static styles = [
    base,
    css`
      :host {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
        gap: var(--s4);
      }
      figure {
        margin: 0;
        border-top: 1px solid var(--rule);
        padding: var(--s2) 0 0;
        display: grid;
        gap: var(--s1);
        align-content: start;
        min-width: 0;
      }
      canvas {
        width: 100%;
        height: 140px;
        display: block;
      }
      figcaption {
        display: flex;
        justify-content: space-between;
        gap: var(--s2);
      }
      .meters {
        display: grid;
        gap: var(--s2);
        align-content: start;
      }
      .bar {
        position: relative;
        height: 14px;
        background: var(--surface-2);
        border-radius: 3px;
        overflow: hidden;
      }
      .bar .rms,
      .bar .peak {
        position: absolute;
        inset: 0 auto 0 0;
      }
      .bar .peak {
        background: color-mix(in srgb, var(--ink) 25%, transparent);
      }
      .bar .rms {
        background: var(--ink);
      }
      .bar .hold {
        position: absolute;
        top: 0;
        bottom: 0;
        width: 2px;
        background: var(--red-fill);
      }
      .meter-row {
        display: grid;
        grid-template-columns: 12px 1fr auto;
        align-items: center;
        gap: var(--s2);
      }
      .meter-row .data {
        font-size: 0.75rem;
        white-space: nowrap;
      }
      .voices {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s1) var(--s3);
      }
    `,
  ];

  constructor() {
    super();
    this.meter = null;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.#off = bench.onMeter((m) => {
      this.#history.push(m.voices);
      if (this.#history.length > HISTORY) this.#history.shift();
      this.meter = m;
    });
    const loop = () => {
      this.#draw();
      this.#frame = requestAnimationFrame(loop);
    };
    this.#frame = requestAnimationFrame(loop);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#off?.();
    cancelAnimationFrame(this.#frame);
  }

  #canvas(id: string): CanvasRenderingContext2D | null {
    const c = this.renderRoot.querySelector<HTMLCanvasElement>(`#${id}`);
    if (!c) return null;
    const w = Math.round(c.clientWidth * devicePixelRatio);
    const h = Math.round(c.clientHeight * devicePixelRatio);
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const g = c.getContext("2d");
    g?.clearRect(0, 0, w, h);
    return g;
  }

  #draw(): void {
    const ink = getComputedStyle(this).getPropertyValue("--ink").trim() || "#111";
    const rule = getComputedStyle(this).getPropertyValue("--rule").trim() || "#ccc";
    const analyser = bench.audio.analyser;
    const scope = this.#canvas("scope");
    if (scope && analyser) {
      analyser.getFloatTimeDomainData(this.#time);
      const { width: w, height: h } = scope.canvas;
      const t = this.#time;
      let start = 0;
      for (let i = 1; i < t.length / 2; i++) {
        if (t[i - 1]! <= 0 && t[i]! > 0) {
          start = i;
          break;
        }
      }
      const n = 1024;
      scope.strokeStyle = rule;
      scope.beginPath();
      scope.moveTo(0, h / 2);
      scope.lineTo(w, h / 2);
      scope.stroke();
      scope.strokeStyle = ink;
      scope.lineWidth = devicePixelRatio;
      scope.beginPath();
      for (let i = 0; i < n; i++) {
        const x = (i / (n - 1)) * w;
        const y = h / 2 - (t[start + i] ?? 0) * (h / 2) * 0.95;
        if (i) scope.lineTo(x, y);
        else scope.moveTo(x, y);
      }
      scope.stroke();
    }
    const spec = this.#canvas("spectrum");
    if (spec && analyser) {
      analyser.getFloatFrequencyData(this.#freq);
      const { width: w, height: h } = spec.canvas;
      const nyquist = (bench.audio.context?.sampleRate ?? 44100) / 2;
      const bins = this.#freq.length;
      spec.strokeStyle = rule;
      for (const f of [100, 1000, 10000]) {
        const x = (Math.log(f / 20) / Math.log(nyquist / 20)) * w;
        spec.beginPath();
        spec.moveTo(x, 0);
        spec.lineTo(x, h);
        spec.stroke();
      }
      spec.strokeStyle = ink;
      spec.lineWidth = devicePixelRatio;
      spec.beginPath();
      for (let px = 0; px < w; px += 2) {
        const f = 20 * (nyquist / 20) ** (px / w);
        const v = this.#freq[Math.min(bins - 1, Math.round((f / nyquist) * bins))] ?? -140;
        const y = (Math.min(0, Math.max(-120, v)) / -120) * h;
        if (px) spec.lineTo(px, y);
        else spec.moveTo(px, y);
      }
      spec.stroke();
    }
    const env = this.#canvas("envelope");
    if (env) {
      const { width: w, height: h } = env.canvas;
      const voices = this.#history[this.#history.length - 1]?.length ?? 0;
      for (let v = 0; v < voices; v++) {
        env.strokeStyle = ink;
        env.globalAlpha = v === 0 ? 1 : Math.max(0.25, 0.7 - v * 0.12);
        env.lineWidth = devicePixelRatio * 1.5;
        env.beginPath();
        this.#history.forEach((frame, i) => {
          const x = (i / (HISTORY - 1)) * w;
          const y = h - (frame[v]?.level ?? 0) * (h - 4) - 2;
          if (i) env.lineTo(x, y);
          else env.moveTo(x, y);
        });
        env.stroke();
      }
      env.globalAlpha = 1;
    }
  }

  #bar(ch: 0 | 1) {
    const m = this.meter;
    const peak = m?.peak[ch] ?? 0;
    const rms = m?.rms[ch] ?? 0;
    const now = performance.now();
    if (peak >= this.#hold[ch]! || now - this.#holdAt[ch]! > 1500) {
      this.#hold[ch] = peak;
      this.#holdAt[ch] = now;
    }
    const pos = (x: number) => `${Math.max(0, Math.min(100, ((db(x) + 60) / 60) * 100))}%`;
    return html`<div class="meter-row">
      <span class="label">${ch ? "r" : "l"}</span>
      <div class="bar" role="meter" aria-label=${`${ch ? "right" : "left"} peak`} aria-valuemin="-60" aria-valuemax="0"
        aria-valuenow=${Math.max(-60, db(peak))}>
        <div class="peak" style="width: ${pos(peak)}"></div>
        <div class="rms" style="width: ${pos(rms)}"></div>
        <div class="hold" style="left: ${pos(this.#hold[ch]!)}"></div>
      </div>
      <span class="data">${fmtDb(peak)} / ${fmtDb(rms)} dB</span>
    </div>`;
  }

  render() {
    const m = this.meter;
    return html`
      <figure>
        <figcaption><span class="label">scope</span></figcaption>
        <canvas id="scope" aria-label="oscilloscope"></canvas>
      </figure>
      <figure>
        <figcaption><span class="label">spectrum</span><span class="label">20 Hz – 22 kHz, 0 to −120 dB</span></figcaption>
        <canvas id="spectrum" aria-label="spectrum"></canvas>
      </figure>
      <figure>
        <figcaption><span class="label">envelopes</span><span class="label">per voice, last 4 s</span></figcaption>
        <canvas id="envelope" aria-label="envelope levels"></canvas>
        <div class="voices">
          ${(m?.voices ?? []).map(
            (v, i) =>
              html`<span class="label">${i + 1}: ${v.note >= 0 ? noteName(v.note) : "–"} ${STAGES[v.stage] ?? v.stage}</span>`,
          )}
        </div>
      </figure>
      <figure>
        <figcaption><span class="label">meters</span><span class="label">peak / rms, dBFS</span></figcaption>
        <div class="meters">
          ${this.#bar(0)} ${this.#bar(1)}
          <span class="label">${m ? `${m.active} voice${m.active === 1 ? "" : "s"} sounding` : "audio off"}</span>
        </div>
      </figure>
    `;
  }
}

customElements.define("wb-scope", WbScope);

declare global {
  interface HTMLElementTagNameMap {
    "wb-scope": WbScope;
  }
}
