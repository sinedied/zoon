/**
 * Every screen view: redrawn when the live state changes, and on every animation frame while something moves (the
 * playhead, a fresh value's flash). Shared styles: zoon's base, the dials' colours, the drawings.
 */

import { base } from "@zoon/app/styles/shared.ts";
import { css, LitElement } from "lit";
import { type LiveStore, store } from "../../state/live.ts";

/** How long a changed value stays lit (ms). */
export const FRESH_MS = 700;

export class LiveView extends LitElement {
  store: LiveStore = store;
  /** Redraw on every frame (the playhead, flashes), not only on changes. */
  protected animated = true;
  private raf = 0;
  private last = 0;
  private readonly onChange = () => this.requestUpdate();

  override connectedCallback(): void {
    super.connectedCallback();
    this.store.addEventListener("change", this.onChange);
    if (this.animated) this.tick();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.store.removeEventListener("change", this.onChange);
    cancelAnimationFrame(this.raf);
  }

  private tick = (): void => {
    this.raf = requestAnimationFrame((t) => {
      // 30 frames a second is plenty for a playhead and a fading flash
      if (t - this.last > 32) {
        this.last = t;
        this.requestUpdate();
      }
      this.tick();
    });
  };

  /** Whether byte `index` of `track` changed in the last FRESH_MS. */
  fresh(track: number, index: number | null): boolean {
    return index !== null && this.store.age(track, index) < FRESH_MS;
  }
}

/** The drawings' and dials' styles, for any view that uses parts/draw.ts. */
export const drawStyles = css`
  .knob {
    display: block;
    width: 100%;
    height: auto;
    overflow: visible;
  }
  .knob .track {
    fill: none;
    stroke: var(--rule);
    stroke-width: 7;
    stroke-linecap: round;
  }
  .knob .value {
    fill: none;
    stroke: var(--ink);
    stroke-width: 7;
    stroke-linecap: round;
  }
  .knob .tick {
    stroke: var(--ink-3);
    stroke-width: 2;
  }
  .knob .hub {
    fill: var(--surface-2);
  }
  .knob .pointer {
    stroke: var(--ink);
    stroke-width: 5;
    stroke-linecap: round;
  }
  .knob.green .value {
    stroke: var(--green-fill);
  }
  .knob.blue .value {
    stroke: var(--blue-fill);
  }
  .knob.yellow .value {
    stroke: var(--yellow-fill);
  }
  .knob.red .value {
    stroke: var(--red-fill);
  }
  .knob.inert .track {
    stroke-dasharray: 2 9;
  }
  .curve {
    display: block;
    width: 100%;
    height: 100%;
    overflow: visible;
  }
  .curve .base {
    stroke: var(--rule);
    stroke-width: 1;
    vector-effect: non-scaling-stroke;
  }
  .curve .fill {
    fill: color-mix(in srgb, var(--led, var(--ink)) 14%, transparent);
  }
  .curve .line {
    fill: none;
    stroke: var(--led, var(--ink));
    stroke-width: 2;
    stroke-linejoin: round;
    vector-effect: non-scaling-stroke;
  }
  .curve .line.off {
    stroke: var(--ink-3);
    stroke-dasharray: 3 5;
  }
  .steps {
    display: grid;
    grid-template-columns: repeat(16, 1fr);
    gap: var(--step-gap, 6px);
  }
  .step {
    height: var(--step-h, 8px);
    border-radius: 2px;
    background: var(--key-off);
    transition: background var(--t-fast) linear;
  }
  .step.trig {
    background: var(--ink-2);
  }
  .step.past {
    opacity: 0.35;
  }
  .step.head {
    background: var(--led-white);
    box-shadow: 0 0 10px 1px rgb(255 255 255 / 0.45);
  }
  .step.held {
    background: var(--red-fill);
  }
`;

export const viewBase = [base, drawStyles];
