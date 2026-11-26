// Renders SVG icons as the app draws them (a one-colour mask) into one PNG, on dark and light, large and at 64/32 px.
//   node board.mjs --out concepts.png a.svg b.svg …            numbered concept board
//   node board.mjs --out cmp.png --engine <name> a.svg …       each candidate beside the shipped icons of its kind
// Options: --cols N (concept board columns). Prints the PNG's path; exit 2 on bad usage.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const DARK = "#18191b";
const INK = "#f0f0ec";

function fail(msg) {
  console.error(msg);
  process.exit(2);
}

const args = process.argv.slice(2);
const opts = { files: [] };
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--out" || args[i] === "--engine" || args[i] === "--cols") opts[args[i].slice(2)] = args[++i];
  else if (args[i].startsWith("--")) fail(`unknown option ${args[i]}`);
  else opts.files.push(args[i]);
}
if (!opts.out || !opts.files.length) fail("usage: node board.mjs --out <png> [--engine <name>] [--cols N] <svg>...");
for (const f of opts.files) if (!fs.existsSync(f)) fail(`no such file: ${f}`);

const label = (f) =>
  path.basename(f) === "icon.svg" ? path.basename(path.dirname(path.resolve(f))) : path.basename(f, ".svg");
const cell = (f, size, ink) =>
  `<div style="width:${size}px;height:${size}px;background:${ink};-webkit-mask:url('data:image/svg+xml;base64,${fs
    .readFileSync(f)
    .toString("base64")}') center/contain no-repeat"></div>`;
const smalls = (f, sizes) =>
  `<div style="display:flex;gap:12px;align-items:end">${sizes.map((s) => cell(f, s, INK)).join("")}
   <div style="background:${INK};padding:5px;display:flex;gap:8px;align-items:end">${sizes
     .map((s) => cell(f, s, DARK))
     .join("")}</div></div>`;

// The shipped icons drawn beside a candidate: synths and drums together (instruments), effects together.
function shipped(engine) {
  const group = (kind) => (kind === "fx" ? "fx" : "instrument");
  const own = path.join(ROOT, "engines", engine, "plug.json");
  if (!fs.existsSync(own)) fail(`no engine ${engine} in engines/`);
  const want = group(JSON.parse(fs.readFileSync(own, "utf8")).kind);
  return fs
    .readdirSync(path.join(ROOT, "engines"))
    .filter((n) => n !== engine && fs.existsSync(path.join(ROOT, "engines", n, "icon.svg")))
    .filter((n) => group(JSON.parse(fs.readFileSync(path.join(ROOT, "engines", n, "plug.json"), "utf8")).kind) === want)
    .sort()
    .map((n) => [n, path.join(ROOT, "engines", n, "icon.svg")]);
}

let html;
let viewport;
if (opts.engine) {
  const others = shipped(opts.engine);
  const item = ([name, f], hi) => `<div style="display:flex;flex-direction:column;align-items:center;gap:8px;
    font:13px sans-serif;color:${hi ? INK : "#777"}">
    <div style="padding:10px;border:1px solid ${hi ? INK : "#333"}">${cell(f, 110, INK)}</div>${smalls(f, [32])}${name}</div>`;
  const row = (f) =>
    `<div style="display:flex;gap:22px;align-items:start">${others.map((o) => item(o)).join("")}${item([label(f), f], true)}</div>`;
  html = `<div style="display:flex;flex-direction:column;gap:28px">${opts.files.map(row).join("")}</div>`;
  viewport = { width: (others.length + 1) * 154 + 60, height: opts.files.length * 230 + 40 };
} else {
  const cols = Number(opts.cols) || Math.min(opts.files.length, 5);
  const col = (f, i) => `<div style="display:flex;flex-direction:column;align-items:center;gap:12px;
    font:14px sans-serif;color:#999"><div style="padding:14px;border:1px solid #444">${cell(f, 240, INK)}</div>
    ${smalls(f, [64, 32])}${i + 1}. ${label(f)}</div>`;
  html = `<div style="display:grid;grid-template-columns:repeat(${cols},300px);gap:30px">${opts.files.map(col).join("")}</div>`;
  viewport = { width: cols * 330 + 40, height: Math.ceil(opts.files.length / cols) * 400 + 40 };
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport });
await page.setContent(`<body style="margin:0;background:${DARK};padding:20px 30px">${html}</body>`);
await page.screenshot({ path: opts.out, fullPage: true });
await browser.close();
console.log(path.resolve(opts.out));
