/**
 * The engines page player's AudioWorklet as the virtual module `virtual:player-worklet`: `workletUrl()` is the URL
 * `audioWorklet.addModule` loads. The dev server serves the worklet's source (it compiles it, imports included); the
 * build bundles it into one module (an AudioWorklet can't import) embedded as a data URL, so the single-file app needs
 * nothing beside it, also opened from a file (a Blob URL's null origin can't load a module there).
 */

import { resolve } from "node:path";
import type { Plugin } from "vite";

const VIRTUAL_ID = "virtual:player-worklet";
const RESOLVED_ID = `\0${VIRTUAL_ID}`;

/** The worklet bundled into one ES module (minified). */
export async function bundleWorklet(entry: string): Promise<string> {
  const { build } = await import("vite");
  const out = await build({
    configFile: false,
    logLevel: "silent",
    build: {
      write: false,
      minify: true,
      target: "es2022",
      lib: { entry, formats: ["es"], fileName: "player-worklet" },
    },
  });
  const result = Array.isArray(out) ? out[0] : out;
  const chunk = result && "output" in result ? result.output.find((o) => o.type === "chunk" && o.isEntry) : undefined;
  if (chunk?.type !== "chunk") throw new Error(`the player's worklet did not bundle (${entry})`);
  return chunk.code;
}

export function workletPlugin(entry = resolve(import.meta.dirname, "../src/audio/player-worklet.ts")): Plugin {
  let serve = false;
  return {
    name: "zoon-player-worklet",
    configResolved(config) {
      serve = config.command === "serve";
    },
    resolveId(id) {
      return id === VIRTUAL_ID ? RESOLVED_ID : undefined;
    },
    async load(id) {
      if (id !== RESOLVED_ID) return undefined;
      if (serve) return `export const workletUrl = () => ${JSON.stringify(`/@fs${entry}`)};`;
      const code = await bundleWorklet(entry);
      return `export const workletUrl = () => ${JSON.stringify(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`)};`;
    },
  };
}
