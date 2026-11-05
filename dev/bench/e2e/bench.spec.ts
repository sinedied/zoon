import { expect, type Page, test } from "@playwright/test";

async function open(page: Page, engine = "templates/synth"): Promise<void> {
  await page.goto("/");
  await page.getByRole("combobox", { name: "engine" }).selectOption(engine);
  await expect(page.getByRole("status").filter({ hasText: /built in \d+ ms/ })).toBeVisible();
}

/** Loads the synth template, plays a note from the computer keyboard and waits for the meters to move. */
test("plays a note and the meters move", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "start audio" }).click();
  await expect(page.getByRole("button", { name: /audio on/ })).toBeVisible();

  const peak = page.getByRole("meter", { name: "left peak" });
  await expect(peak).toHaveAttribute("aria-valuenow", "-60");
  await page.keyboard.down("KeyA");
  await expect
    .poll(async () => Number(await peak.getAttribute("aria-valuenow")), { timeout: 10_000 })
    .toBeGreaterThan(-40);
  await expect(page.getByRole("button", { name: /^key F3/ })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.up("KeyA");
  await expect(page.getByRole("button", { name: /^key F3/ })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByText("ABI checks: 0 errors")).toBeVisible();
});

test("the keys play whatever has the focus: a knob, the engine picker", async ({ page }) => {
  await open(page);
  const attack = page.getByRole("slider", { name: "attack", exact: true });
  await attack.focus();
  const before = await attack.getAttribute("aria-valuenow");
  await page.keyboard.down("KeyA");
  await expect(page.getByRole("button", { name: /^key F3/ })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.up("KeyA");
  await expect(attack).toHaveAttribute("aria-valuenow", before!);
  await expect(attack).toBeFocused();
  // the knob still turns with its own keys
  await page.keyboard.press("ArrowUp");
  await expect(attack).toHaveAttribute("aria-valuenow", String(Math.min(255, Number(before) + 1)));

  const picker = page.getByRole("combobox", { name: "engine" });
  await picker.focus();
  await page.keyboard.down("KeyS");
  await expect(page.getByRole("button", { name: /^key G3/ })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.up("KeyS");
  await expect(picker).toHaveValue("templates/synth");
});

test("A plays F, the black keys sit on W E R · Y U, Z and X change the octave", async ({ page }) => {
  await open(page);
  const pressed = (name: string) => page.getByRole("button", { name: new RegExp(`^key ${name}$`) });
  for (const [code, note] of [
    ["KeyA", "F3"],
    ["KeyW", "F#3"],
    ["KeyG", "C4"],
    ["KeyY", "C#4"],
    ["Quote", "B4"],
  ] as const) {
    await page.keyboard.down(code);
    await expect(pressed(note)).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.up(code);
  }
  await page.keyboard.press("KeyX");
  await page.keyboard.down("KeyA");
  await expect(pressed("F4")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.up("KeyA");
  await page.keyboard.press("KeyZ");
  await page.keyboard.press("KeyZ");
  await page.keyboard.down("KeyA");
  await expect(pressed("F2")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.up("KeyA");
  await expect(page.getByRole("button", { name: /^octave down \(octave -1\)/ })).toBeVisible();
});

test("the encoders and the knobs set the engine track's bytes", async ({ page }) => {
  await open(page);
  const p1 = page.getByRole("slider", { name: /^green encoder/ });
  await p1.focus();
  const before = Number(await p1.getAttribute("aria-valuenow"));
  await page.keyboard.press("ArrowUp");
  await expect(p1).toHaveAttribute("aria-valuenow", String(Math.min(255, before + 1)));

  await page.locator("summary", { hasText: "global" }).click();
  const style = page.getByRole("slider", { name: "note style" });
  await style.focus();
  await page.keyboard.press("Home");
  await expect(style).toHaveAttribute("aria-valuetext", "poly");
  await page.keyboard.press("ArrowUp");
  await expect(style).toHaveAttribute("aria-valuetext", "mono");
  const shape = page.getByRole("slider", { name: "shape", exact: true });
  await shape.focus();
  await page.keyboard.press("End");
  await expect(shape).toHaveAttribute("aria-valuetext", "one-shot");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("keeps the encoders in view, never scrolls sideways, and stacks everything in one column", async ({ page }) => {
    await open(page);
    for (const colour of ["green", "blue", "yellow", "red"]) {
      const box = (await page.getByRole("slider", { name: new RegExp(`^${colour} encoder`) }).boundingBox())!;
      expect(box.x, colour).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, colour).toBeLessThanOrEqual(390);
    }
    const attack = (await page.getByRole("slider", { name: "attack", exact: true }).boundingBox())!;
    expect(attack.x).toBeGreaterThanOrEqual(0);
    const engine = (await page.getByRole("region", { name: "engine" }).boundingBox())!;
    const tweaks = (await page.getByRole("region", { name: "tweaks" }).boundingBox())!;
    expect(tweaks.y).toBeGreaterThanOrEqual(engine.y + engine.height - 1);

    await page.locator("summary", { hasText: "global" }).click();
    const boxes = [];
    for (const name of ["play", "tempo and mixer", "fx 1 · delay", "fx 2 · reverb", "master"]) {
      boxes.push((await page.getByRole("region", { name, exact: true }).boundingBox())!);
    }
    for (let i = 1; i < boxes.length; i++) {
      expect(boxes[i]!.x).toBeCloseTo(boxes[0]!.x, 0);
      expect(boxes[i]!.y).toBeGreaterThan(boxes[i - 1]!.y + boxes[i - 1]!.height - 1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});
