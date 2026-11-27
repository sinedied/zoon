import { StoreController } from "@zoon/app/state/store.ts";
import { base } from "@zoon/app/styles/shared.ts";
import { css, html, LitElement } from "lit";
import type { Meter } from "../audio/messages.ts";
import { bench } from "../bench.ts";
import { noteName } from "../model/keys.ts";
import { followPeak, formatScopeGain, scopeGain } from "../model/scope.ts";
import { store, VIEWERS, type Viewer } from "../state.ts";

const HISTORY = 240; // envelope view: meter messages kept (~4 s)
const STAGES = ["idle", "attack", "decay", "sustain", "release", "fade", "fade", "hold"];
const VIEWER_NAMES: Record<Viewer, string> = {
  scope: "scope",
  spectrum: "spectrum",
  envelopes: "env",
  meters: "meters",
};

function db(x: number): number {
  return x > 0 ? 20 * Math.log10(x) : Number.NEGATIVE_INFINITY;
}

function fmtDb(x: number): string {
  const d = db(x);
  return Number.isFinite(d) ? `${d.toFixed(1)}` : "−∞";
}

/** Loudness in LUFS: −∞ for silence, – before anything was measured. */
const fmtLufs = (x: number | null, none = "−∞") => (x === null ? none : x.toFixed(1));

/** A peak this close to full scale clipped (Q31's largest sample is −0.0000000004 dBFS). */
const CLIP = 10 ** (-0.1 / 20);

/**
 * What the engine does: oscilloscope and spectrum (an AnalyserNode after the worklet), peak and RMS meters per
 * channel in dBFS (from the worklet, exact Q31 values) with their details (peak max, RMS and loudness since a
 * reset), and the envelope of every voice of the track over time.
 * In that order: scope (normalized: model/scope.ts), spectrum, envelopes, meters; a line of toggles above them shows or hides each (a hidden one
 * isn't drawn) and docks the output at the bottom of the window, where it is `compact`: one row, its viewers
 * `--dock-view-h` high (the page's: a share of the window's height).
 */
export class WbScope extends LitElement {
  static properties = { meter: { state: true }, compact: { type: Boolean, reflect: true } };
  declare meter: Meter | null;
  /** Docked: short canvases, captions inside them, no voice list. */
  declare compact: boolean;

  #state = new StoreController(this, store);

  #frame = 0;
  #off: (() => void) | null = null;
  #history: Array<Meter["voices"]> = [];
  #hold = [0, 0];
  #holdAt = [0, 0];
  #time = new Float32Array(4096);
  /** The scope's followed peak (its automatic gain), and when it was last drawn (ms). */
  #level = 0;
  #drawnAt = 0;
  #freq = new Float32Array(2048);

