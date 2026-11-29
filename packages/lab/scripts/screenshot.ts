/**
 * Screenshots of the running workbench (npm run bench): node packages/lab/scripts/screenshot.ts OUT_DIR [engine-id].
 * Light: desktop.png (the whole page, a chord held), nav.png (the nav bar), opz.png (the OP-Z close up), global.png
 * (GLOBAL open), arp-page.png (the arp track's page under the OP-Z, a key held), mobile.png (390 px wide) and
 * mobile-burger.png (its nav menu open). Dark: snapshots-menu.png (three kept in this browser, a row hovered),
 * presets.png (a preset loaded), presets-write.png (write mode, naming a new one), presets-after-save.png (a preset
 * written: write mode is off again; into a temporary copy of the engine, removed after) and menu-phone.png (the
 * phone's engine menu), fx-section.png (FX open, FX2 on chorus), fx-mode.png (rebound under test, the whole page),
 * fx-mode-top.png (its header and FX block), fx-mode-loop.png (its loop playing) and output-dock.png (the output docked at
 * the bottom of the window). The engine's own files are never written. For READMEs and reviews; not part
 * of the tests.
 */

import { cpSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { type Browser, chromium, type Page } from "@playwright/test";

const [dir = "bench-shots", engine = "engines/supasaw"] = process.argv.slice(2);
mkdirSync(dir, { recursive: true });
const CHORD = ["KeyA", "KeyD", "KeyG", "KeyK"];

async function page(browser: Browser, width: number, height: number): Promise<Page> {
  const p = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: "light" });
  await p.goto("http://localhost:5192/");
  await p.evaluate(() => localStorage.clear());
  await p.reload();
  const menu = p.getByRole("button", { name: "menu" });
  if (await menu.isVisible()) {
    await menu.click();
    await p.locator(`[role="option"][data-id="${engine}"]`).click();
  } else {
    await p.getByRole("combobox", { name: "engine" }).selectOption(engine);
  }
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

const arp = await page(browser, 1366, 1000);
await arp.locator("summary", { hasText: "global" }).click();
await arp.getByRole("slider", { name: "track" }).focus();
await arp.keyboard.press("Home");
await arp.keyboard.press("ArrowUp");
await arp.keyboard.press("ArrowUp");
await arp.locator("summary", { hasText: "global" }).click();
await arp.locator("body").click({ position: { x: 2, y: 2 } });
await arp.keyboard.down("KeyA");
await arp.waitForTimeout(700);
const device = (await arp.locator("wb-opz").boundingBox())!;
const rows = (await arp.locator("wb-rows").boundingBox())!;
await arp.screenshot({
  path: join(dir, "arp-page.png"),
  fullPage: true,
  clip: { x: device.x - 16, y: device.y - 16, width: device.width + 32, height: rows.y + rows.height - device.y + 32 },
});
await arp.keyboard.up("KeyA");

const dark = await browser.newPage({
  viewport: { width: 1366, height: 900 },
  deviceScaleFactor: 2,
  colorScheme: "dark",
});
await dark.goto("http://localhost:5192/");
await dark.getByRole("combobox", { name: "engine" }).selectOption(engine);
await dark.getByRole("button", { name: /^build and checks: ok/ }).waitFor({ timeout: 60_000 });
for (const name of ["bright", "wide pad", "gentler"]) {
  await dark.getByRole("button", { name: /^snapshots/ }).click();
  await dark.getByRole("button", { name: "new snapshot" }).click();
  await dark.getByRole("textbox", { name: "snapshot name" }).fill(name);
  await dark.getByRole("textbox", { name: "snapshot name" }).press("Enter");
}
await dark.getByRole("button", { name: /^snapshots/ }).click();
await dark.locator("#snapshots li", { hasText: "wide pad" }).hover();
await dark.waitForTimeout(200);
const tweaks = (await dark.locator("wb-tweaks").boundingBox())!;
await dark.screenshot({
  path: join(dir, "snapshots-menu.png"),
  fullPage: true,
  clip: { x: tweaks.x - 16, y: tweaks.y + tweaks.height - 60, width: Math.min(tweaks.width + 32, 640), height: 300 },
});
await dark.keyboard.press("Escape");
await dark.evaluate(() => localStorage.clear());

await dark.locator("summary", { hasText: "presets" }).click();
await dark.getByRole("button", { name: /^load preset 1 / }).click();
await dark.mouse.move(0, 0);
await dark.waitForTimeout(300);
const presets = dark.locator("details").nth(0);
await presets.screenshot({ path: join(dir, "presets.png") });
await dark.getByRole("button", { name: "write mode" }).click();
await dark.getByRole("button", { name: "new preset" }).click();
await dark.getByRole("textbox", { name: "new preset name" }).fill("new lead");
await dark.mouse.move(0, 0);
await dark.waitForTimeout(300);
await presets.screenshot({ path: join(dir, "presets-write.png") });
await dark.getByRole("textbox", { name: "new preset name" }).press("Escape");
await dark.getByRole("button", { name: "write mode" }).click();

