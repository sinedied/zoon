/**
 * Renders the social preview cards: public/og.png (1200×630) that link previews show and docs/images/social-preview.png
 * (1280×640), the repository's GitHub social preview. Both show the intro on the black panel
 * (the dark wordmark, "new life for your OP-Z") over a row of zoon engine icons, each drawn as the app draws them (a
 * one-colour mask). Sources: docs/icons/zoon-dark.svg, engines/<name>/icon.svg and the app's Archivo font. Without one
 * of the icons (a private engine, without internal/: a fork) it draws nothing.
 * Run: node packages/app/scripts/make-og.ts (Playwright's Chromium: `npx playwright install chromium` once).
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";

const ROOT = resolve(import.meta.dirname, "../../..");
const CARDS = [
  { path: resolve(import.meta.dirname, "../public/og.png"), width: 1200, height: 630 },
  { path: resolve(ROOT, "docs/images/social-preview.png"), width: 1280, height: 640 },
];
const ENGINES = ["supasaw", "ph3", "gater", "bonze", "fuse", "rebound"];
const TAGLINE = "new life for your OP-Z";

const missing = ENGINES.filter((name) => !existsSync(resolve(ROOT, `engines/${name}/icon.svg`)));
if (missing.length) {
  console.error(`the card needs every engine's icon: ${missing.join(", ")} missing from engines/ (npm run internal)`);
  process.exit(1);
}

const base64 = (path: string) => readFileSync(resolve(ROOT, path)).toString("base64");
const font = base64("node_modules/@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2");
const wordmark = readFileSync(resolve(ROOT, "docs/icons/zoon-dark.svg"), "utf8");
const icons = ENGINES.map(
  (name) => `<i style="--icon: url(data:image/svg+xml;base64,${base64(`engines/${name}/icon.svg`)})"></i>`,
).join("");

const page = `<!doctype html>
<meta charset="utf-8" />
<style>
  @font-face {
    font-family: Archivo;
    src: url(data:font/woff2;base64,${font}) format("woff2-variations");
    font-weight: 100 900;
    font-stretch: 62% 125%;
  }
  body {
    margin: 0;
    width: 100vw;
    height: 100vh;
    display: grid;
    place-content: center;
    justify-items: center;
    gap: 34px;
    background: #0b0c0d;
    font-family: Archivo, sans-serif;
  }
  svg {
    display: block;
    width: 520px;
    height: auto;
  }
  p {
    margin: 0;
    font-size: 48px;
    font-weight: 500;
    font-stretch: 87.5%;
    letter-spacing: 0.01em;
    color: #b4b6ba;
  }
  div {
    display: flex;
    gap: 44px;
    margin-top: 14px;
  }
  i {
    width: 76px;
    height: 76px;
    background: #d4d5d8;
    mask: var(--icon) center / contain no-repeat;
  }
</style>
${wordmark}
<p>${TAGLINE}</p>
<div>${icons}</div>`;

const browser = await chromium.launch();
try {
  for (const { path, width, height } of CARDS) {
    const tab = await browser.newPage({ viewport: { width, height } });
    await tab.setContent(page);
    await tab.evaluate(() => document.fonts.ready);
    await tab.screenshot({ path });
    await tab.close();
    console.log(path);
  }
} finally {
  await browser.close();
}
