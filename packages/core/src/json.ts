import { utf8 } from "./bytes.ts";

/**
 * JSON for the OP-Z: `JSON.stringify` with non-ASCII characters escaped as `\uXXXX`, as the hardware-proven Python
 * tools wrote it (json.dumps' default).
 */
export function deviceJson(value: unknown): Uint8Array {
  const text = JSON.stringify(value).replace(
    /[\u007f-\uffff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return utf8(text);
}

/**
 * JSON as the repository writes it (biome's style): two-space indent, objects one key per line, arrays of numbers,
 * strings and booleans on one line when they fit `width` columns, other arrays one item per line, a final newline.
 * For files a tool rewrites (plug.json): a table's rows stay one line each.
 */
export function prettyJson(value: unknown, width = 120): string {
  const fmt = (v: unknown, indent: string, prefix: number): string => {
    if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
    const inner = `${indent}  `;
    if (Array.isArray(v)) {
      if (!v.length) return "[]";
      if (v.every((x) => x === null || typeof x !== "object")) {
        const flat = `[${v.map((x) => JSON.stringify(x) ?? "null").join(", ")}]`;
        if (prefix + flat.length + 1 <= width) return flat;
      }
      return `[\n${v.map((x) => `${inner}${fmt(x, inner, inner.length)}`).join(",\n")}\n${indent}]`;
    }
    const entries = Object.entries(v).filter(([, x]) => x !== undefined);
    if (!entries.length) return "{}";
    const lines = entries.map(([k, x]) => {
      const key = `${inner}${JSON.stringify(k)}: `;
      return `${key}${fmt(x, inner, key.length)}`;
    });
    return `{\n${lines.join(",\n")}\n${indent}}`;
  };
  return `${fmt(value, "", 0)}\n`;
}
