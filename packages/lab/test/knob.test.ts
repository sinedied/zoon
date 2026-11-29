import { afterEach, describe, expect, it } from "vitest";
import "../src/components/lab-knob.ts";
import { WHEEL_LATCH_MS, wheelTurnsKnob } from "@zoon/core/play/dial.ts";
import type { LabKnob } from "../src/components/lab-knob.ts";

async function knob(props: Partial<LabKnob>): Promise<{ el: LabKnob; dial: HTMLElement; changes: number[] }> {
  const el = document.createElement("lab-knob");
  Object.assign(el, props);
  const changes: number[] = [];
  el.addEventListener("change", (e) => changes.push((e as CustomEvent<number>).detail));
  document.body.append(el);
  await el.updateComplete;
  const dial = el.shadowRoot!.querySelector<HTMLElement>("[role=slider]")!;
  return { el, dial, changes };
}

const key = (dial: HTMLElement, type: "keydown" | "keyup", k: string) =>
  dial.dispatchEvent(new KeyboardEvent(type, { key: k, bubbles: true, composed: true }));

const pointer = (dial: HTMLElement, type: string, x: number, y: number) =>
  dial.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: x, clientY: y, bubbles: true }));

afterEach(() => {
  document.body.replaceChildren();
});

describe("lab-knob", () => {
  it("steps through named options and reads the option's name", async () => {
    const { el, dial, changes } = await knob({ options: ["sine", "triangle", "square"], value: 0, label: "shape" });
    expect(dial.getAttribute("aria-valuetext")).toBe("sine");
    expect(dial.getAttribute("aria-valuemax")).toBe("2");
    key(dial, "keydown", "ArrowUp");
    key(dial, "keydown", "ArrowUp");
    key(dial, "keydown", "ArrowUp");
    expect(changes).toEqual([1, 2]);
    await el.updateComplete;
    expect(dial.getAttribute("aria-valuetext")).toBe("square");
    expect(el.shadowRoot!.querySelector(".value")!.textContent).toBe("square");
    key(dial, "keydown", "Home");
    expect(changes.at(-1)).toBe(0);
    expect(el.shadowRoot!.querySelectorAll(".tick")).toHaveLength(3);
  });

  it("ignores letters, so they reach the keyboard player", async () => {
    const { dial, changes } = await knob({ value: 10 });
    const e = new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true });
    dial.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    expect(changes).toEqual([]);
  });

  it("springs back to its centre when released (pitch bend)", async () => {
    const { dial, changes } = await knob({ min: -200, max: 200, value: 0, reset: 0, spring: true, label: "bend" });
    pointer(dial, "pointerdown", 0, 100);
    pointer(dial, "pointermove", 0, 60);
    expect(changes.at(-1)).toBeGreaterThan(0);
    pointer(dial, "pointerup", 0, 60);
    expect(changes.at(-1)).toBe(0);
    key(dial, "keydown", "ArrowDown");
    expect(changes.at(-1)).toBe(-1);
    key(dial, "keyup", "ArrowDown");
    expect(changes.at(-1)).toBe(0);
  });

  it("stays where it is released without spring, and double click resets it", async () => {
    const { dial, changes } = await knob({ value: 100, reset: 128 });
    pointer(dial, "pointerdown", 0, 100);
    pointer(dial, "pointermove", 0, 80);
    pointer(dial, "pointerup", 0, 80);
    expect(changes).toEqual([120]);
    dial.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(changes.at(-1)).toBe(128);
  });

  it("snaps a stepped range (tweaks) and shows what the page formats", async () => {
    const { el, dial, changes } = await knob({ min: 10, max: 600, step: 10, value: 200, display: "200 cents" });
    expect(el.shadowRoot!.querySelector(".value")!.textContent).toBe("200 cents");
    key(dial, "keydown", "ArrowUp");
    expect(changes).toEqual([210]);
  });
});

describe("the wheel over a knob", () => {
  const wheel = (dial: HTMLElement, deltaY: number) => {
    const e = new WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true });
    dial.dispatchEvent(e);
    return e.defaultPrevented;
  };

  it("turns the knob, or scrolls the page on while the page is scrolling (scroll latching)", () => {
    expect(wheelTurnsKnob(1000, 0, Number.NEGATIVE_INFINITY)).toBe(true);
    // the page scrolled 100 ms ago: the wheel passes over the knob
    expect(wheelTurnsKnob(1000, 0, 900)).toBe(false);
    expect(wheelTurnsKnob(1000, 0, 1000 - WHEEL_LATCH_MS)).toBe(true);
    // a knob the wheel is turning keeps it, the page scrolling or not
    expect(wheelTurnsKnob(1000, 1200, 990)).toBe(true);
  });

  // in this order: the page's last scroll is shared by every knob
  it("turns a knob when the page isn't scrolling, and keeps it while it turns", async () => {
    const { dial, changes } = await knob({ value: 100 });
    expect(wheel(dial, -100)).toBe(true);
    expect(changes).toEqual([104]);
    window.dispatchEvent(new Event("scroll"));
    expect(wheel(dial, -100)).toBe(true);
    expect(changes).toHaveLength(2);
  });

  it("lets the page scroll on when the wheel arrives over a knob mid-scroll", async () => {
    const { dial, changes } = await knob({ value: 100 });
    window.dispatchEvent(new Event("scroll"));
    expect(wheel(dial, -100)).toBe(false);
    expect(changes).toEqual([]);
  });
});
