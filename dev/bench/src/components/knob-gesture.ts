import { dragKnob, type KnobRange, keyKnob, snapKnob, wheelSteps } from "../model/dial.ts";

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
 * they play notes), double click for the reset value. A spring knob (pitch bend) returns to its reset value when
 * released. Bind the handlers to the knob's element; `set` receives every new value.
 */
export class KnobGesture {
  #drag: { id: number; x: number; y: number; start: number } | null = null;
  #wheel = 0;
  #springTimer: ReturnType<typeof setTimeout> | undefined;
  readonly target: () => KnobTarget;
  readonly set: (value: number) => void;

  constructor(target: () => KnobTarget, set: (value: number) => void) {
    this.target = target;
    this.set = set;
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
