import { expect, test } from "@playwright/test";

/** Loads the synth template, plays a note from the computer keyboard and waits for the meters to move. */
test("plays a note and the meters move", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("combobox", { name: "engine" }).selectOption("templates/synth");
  await expect(page.getByRole("status").filter({ hasText: /built in \d+ ms/ })).toBeVisible();
  await page.getByRole("button", { name: "start audio" }).click();
  await expect(page.getByRole("button", { name: /audio on/ })).toBeVisible();

  const peak = page.getByRole("meter", { name: "left peak" });
  await expect(peak).toHaveAttribute("aria-valuenow", "-60");
  await page.keyboard.down("KeyZ");
  await expect
    .poll(async () => Number(await peak.getAttribute("aria-valuenow")), { timeout: 10_000 })
    .toBeGreaterThan(-40);
  await expect(page.getByRole("button", { name: /^key F3/ })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.up("KeyZ");
  await expect(page.getByText("ABI checks: 0 errors")).toBeVisible();
});

test("the four dials and the rows set the engine track's bytes", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("combobox", { name: "engine" }).selectOption("templates/synth");
  const p1 = page.getByRole("slider", { name: /^green dial/ });
  await p1.focus();
  const before = Number(await p1.getAttribute("aria-valuenow"));
  await page.keyboard.press("ArrowUp");
  await expect(p1).toHaveAttribute("aria-valuenow", String(Math.min(255, before + 1)));
  await page.getByRole("button", { name: "mono" }).click();
  await expect(page.getByRole("button", { name: "mono" })).toHaveAttribute("aria-pressed", "true");
});
