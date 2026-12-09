import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { catalogPlugin } from "./scripts/catalog-plugin.ts";
import { faviconPlugin } from "./scripts/favicon-plugin.ts";
import { noticesPlugin } from "./scripts/notices-plugin.ts";
import { playerWasmPlugin } from "./scripts/player-wasm-plugin.ts";
import { workletPlugin } from "./scripts/worklet-plugin.ts";

/** The commit this build is made from, empty without git. */
function commit(): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: import.meta.dirname, encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

export default defineConfig({
  base: "./",
  define: {
    __APP_COMMIT__: JSON.stringify(commit()),
    // release builds are made in GitHub Actions: the Pages deploy and CI
    __APP_DEV__: JSON.stringify(process.env.GITHUB_ACTIONS !== "true"),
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
