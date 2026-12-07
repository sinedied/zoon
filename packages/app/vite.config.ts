import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { catalogPlugin } from "./scripts/catalog-plugin.ts";
import { faviconPlugin } from "./scripts/favicon-plugin.ts";
import { noticesPlugin } from "./scripts/notices-plugin.ts";
import { playerWasmPlugin } from "./scripts/player-wasm-plugin.ts";
import { workletPlugin } from "./scripts/worklet-plugin.ts";

const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };

export default defineConfig({
  base: "./",
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [
    catalogPlugin(),
    workletPlugin(),
    playerWasmPlugin(),
    faviconPlugin(import.meta.dirname),
    noticesPlugin(join(import.meta.dirname, "../../docs/THIRD_PARTY_NOTICES.md")),
    viteSingleFile({ removeViteModuleLoader: true }),
  ],
  build: {
    target: "es2022",
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    chunkSizeWarningLimit: 2_000,
  },
  server: { port: 5190, strictPort: true },
  preview: { port: 5191 },
});
