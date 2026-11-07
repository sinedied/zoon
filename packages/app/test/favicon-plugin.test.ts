import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { faviconPlugin, svgDataUri } from "../scripts/favicon-plugin.ts";

const APP = join(import.meta.dirname, "..");

function transform(html: string): string {
  const hook = faviconPlugin(APP).transformIndexHtml;
  if (!hook || typeof hook === "function" || !("handler" in hook)) throw new Error("no transformIndexHtml handler");
  // biome-ignore lint/suspicious/noExplicitAny: the hook context is unused
  return hook.handler.call({} as any, html, {} as any) as string;
}

describe("favicon plugin", () => {
  it("encodes an SVG as a compact data URI safe inside a double-quoted attribute", () => {
    const uri = svgDataUri('<svg xmlns="http://www.w3.org/2000/svg">\n  <style>a{fill:#000}</style>\n</svg>\n');
    expect(uri).toBe(
      "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E %3Cstyle%3Ea%7Bfill:%23000%7D%3C/style%3E %3C/svg%3E",
    );
    expect(uri).not.toMatch(/["#<>]/);
  });

  it("inlines the app favicon of index.html, keeping its light/dark switch", () => {
    const html = transform(readFileSync(join(APP, "index.html"), "utf8"));
    const href = html.match(/<link rel="icon" type="image\/svg\+xml" href="([^"]+)"/)?.[1] ?? "";
    expect(href.startsWith("data:image/svg+xml,%3Csvg")).toBe(true);
    expect(decodeURIComponent(href)).toContain("@media (prefers-color-scheme:dark)");
    expect(html).not.toContain("src/assets/favicon.svg");
  });
});
