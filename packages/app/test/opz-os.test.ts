import { afterEach, describe, expect, it } from "vitest";
import "../src/components/oz-opz.ts";
import type { OzOpz } from "../src/components/oz-opz.ts";

async function device(props: Partial<OzOpz>) {
  const el = document.createElement("oz-opz");
  Object.assign(el, { os: true, ...props });
  const events: Array<[string, unknown]> = [];
  for (const name of ["os-key", "os-latch", "os-turn"]) {
    el.addEventListener(name, (e) => events.push([name, (e as CustomEvent).detail]));
  }
  document.body.append(el);
  await el.updateComplete;
  const find = (label: string) => el.shadowRoot!.querySelector<SVGElement>(`[aria-label="${label}"]`)!;
  return { el, events, find };
}

const press = (target: Element, type: string, button = 0) =>
  target.dispatchEvent(new PointerEvent(type, { pointerId: 1, button, clientY: 100, bubbles: true, cancelable: true }));

afterEach(() => {
  document.body.replaceChildren();
});

describe("oz-opz, the emulator's mode", () => {
  it("sends every key by its OS id, the top edge's included, and a right click latches", async () => {
    const { events, find } = await device({});
    press(find("black key 3"), "pointerdown");
    window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1 }));
    press(find("project"), "pointerdown", 2);
    press(find("key C4"), "pointerdown");
    expect(events).toEqual([
      ["os-key", { id: 32, down: true }],
      ["os-key", { id: 32, down: false }],
      ["os-latch", { id: 40 }],
      ["os-key", { id: 20, down: true }],
    ]);
  });

  it("lights each key from the OS's LED buffer and draws what is held or latched", async () => {
    const lights = Array<string | null>(53).fill(null);
    lights[49] = "rgb(255, 0, 0)";
    const { find } = await device({ lights, down: [50], latched: [44] });
    expect(find("play").querySelector(".light")?.getAttribute("style")).toContain("rgb(255, 0, 0)");
    expect(find("stop").querySelector(".light")).toBeNull();
    expect(find("track").classList.contains("down")).toBe(true);
    expect(find("shift").classList.contains("latched")).toBe(true);
  });

  it("turns the encoders relatively at the lab's knob speed, with no readout", async () => {
    const { el, events, find } = await device({});
    const enc = find("blue encoder");
    const wheel = (deltaY: number) =>
      enc.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true }));
    wheel(-100);
    wheel(-10);
    wheel(-15);
    enc.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    const pointer = (type: string, x: number, y: number) =>
      enc.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: x, clientY: y, bubbles: true, button: 0 }));
    pointer("pointerdown", 100, 100);
    pointer("pointermove", 100, 90);
    pointer("pointermove", 106, 90);
    pointer("pointermove", 100, 103);
    expect(events).toEqual([
      ["os-turn", { index: 1, delta: 4 }],
      ["os-turn", { index: 1, delta: 1 }],
      ["os-turn", { index: 1, delta: -1 }],
      ["os-turn", { index: 1, delta: 10 }],
      ["os-turn", { index: 1, delta: 6 }],
      ["os-turn", { index: 1, delta: -19 }],
    ]);
    expect(el.shadowRoot!.querySelector(".value")).toBeNull();
  });

  it("shows the knobs the OS's dials are on: each value and name, a knob with no job dimmed", async () => {
    const dial = (label: string, value: number, display: string, inert = false) => ({
      label,
      value,
      display,
      bipolar: false,
      reset: 0,
      inert,
    });
    const { el, find } = await device({
      dials: [
        dial("detune", 126, "−2"),
        dial("mix", 64, "25 %"),
        dial("filter", 255, "lp 1.25 kHz"),
        dial("reso", 0, "", true),
      ],
    });
    const texts = [...el.shadowRoot!.querySelectorAll(".enc text")].map((t) => t.textContent);
    expect(texts).toEqual(["−2", "detune", "25 %", "mix", "lp 1.25 kHz", "filter", "reso"]);
    expect(find("green encoder: detune").getAttribute("aria-valuetext")).toBe("−2");
    expect(find("red encoder: reso").querySelector(".print.dim")).not.toBeNull();
  });
});
