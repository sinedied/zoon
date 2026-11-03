/**
 * Generates the app icons (public/icon-{180,192,512}.png): the ∞ of op-z∞ on a black square, full bleed so the
 * same file works as a maskable icon and as the iOS home-screen icon. No dependencies: a lemniscate rasterised with
 * analytic anti-aliasing, encoded as PNG with node:zlib. Run: node app/scripts/make-icons.ts
 */

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";

const BG = [0x11, 0x12, 0x14];
const FG = [0xf4, 0xf4, 0xf3];

function lemniscate(size: number): Array<[number, number]> {
  const a = size * 0.3;
  const points: Array<[number, number]> = [];
  for (let i = 0; i < 2000; i++) {
    const t = (i / 2000) * Math.PI * 2;
    const d = 1 + Math.sin(t) ** 2;
    points.push([size / 2 + (a * Math.cos(t)) / d, size / 2 + (a * Math.sin(t) * Math.cos(t)) / d]);
  }
  return points;
}

function render(size: number): Uint8Array {
  const points = lemniscate(size);
  const half = size * 0.042;
  const rows: Uint8Array[] = [];
  for (let y = 0; y < size; y++) {
    const row = new Uint8Array(1 + size * 3);
    for (let x = 0; x < size; x++) {
      let best = Number.POSITIVE_INFINITY;
      const px = x + 0.5;
      const py = y + 0.5;
      if (Math.abs(py - size / 2) < size * 0.16 && Math.abs(px - size / 2) < size * 0.36) {
        for (const [qx, qy] of points) {
          const d = (qx - px) ** 2 + (qy - py) ** 2;
          if (d < best) best = d;
        }
      }
      const cover = Math.max(0, Math.min(1, half - Math.sqrt(best) + 0.5));
      for (let c = 0; c < 3; c++) row[1 + x * 3 + c] = Math.round(BG[c] + (FG[c] - BG[c]) * cover);
    }
    rows.push(row);
  }
  const raw = new Uint8Array(rows.length * rows[0].length);
  rows.forEach((r, i) => {
    raw.set(r, i * r.length);
  });
  return png(size, size, raw);
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function png(width: number, height: number, raw: Uint8Array): Uint8Array {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8);
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

for (const size of [180, 192, 512]) {
  const file = resolve(import.meta.dirname, `../public/icon-${size}.png`);
  writeFileSync(file, render(size));
  console.log(`wrote ${file}`);
}
