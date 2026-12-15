/**
 * Every screen view: redrawn when the live state changes, and on every animation frame while something moves (the
 * playhead, a fresh value's flash, the LFO's preview). Shared styles: zoon's base.
 */

import { base } from "@zoon/app/styles/shared.ts";
import { LitElement } from "lit";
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

export const viewBase = [base];
