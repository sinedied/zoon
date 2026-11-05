/**
 * Inlines the SVG favicon of index.html as a data URI. Vite never inlines `<link rel="icon">` assets, and the app
 * must stay one self-contained HTML file. The file keeps its light/dark switch in an internal media query.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";

const ICON = /(<link rel="icon" type="image\/svg\+xml" href=")\.\/(src\/assets\/[\w-]+\.svg)"/;

export function svgDataUri(svg: string): string {
  const compact = svg.trim().replace(/\s+/g, " ").replace(/"/g, "'");
  return `data:image/svg+xml,${compact.replace(/[%#<>{}]/g, encodeURIComponent)}`;
}

export function faviconPlugin(root: string): Plugin {
  return {
    name: "op-zoo:favicon",
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        return html.replace(
          ICON,
          (_, start: string, file: string) => `${start}${svgDataUri(readFileSync(resolve(root, file), "utf8"))}"`,
        );
      },
    },
  };
}