// a real save turns write mode off: done on a temporary copy of the engine, removed after
const ROOT = resolve(import.meta.dirname, "../../..");
const copy = `engines/zz-shot-${process.pid}`;
cpSync(join(ROOT, engine), join(ROOT, copy), { recursive: true, filter: (f) => !/[/\\](build|dist)([/\\]|$)/.test(f) });
try {
  await dark.reload();
  await dark.getByRole("combobox", { name: "engine" }).selectOption(copy);
  await dark.getByRole("button", { name: /^build and checks: ok/ }).waitFor({ timeout: 60_000 });
  await dark.getByRole("button", { name: "write mode" }).click();
  await dark.getByRole("button", { name: /^write over preset 1 / }).click();
  await dark.getByRole("status").waitFor();
  await dark.mouse.move(0, 0);
  await dark.waitForTimeout(300);
  await dark
    .locator("details")
    .nth(0)
    .screenshot({ path: join(dir, "presets-after-save.png") });
} finally {
  rmSync(join(ROOT, copy), { recursive: true, force: true });
}
await dark.close();

const phone = await browser.newPage({
  viewport: { width: 390, height: 600 },
  deviceScaleFactor: 2,
  colorScheme: "dark",
});
await phone.goto("http://localhost:5192/");
await phone.getByRole("button", { name: /^build and checks/ }).waitFor({ timeout: 60_000 });
await phone.getByRole("button", { name: "menu" }).click();
await phone.waitForTimeout(200);
await phone.screenshot({ path: join(dir, "menu-phone.png"), clip: { x: 0, y: 0, width: 390, height: 300 } });
await phone.close();

const mobile = await page(browser, 390, 844);
await mobile.screenshot({ path: join(dir, "mobile.png"), fullPage: true });
await mobile.getByRole("button", { name: "menu" }).click();
await mobile.waitForTimeout(200);
await mobile.screenshot({ path: join(dir, "mobile-burger.png") });
/* the send effects, and an effect under test (dark) */
const fx = await browser.newPage({
  viewport: { width: 1366, height: 1000 },
  deviceScaleFactor: 2,
  colorScheme: "dark",
});
await fx.goto("http://localhost:5192/");
await fx.evaluate(() => localStorage.clear());
await fx.reload();
const ready = /^build and checks: (ok|[0-9])/;
await fx.getByRole("button", { name: ready }).waitFor({ timeout: 60_000 });
await fx.getByRole("combobox", { name: "engine" }).selectOption(engine);
await fx.getByRole("button", { name: ready }).waitFor({ timeout: 60_000 });
await fx.locator("summary", { hasText: "fx" }).click();
await fx.getByRole("combobox", { name: "fx 2 effect" }).selectOption("13");
await fx.mouse.move(0, 0);
await fx.waitForTimeout(300);
await fx
  .locator("details", { has: fx.locator("summary", { hasText: "fx" }) })
  .screenshot({ path: join(dir, "fx-section.png") });
await fx.getByRole("button", { name: "reset fx 2" }).click();
await fx.getByRole("combobox", { name: "engine" }).selectOption("engines/rebound");
await fx.getByRole("button", { name: ready }).waitFor({ timeout: 120_000 });
await fx.locator("body").click({ position: { x: 2, y: 2 } });
for (const key of CHORD) await fx.keyboard.down(key);
await fx.waitForTimeout(1500);
await fx.screenshot({ path: join(dir, "fx-mode.png"), fullPage: true });
{
  const top = (await fx.locator("wb-app >> header.top").boundingBox())!;
  const block = (await fx.locator("wb-app >> .fx-main").boundingBox())!;
  await fx.screenshot({
    path: join(dir, "fx-mode-top.png"),
    fullPage: true,
    clip: { x: 0, y: 0, width: 1366, height: block.y + block.height - top.y + 24 },
  });
}
for (const key of CHORD) await fx.keyboard.up(key);
await fx.getByRole("group", { name: "source" }).getByRole("button", { name: "loop" }).click();
await fx.getByRole("button", { name: ready }).waitFor({ timeout: 120_000 });
await fx.getByRole("combobox", { name: "loop" }).selectOption("groove");
await fx.getByRole("button", { name: "play", exact: true }).click();
await fx.mouse.move(0, 0);
await fx.waitForTimeout(2500);
await fx.screenshot({ path: join(dir, "fx-mode-loop.png"), fullPage: true });
/* the output docked at the bottom of the window, the loop playing */
await fx.getByRole("button", { name: "dock" }).click();
await fx.waitForTimeout(1000);
await fx.screenshot({ path: join(dir, "output-dock.png") });
await fx.getByRole("button", { name: "undock" }).click();
await fx.getByRole("button", { name: "stop", exact: true }).click();
await fx.close();

await browser.close();
console.log(
  `wrote ${["desktop", "nav", "opz", "global", "arp-page", "mobile", "mobile-burger", "snapshots-menu", "presets", "presets-write", "presets-after-save", "menu-phone", "fx-section", "fx-mode", "fx-mode-top", "fx-mode-loop", "output-dock"].map((n) => join(dir, `${n}.png`)).join(", ")}`,
);
