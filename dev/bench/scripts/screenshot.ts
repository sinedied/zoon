/**
 * Screenshot of the running workbench (npm run bench) with a chord held: node dev/bench/scripts/screenshot.ts OUT.png
 * [engine-id]. Light mode, desktop size. For READMEs and reviews; not part of the tests.
 */

import { chromium } from "@playwright/test";

const [out = "bench.png", engine = "templates/synth"] = process.argv.slice(2);
const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
const page = await browser.newPage({ viewport: { width: 1360, height: 1000 }, colorScheme: "light" });
await page.goto("http://localhost:5192/");
await page.getByRole("combobox", { name: "engine" }).selectOption(engine);
await page
  .getByRole("status")
  .filter({ hasText: /built in \d+ ms/ })
  .waitFor({ timeout: 60_000 });
await page.getByRole("button", { name: "start audio" }).click();
await page.getByRole("button", { name: /audio on/ }).waitFor();
for (const key of ["KeyZ", "KeyC", "KeyB", "KeyQ"]) await page.keyboard.down(key);
await page.waitForTimeout(1500);
await page.screenshot({ path: out, fullPage: true });
await browser.close();
console.log(`wrote ${out}`);
