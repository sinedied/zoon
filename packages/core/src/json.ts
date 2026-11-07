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
