import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

/** The commit this build is made from, empty without git. */
function commit(): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: import.meta.dirname, encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

/**
 * The recovery page: one offline HTML file built into the app's dist/recovery/, which the Pages deploy already
 * publishes, so it is served at /recovery/. Built after the app (the app's build empties its dist/).
 */
export default defineConfig({
  base: "./",
  define: {
    __APP_COMMIT__: JSON.stringify(commit()),
    __APP_DEV__: JSON.stringify(process.env.GITHUB_ACTIONS !== "true"),
  },
  plugins: [viteSingleFile({ removeViteModuleLoader: true })],
  build: {
    outDir: resolve(import.meta.dirname, "../app/dist/recovery"),
    emptyOutDir: true,
    target: "es2022",
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    chunkSizeWarningLimit: 2_000,
  },
  server: {
    port: 5194,
    strictPort: true,
    // the page imports the app's tokens and components
    fs: { allow: ["../.."] },
  },
  preview: { port: 5195 },
});
