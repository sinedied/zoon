import type { EngineStatus } from "./manifest.ts";

/**
 * An engine README's description: its first paragraph of text (the catalog's `description`). Headings, tables, code
 * fences, quotes, HTML comments and the image or HTML blocks above it (the icon, the status badge) are skipped.
 */
export function readmeDescription(markdown: string): string | undefined {
  return markdown
    .replace(/<!--[\s\S]*?-->/g, "")
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .find((b) => b && !/^(#|\||```|>|<|!\[|\[!\[)/.test(b))
    ?.replace(/\s+/g, " ");
}

const BADGE_COLOURS: Record<EngineStatus, string> = {
  "in development": "lightgrey",
  experimental: "orange",
  released: "brightgreen",
};

const BADGE_RE = /^!\[status: ([^\]]*)\]\(https:\/\/img\.shields\.io\/badge\/status-[^)]*\)[ \t]*$/m;

/** The README's status badge, on its own line under the title: it mirrors the engine's row of the status table. */
export function statusBadge(status: EngineStatus): string {
  return `![status: ${status}](https://img.shields.io/badge/status-${encodeURIComponent(status)}-${BADGE_COLOURS[status]})`;
}

/** The status the README's badge shows, as written; undefined without a badge. */
export function readmeStatus(markdown: string): string | undefined {
  return BADGE_RE.exec(markdown)?.[1];
}

/** The README with its badge set to this status: replaced, or added under the `# ` title (or at the top). */
export function setReadmeStatus(markdown: string, status: EngineStatus): string {
  const badge = statusBadge(status);
  if (BADGE_RE.test(markdown)) return markdown.replace(BADGE_RE, badge);
  const title = /^# .*$/m.exec(markdown);
  if (!title) return `${badge}\n\n${markdown}`;
  const end = title.index + title[0].length;
  return `${markdown.slice(0, end)}\n\n${badge}${markdown.slice(end)}`;
}
