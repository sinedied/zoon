import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { noticesComment, noticesPlugin } from "../scripts/notices-plugin.ts";

const NOTICES = join(import.meta.dirname, "../../../docs/THIRD_PARTY_NOTICES.md");

describe("notices plugin", () => {
  it("adds THIRD_PARTY_NOTICES.md as a comment at the end of index.html", () => {
    const hook = noticesPlugin(NOTICES).transformIndexHtml;
    if (typeof hook !== "function") throw new Error("no transformIndexHtml function");
    // biome-ignore lint/suspicious/noExplicitAny: the hook context is unused
    const html = hook.call({} as any, "<html><body></body></html>", {} as any) as string;
    expect(html).toMatch(
      /^<html><body><\/body><!--\n# Third-party notices\n[\s\S]*Permission is hereby granted[\s\S]*\n-->\n<\/html>$/,
    );
  });

  it("refuses a text that would end the comment early", () => {
    expect(() => noticesComment("a --> b")).toThrow("-->");
  });
});
