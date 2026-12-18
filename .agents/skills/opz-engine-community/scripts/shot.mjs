// Screenshots a community engine's entry on zoon's engines page, light and dark, for its pull request.
// Usage: node shot.mjs <name> [--out DIR] [--url http://localhost:5190]
// Needs the dev server (npm run dev) and the engine linked (npm run community). The intro, the disclaimer and the
// community notice are skipped through the page's localStorage, the community engines shown. Prints the files as JSON.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const usage = "usage: node shot.mjs <name> [--out DIR] [--url http://localhost:5190]";
let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: { out: { type: "string", default: "." }, url: { type: "string", default: "http://localhost:5190" } },
  });
} catch (e) {
  console.error(`${e.message}\n${usage}`);
  process.exit(2);
}
const name = parsed.positionals[0];
if (!name || !/^[a-z0-9_]{2,24}$/.test(name)) {
  console.error(usage);
  process.exit(2);
}
const out = path.resolve(parsed.values.out);
const url = `${parsed.values.url.replace(/\/$/, "")}/#/engines/${name}`;
fs.mkdirSync(out, { recursive: true });

const PREFS = {
  "zoon:unlocked": "yes",
  "zoon:disclaimer": "accepted-2",
  "zoon:community": "on",
  "zoon:community-notice": "accepted-1",
};

const browser = await chromium.launch();
const files = [];
try {
  for (const scheme of ["light", "dark"]) {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: scheme,
    });
    await context.addInitScript((prefs) => {
      for (const [k, v] of Object.entries(prefs)) localStorage.setItem(k, v);
    }, PREFS);
    const page = await context.newPage();
    try {
      await page.goto(url, { waitUntil: "networkidle" });
    } catch (e) {
      console.error(`no page at ${url}: start the dev server (npm run dev). ${e.message.split("\n")[0]}`);
      process.exit(1);
    }
    const entry = page.locator(`#engine-${name}`);
    try {
      await entry.waitFor({ timeout: 15_000 });
    } catch {
      console.error(`no entry for ${name} on ${url}: is it linked (npm run community) with a doc block and a build?`);
      process.exit(1);
    }
    await page.evaluate(() => document.fonts.ready);
    const file = path.join(out, `${name}-docs${scheme === "dark" ? "-dark" : ""}.png`);
    await entry.screenshot({ path: file });
    files.push(file);
    await context.close();
  }
} finally {
  await browser.close();
}
console.log(JSON.stringify({ engine: name, url, files }, null, 2));
