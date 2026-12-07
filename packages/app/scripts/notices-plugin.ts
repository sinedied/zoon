/**
 * Puts docs/THIRD_PARTY_NOTICES.md into index.html as a comment: the built app bundles code under those licenses, which ask
 * for their notices in every copy, and the app ships as one HTML file.
 */

import { readFileSync } from "node:fs";
import type { Plugin } from "vite";

export function noticesComment(text: string): string {
  if (/--!?>/.test(text)) throw new Error("THIRD_PARTY_NOTICES.md must not contain '-->'");
  return `<!--\n${text.trimEnd()}\n-->\n`;
}

export function noticesPlugin(file: string): Plugin {
  return {
    name: "zoon:notices",
    transformIndexHtml(html) {
      return html.replace("</html>", `${noticesComment(readFileSync(file, "utf8"))}</html>`);
    },
  };
}
