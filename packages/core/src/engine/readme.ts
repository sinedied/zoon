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