  static styles = [
    base,
    css`
      :host {
        display: grid;
        gap: var(--s3);
      }
      .tools {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s1);
      }
      .chip {
        box-sizing: border-box;
        height: 24px;
        min-height: 24px;
        padding: 0 var(--s2);
        border-radius: var(--radius-round);
        font-stretch: 75%;
        font-weight: 600;
        font-size: var(--text-xs);
        letter-spacing: 0.04em;
        color: var(--ink-3);
      }
      .chip[aria-pressed="true"] {
        background: var(--ink);
        border-color: var(--ink);
        color: var(--bg);
      }
      .tools .dock {
        margin-left: auto;
        gap: var(--s1);
        color: var(--ink-2);
      }
      .dock svg {
        width: 12px;
        height: 12px;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.5;
        stroke-linecap: round;
        stroke-linejoin: round;
      }
      .views {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
        gap: var(--s4);
      }
      .none {
        color: var(--ink-3);
        font-size: var(--text-xs);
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
      /* docked: one short row, the captions inside the canvases */
      :host([compact]) {
        gap: var(--s2);
      }
      /* one row at any width: a phone's dock stays short */
      :host([compact]) .views {
        grid-template-columns: none;
        grid-auto-flow: column;
        grid-auto-columns: minmax(0, 1fr);
        gap: var(--s3);
      }
      :host([compact]) figure {
        position: relative;
        border-top: 0;
        padding: 0;
      }
      :host([compact]) figcaption {
        position: absolute;
        inset: 2px 4px auto;
        pointer-events: none;
      }
      :host([compact]) figcaption .label + .label:not(.gain) {
        display: none;
      }
      :host([compact]) canvas {
        height: var(--dock-view-h, 64px);
        border-radius: 3px;
        background: var(--surface-2);
      }
      :host([compact]) .voices,
      :host([compact]) .metering figcaption,
      :host([compact]) .meters > .label {
        display: none;
      }
      :host([compact]) .meter-row {
        grid-template-columns: 8px minmax(16px, 1fr) auto;
        gap: var(--s1);
      }
      .metering {
        container-type: inline-size;
      }
      /* a narrow dock (a phone's): the peak alone, no details */
      @container (max-width: 200px) {
        .rms-db {
          display: none;
        }
      }
      @container (max-width: 219px) {
        .details {
          display: none;
        }
      }
      /* the details: peak max, rms and loudness since reset, the reset button beside them */
      .details {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: center;
        gap: var(--s2);
        padding-top: var(--s1);
        border-top: 1px solid var(--rule);
      }
      .details dl {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        align-items: baseline;
        gap: 2px var(--s3);
        margin: 0;
      }
      .details dd {
        margin: 0;
        font-size: 0.75rem;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .details dd .label {
        margin-right: 4px;
      }
      .details dd > span + span {
        margin-left: var(--s2);
      }
      .details .clip {
        color: var(--red);
      }
      .details .chip {
        box-sizing: border-box;
        height: 24px;
        min-height: 24px;
        padding: 0 var(--s2);
        border-radius: var(--radius-round);
        font-stretch: 75%;
        font-weight: 600;
        font-size: var(--text-xs);
        letter-spacing: 0.04em;
        color: var(--ink-2);
      }
      :host([compact]) .meters {
        height: var(--dock-view-h, 64px);
        align-content: center;
        gap: var(--s2);
        overflow: hidden;
      }
      :host([compact]) .bar .hold {
        width: 1.5px;
      }
      :host([compact]) .meter-row .bar {
        height: 12px;
      }
    `,
  ];

