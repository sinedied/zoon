import {
  dragKnob,
  type KnobRange,
  keyKnob,
  snapKnob,
  WHEEL_LATCH_MS,
  wheelSteps,
  wheelTurnsKnob,
} from "@zoon/core/play/dial.ts";

/** When the page (or anything in it) last scrolled: a wheel passing over a knob then keeps scrolling it. */
let pageScrolledAt = Number.NEGATIVE_INFINITY;
let watchingScroll = false;

function watchScroll(): void {
  if (watchingScroll || typeof window === "undefined") return;
  watchingScroll = true;
  window.addEventListener(
    "scroll",
    () => {
      pageScrolledAt = performance.now();
    },
    { capture: true, passive: true },
  );
}

/** Two taps make a double tap within 350 ms and 24 px of each other. */
export function isDoubleTap(ms: number, dx: number, dy: number): boolean {
  return ms < 350 && Math.hypot(dx, dy) < 24;
}

/** What a gesture turns: the knob's current value, its range, its reset value, whether it springs back. */
export interface KnobTarget {
  value: number;
  range: KnobRange;
  reset: number;
  spring?: boolean;
}

/**
 * Pointer, wheel and keyboard handling of one knob, shared by the page's knobs and the OP-Z's encoders: drag up or
 * right to turn (Shift for fine), the wheel, arrows / Page Up / Page Down / Home / End when focused (never letters:
 * they play notes), double click (or tap) for the reset value. The wheel turns a knob only when the page isn't scrolling under
 * it (scroll latching: `wheelTurnsKnob`). A spring knob (pitch bend) returns to its reset value when released. Bind
 * the handlers to the knob's element; `set` receives every new value.
 */
export class KnobGesture {
  #drag: { id: number; x: number; y: number; start: number } | null = null;
  #wheel = 0;
  /** Until when the wheel stays on this knob (ms, performance.now()). */
  #wheelUntil = 0;
  #springTimer: ReturnType<typeof setTimeout> | undefined;
  /** The last touch or pen tap (a double tap resets: touch screens fire no dblclick). */
  #tap = { at: Number.NEGATIVE_INFINITY, x: 0, y: 0 };
  readonly target: () => KnobTarget;
  readonly set: (value: number) => void;

  constructor(target: () => KnobTarget, set: (value: number) => void) {
    this.target = target;
    this.set = set;
    watchScroll();
  }

  #emit(v: number): void {
    const t = this.target();
    const value = snapKnob(t.range, v);
    if (value !== t.value) this.set(value);
  }

  #springBack(): void {
    const t = this.target();
    if (t.spring) this.#emit(t.reset);
  }

  down = (e: PointerEvent): void => {
    if (e.button > 0) return;
    const el = e.currentTarget as Element & { focus?: () => void };
    el.setPointerCapture?.(e.pointerId);
    el.focus?.();
    e.preventDefault();
    this.#drag = { id: e.pointerId, x: e.clientX, y: e.clientY, start: this.target().value };
    if (e.pointerType === "mouse") return;
    const now = performance.now();
    const t = this.#tap;
    if (isDoubleTap(now - t.at, e.clientX - t.x, e.clientY - t.y)) {
      this.#tap = { at: Number.NEGATIVE_INFINITY, x: 0, y: 0 };
      this.dblclick();
      /* a drag after the double tap turns from the reset value */
      this.#drag.start = snapKnob(this.target().range, this.target().reset);
    } else this.#tap = { at: now, x: e.clientX, y: e.clientY };
  };

  move = (e: PointerEvent): void => {
    const d = this.#drag;
    if (!d || d.id !== e.pointerId) return;
    this.#emit(dragKnob(this.target().range, d.start, e.clientX - d.x, e.clientY - d.y, e.shiftKey));
  };

  up = (e: PointerEvent): void => {
    if (this.#drag?.id !== e.pointerId) return;
    this.#drag = null;
    this.#springBack();
  };

  wheel = (e: WheelEvent): void => {
    const now = performance.now();
    if (!wheelTurnsKnob(now, this.#wheelUntil, pageScrolledAt)) return;
    this.#wheelUntil = now + WHEEL_LATCH_MS;
    e.preventDefault();
    const t = this.target();
    const { steps, acc } = wheelSteps(t.range, this.#wheel, e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY, e.shiftKey);
    this.#wheel = acc;
    if (steps) this.#emit(t.value + steps * t.range.step);
    if (t.spring) {
      clearTimeout(this.#springTimer);
      this.#springTimer = setTimeout(() => this.#springBack(), 250);
    }
  };

  keydown = (e: KeyboardEvent): void => {
    const t = this.target();
    const v = keyKnob(t.range, t.value, e.key, e.shiftKey);
    if (v === null) return;
    e.preventDefault();
    e.stopPropagation();
    this.#emit(v);
  };

  keyup = (e: KeyboardEvent): void => {
    if (keyKnob(this.target().range, 0, e.key, false) !== null) this.#springBack();
  };

  dblclick = (): void => {
    this.#emit(this.target().reset);
  };

  /** Focus leaving a spring knob lets it go. */
  blur = (): void => {
    this.#drag = null;
    this.#springBack();
  };
}
