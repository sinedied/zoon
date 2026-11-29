import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { linePlot, PALETTE, type PlotOptions } from "../../src/ab/plot.ts";

interface Png {
  width: number;
  height: number;
  chunks: string[];
  pixels: Uint8Array;
}

/** Parses an 8-bit RGB PNG, checking the signature, chunk CRCs and scanline layout. */
function parsePng(bytes: Uint8Array): Png {
  expect(Array.from(bytes.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks: string[] = [];
  const idat: Uint8Array[] = [];
  let width = 0;
  let height = 0;
  for (let at = 8; at < bytes.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const data = bytes.subarray(at + 8, at + 8 + length);
    expect(view.getUint32(at + 8 + length)).toBe(crc32(bytes.subarray(at + 4, at + 8 + length)));
    chunks.push(type);
    if (type === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      expect(Array.from(data.subarray(8))).toEqual([8, 2, 0, 0, 0]);
    }
    if (type === "IDAT") idat.push(data);
    at += 12 + length;
  }
  const raw = new Uint8Array(inflateSync(Buffer.concat(idat)));
  expect(raw.length).toBe(height * (1 + 3 * width));
  const pixels = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    expect(raw[y * (1 + 3 * width)]).toBe(0);
    pixels.set(raw.subarray(y * (1 + 3 * width) + 1, (y + 1) * (1 + 3 * width)), y * width * 3);
  }
  return { width, height, chunks, pixels };
}

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** Pixels within `tolerance` of a colour, given as "#rrggbb" or blended over white with `alpha`. */
function countColor(png: Png, hex: string, alpha = 1, tolerance = 0): number {
  const v = Number.parseInt(hex.slice(1), 16);
  const rgb = [v >> 16, (v >> 8) & 0xff, v & 0xff].map((c) => Math.round(255 + (c - 255) * alpha));
  let count = 0;
  for (let i = 0; i < png.pixels.length; i += 3) {
    if (rgb.every((c, k) => Math.abs(png.pixels[i + k] - c) <= tolerance)) count++;
  }
  return count;
}

const base: PlotOptions = { title: "Test", xLabel: "x", yLabel: "y", series: [] };

describe("linePlot", () => {
  it("writes a valid RGB PNG of the default size", () => {
    const x = Array.from({ length: 200 }, (_, i) => 20 * 1.035 ** i);
    const png = parsePng(
      linePlot({
        ...base,
        title: "Spectrum: device vs simulator",
        xLabel: "Frequency (Hz)",
        yLabel: "Level (dBFS)",
        xLog: true,
        series: [
          { name: "device", x, y: x.map((f) => -20 * Math.log10(f / 20)) },
          { name: "sim", x, y: x.map((f) => -18 * Math.log10(f / 20)), dashed: true },
        ],
      }),
    );
    expect(png).toMatchObject({ width: 960, height: 480, chunks: ["IHDR", "IDAT", "IEND"] });
    expect(countColor(png, PALETTE[0])).toBeGreaterThan(500);
    expect(countColor(png, PALETTE[1])).toBeGreaterThan(300);
  });

  it("honours the size, ranges and colours, and clips to the plot area", () => {
    const png = parsePng(
      linePlot({
        ...base,
        width: 400,
        height: 300,
        xRange: [0, 10],
        yRange: [-1, 1],
        series: [{ name: "", x: [-100, 100], y: [0, 0], color: "#00ff00" }],
      }),
    );
    expect(png).toMatchObject({ width: 400, height: 300 });
    let left = png.width;
    let right = 0;
    for (let i = 0; i < png.pixels.length; i += 3) {
      if (png.pixels[i] === 0 && png.pixels[i + 1] === 255 && png.pixels[i + 2] === 0) {
        const x = (i / 3) % png.width;
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
    }
    expect(left).toBeGreaterThan(20);
    expect(right).toBeLessThan(png.width - 10);
  });

  it("draws bars, and does not throw on empty, NaN or infinite data", () => {
    const bands = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
    const bars = parsePng(
      linePlot({
        ...base,
        xLog: true,
        series: [{ name: "device - sim", x: bands, y: bands.map((_, i) => i - 4.5), style: "bars", color: "#123456" }],
      }),
    );
    expect(countColor(bars, "#123456", 0.85, 1)).toBeGreaterThan(5000);
    expect(bars.chunks).toEqual(["IHDR", "IDAT", "IEND"]);
    const cases: PlotOptions["series"][] = [
      [],
      [{ name: "empty", x: [], y: [] }],
      [{ name: "nan", x: [1, 2, 3], y: [Number.NaN, Number.NaN, Number.NaN] }],
      [{ name: "holes", x: [1, 2, Number.NaN, 4, 5], y: [1, Number.POSITIVE_INFINITY, 3, 4, Number.NaN] }],
      [{ name: "flat", x: [0, 1], y: [3, 3] }],
      [{ name: "huge", x: [0, 1, 2], y: [0, 1e300, -1e300] }],
      [{ name: "bars", x: [Number.NaN, 0, 5], y: [1, Number.NaN, -1], style: "bars" }],
    ];
    for (const series of cases) {
      for (const xLog of [false, true]) {
        const png = parsePng(linePlot({ ...base, series, xLog }));
        expect(png.width).toBe(960);
      }
    }
  });

  it("thins a dense series to its per-column extent", () => {
    const n = 200000;
    const y = Float64Array.from({ length: n }, (_, i) => (i % 2 ? 1 : -1) * (i < n / 2 ? 1 : 0.25));
    y.fill(Number.NaN, 90000, 110000);
    const x = Float64Array.from({ length: n }, (_, i) => i);
    const png = parsePng(linePlot({ ...base, yRange: [-1.2, 1.2], series: [{ name: "", x, y, color: "#00ff00" }] }));
    const rows = new Set<number>();
    for (let i = 0; i < png.pixels.length; i += 3) {
      if (png.pixels[i] === 0 && png.pixels[i + 1] === 255 && png.pixels[i + 2] === 0)
        rows.add(Math.floor(i / 3 / png.width));
    }
    expect(Math.max(...rows) - Math.min(...rows)).toBeGreaterThan(250);
  });

  it("refuses a bad colour or range", () => {
    expect(() => linePlot({ ...base, series: [{ name: "a", x: [1], y: [1], color: "red" }] })).toThrow(/colour/);
    expect(() => linePlot({ ...base, xLog: true, xRange: [0, 100] })).toThrow(/x range/);
  });
});
