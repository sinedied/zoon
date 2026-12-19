/**
 * Renders the social preview cards: public/og.png (1200×630) that link previews show and docs/images/social-preview.png
 * (1280×640), the repository's GitHub social preview. Both show the intro on the black panel
 * (the dark wordmark, "new life for your OP-Z") over a row of zoon engine icons, each drawn as the app draws them (a
 * one-colour mask). Sources: docs/icons/zoon-dark.svg, engines/<name>/icon.svg and the app's Archivo font. Without one
 * of the icons (a private engine, without internal/: a fork) it draws nothing.
 * Then zoon-community's GitHub social preview, community/docs/images/social-preview.png (1280×640), when community/ is
 * cloned: the light wordmark over "community" as wide as it, the four track colours and "OP-Z engines made by its
 * users" on the light panel. GitHub takes it from the repository's settings (Social preview), not from the file.
 * Run: node packages/app/scripts/make-og.ts (Playwright's Chromium: `npx playwright install chromium` once).
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { chromium } from "@playwright/test";

const ROOT = resolve(import.meta.dirname, "../../..");
const CARDS = [
  { path: resolve(import.meta.dirname, "../public/og.png"), width: 1200, height: 630 },
  { path: resolve(ROOT, "docs/images/social-preview.png"), width: 1280, height: 640 },
];
const COMMUNITY_CARD = { path: resolve(ROOT, "community/docs/images/social-preview.png"), width: 1280, height: 640 };
const ENGINES = ["supasaw", "ph3", "gater", "bonze", "fuse", "rebound"];
const TAGLINE = "new life for your OP-Z";
const COMMUNITY_TAGLINE = "OP-Z engines made by its users";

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

/* "community" is set as wide as the wordmark (380px) once the font is in: its size is fitted in the page. */
const communityPage = `<!doctype html>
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
    background: #f4f4f3;
    color: #111214;
    font-family: Archivo, sans-serif;
  }
  .lockup {
    display: flex;
    flex-direction: column;
    align-items: center;
  }
  svg {
    display: block;
    width: 380px;
    height: auto;
  }
  span {
    display: inline-block;
    margin-top: 22px;
    font-weight: 300;
    font-stretch: 112%;
    letter-spacing: 0.04em;
    line-height: 1;
    white-space: nowrap;
  }
  div.dots {
    display: flex;
    gap: 18px;
    margin-top: 44px;
  }
  i {
    width: 22px;
    height: 22px;
    border-radius: 50%;
  }
  p {
    margin: 34px 0 0;
    font-size: 36px;
    font-weight: 500;
    font-stretch: 87.5%;
    letter-spacing: 0.01em;
    color: #55585d;
  }
</style>
<div class="lockup">${readFileSync(resolve(ROOT, "docs/icons/zoon.svg"), "utf8")}<span>community</span></div>
<div class="dots">${["#f6c700", "#e8392c", "#3b7cf0", "#1fbf74"].map((c) => `<i style="background: ${c}"></i>`).join("")}</div>
<p>${COMMUNITY_TAGLINE}</p>`;

function fitCommunity(width: number) {
  const el = document.querySelector("span")!;
  el.style.fontSize = "100px";
  const ls = Number.parseFloat(getComputedStyle(el).letterSpacing) || 0;
  el.style.fontSize = `${(100 * width) / (el.getBoundingClientRect().width - ls)}px`;
  el.style.marginRight = `-${getComputedStyle(el).letterSpacing}`;
}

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
  if (existsSync(resolve(ROOT, "community"))) {
    const { path, width, height } = COMMUNITY_CARD;
    mkdirSync(dirname(path), { recursive: true });
    const tab = await browser.newPage({ viewport: { width, height } });
    await tab.setContent(communityPage);
    await tab.evaluate(() => document.fonts.ready);
    await tab.evaluate(fitCommunity, 380);
    await tab.screenshot({ path });
    await tab.close();
    console.log(path);
  } else {
    console.log("no community/: zoon-community's card skipped (npm run community)");
  }
} finally {
  await browser.close();
}
