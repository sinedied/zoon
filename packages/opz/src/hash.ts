import { toHex } from "./bytes.ts";

/** SHA-256 of `data` as lowercase hex (Web Crypto: Node 24 and browsers). */
export async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", data as Uint8Array<ArrayBuffer>);
  return toHex(new Uint8Array(digest));
}
