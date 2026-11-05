/**
 * Screenshots of the running workbench (npm run bench): node dev/bench/scripts/screenshot.ts OUT_DIR [engine-id].
 * Writes desktop.png (the whole page, a chord held), nav.png (the nav bar), opz.png (the OP-Z close up), mobile.png
 * (390 px wide), global.png (the GLOBAL section open) and presets-write.png (PRESETS in write mode, naming a new one:
 * nothing is written). Light mode. For READMEs and reviews; not part of the tests.
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "@playwright/test";

const [dir = "bench-shots", engine = "engines/supersaw"] = process.argv.slice(2);
mkdirSync(dir, { recursive: true });
const CHORD = ["KeyA", "KeyD", "KeyG", "KeyK"];

async function page(browser: Browser, width: number, height: number): Promise<Page> {
  const p = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: "light" });
  await p.goto("http://localhost:5192/");
  await p.evaluate(() => localStorage.clear());
  await p.reload();
  await p.getByRole("combobox", { name: "engine" }).selectOption(engine);
  await p.getByRole("button", { name: /^build and checks: ok/ }).waitFor({ timeout: 60_000 });
  return p;
}

async function chord(p: Page): Promise<void> {
  for (const key of CHORD) await p.keyboard.down(key);
  await p.waitForTimeout(1200);
}

const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
const desktop = await page(browser, 1366, 1000);
await chord(desktop);
await desktop.screenshot({ path: join(dir, "desktop.png"), fullPage: true });
await desktop.locator("wb-app >> header.top").screenshot({ path: join(dir, "nav.png") });
await desktop.locator("wb-opz").screenshot({ path: join(dir, "opz.png") });
for (const key of CHORD) await desktop.keyboard.up(key);
await desktop.locator("summary", { hasText: "global" }).click();
await desktop
  .locator("details")
  .nth(1)
  .screenshot({ path: join(dir, "global.png") });
await desktop.locator("summary", { hasText: "global" }).click();
await desktop.locator("summary", { hasText: "presets" }).click();
await desktop.getByRole("button", { name: "write mode" }).click();
await desktop.getByRole("button", { name: "new preset" }).click();
await desktop.getByRole("textbox", { name: "new preset name" }).fill("my wide pad");
await desktop
  .locator("details")
  .nth(0)
  .screenshot({ path: join(dir, "presets-write.png") });

const mobile = await page(browser, 390, 844);
await mobile.screenshot({ path: join(dir, "mobile.png"), fullPage: true });
await browser.close();
console.log(
  `wrote ${["desktop", "nav", "opz", "mobile", "global", "presets-write"].map((n) => join(dir, `${n}.png`)).join(", ")}`,
);