  constructor() {
    super();
    this.meter = null;
    this.compact = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.#off = bench.onMeter((m) => {
      this.#history.push(m.voices);
      if (this.#history.length > HISTORY) this.#history.shift();
      this.meter = m;
    });
    const loop = (now: number) => {
      this.#draw(now);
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

  #draw(now: number): void {
    const dt = this.#drawnAt ? now - this.#drawnAt : 0;
    this.#drawnAt = now;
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
      let peak = 0;
      for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(t[start + i] ?? 0));
      this.#level = followPeak(this.#level, peak, dt);
      const gain = scopeGain(this.#level);
      const readout = this.renderRoot.querySelector("#scope-gain");
      const text = peak > 0 ? formatScopeGain(gain) : "";
      if (readout && readout.textContent !== text) readout.textContent = text;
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
        const v = Math.max(-1, Math.min(1, (t[start + i] ?? 0) * gain));
        const y = h / 2 - v * (h / 2) * 0.95;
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

  #meterBar(ch: 0 | 1) {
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
      <span class="data">${fmtDb(peak)}<span class="rms-db"> / ${fmtDb(rms)}</span> dB</span>
    </div>`;
  }

  /**
   * Under the bars: the highest sample and the RMS since reset (dBFS), the loudness (LUFS: momentary, short-term,
   * integrated since reset; audio/levels.ts), and the button that starts them over.
   */
  #details() {
    const v = this.meter?.levels;
    const peak = Math.max(v?.peakMax[0] ?? 0, v?.peakMax[1] ?? 0);
    return html`<div class="details">
      <dl>
        <dt class="label">peak max</dt>
        <dd
          class="data ${peak >= CLIP ? "clip" : ""}"
          data-level="peak-max"
          title=${`the highest sample since reset: l ${fmtDb(v?.peakMax[0] ?? 0)}, r ${fmtDb(v?.peakMax[1] ?? 0)} dBFS${peak >= CLIP ? " (clipped)" : ""}`}
        >
          ${fmtDb(peak)} dBFS
        </dd>
        <dt class="label">rms</dt>
        <dd class="data" data-level="rms" title="since reset, both channels, silence (100 ms below −70 dBFS) left out">
          ${fmtDb(v?.rms ?? 0)} dBFS
        </dd>
        <dt class="label">lufs</dt>
        <dd class="data">
          <span title="momentary: the last 400 ms" data-level="momentary"
            ><span class="label">m</span>${fmtLufs(v?.momentary ?? null)}</span
          ><span title="short-term: the last 3 s" data-level="short-term"
            ><span class="label">s</span>${fmtLufs(v?.shortTerm ?? null)}</span
          ><span title="integrated since reset, gated as EBU R128 (−70 LUFS, then −10 LU)" data-level="integrated"
            ><span class="label">i</span>${fmtLufs(v?.integrated ?? null, "–")}</span
          >
        </dd>
      </dl>
      <button
        class="btn chip"
        title="start the peak max, rms and integrated loudness over"
        @click=${() => bench.resetLevels()}
      >
        reset
      </button>
    </div>`;
  }

  /** The viewers' toggles and the dock's. */
  #tools() {
    const { docked, viewers } = this.#state.value.output;
    return html`<div class="tools" role="toolbar" aria-label="output viewers">
      ${VIEWERS.map(
        (v) => html`<button
          class="btn chip"
          aria-pressed=${viewers[v] ? "true" : "false"}
          title=${`${viewers[v] ? "hide" : "show"} the ${v}`}
          aria-label=${v}
          @click=${() => bench.setOutput({ viewers: { [v]: !viewers[v] } })}
        >
          ${VIEWER_NAMES[v]}
        </button>`,
      )}
      <button
        class="btn chip dock"
        title=${docked ? "back into the page, as a section" : "dock at the bottom of the window, always in view"}
        @click=${() => bench.setOutput({ docked: !docked })}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true"><rect x="1.5" y="1.5" width="9" height="9" rx="1.5" /><path d="M1.5 7.5h9" /></svg>
        ${docked ? "undock" : "dock"}
      </button>
    </div>`;
  }

  render() {
    const m = this.meter;
    const on = this.#state.value.output.viewers;
    return html`
      ${this.#tools()}
      <div class="views">
        ${
          on.scope
            ? html`<figure>
                <figcaption>
                  <span class="label">scope</span>
                  <span
                    class="label gain"
                    id="scope-gain"
                    title="drawn this much louder: the scope follows the signal's peak (never smaller, at most +40 dB); the meters stay absolute"
                  ></span>
                </figcaption>
                <canvas id="scope" aria-label="oscilloscope"></canvas>
              </figure>`
            : ""
        }
        ${
          on.spectrum
            ? html`<figure>
                <figcaption><span class="label">spectrum</span><span class="label">20 Hz – 22 kHz, 0 to −120 dB</span></figcaption>
                <canvas id="spectrum" aria-label="spectrum"></canvas>
              </figure>`
            : ""
        }
        ${
          on.envelopes
            ? html`<figure>
                <figcaption><span class="label">envelopes</span><span class="label">per voice, last 4 s</span></figcaption>
                <canvas id="envelope" aria-label="envelope levels"></canvas>
                <div class="voices">
                  ${(m?.voices ?? []).map(
                    (v, i) =>
                      html`<span class="label">${i + 1}: ${v.note >= 0 ? noteName(v.note) : "–"} ${STAGES[v.stage] ?? v.stage}</span>`,
                  )}
                </div>
              </figure>`
            : ""
        }
        ${
          on.meters
            ? html`<figure class="metering">
                <figcaption><span class="label">meters</span><span class="label">peak / rms, dBFS</span></figcaption>
                <div class="meters">
                  ${this.#meterBar(0)} ${this.#meterBar(1)} ${this.#details()}
                  <span class="label">${m ? `${m.active} voice${m.active === 1 ? "" : "s"} sounding` : "audio off"}</span>
                </div>
              </figure>`
            : ""
        }
        ${VIEWERS.some((v) => on[v]) ? "" : html`<p class="none">every viewer is hidden: turn one on above</p>`}
      </div>
    `;
  }
}

customElements.define("wb-scope", WbScope);

declare global {
  interface HTMLElementTagNameMap {
    "wb-scope": WbScope;
  }
}
