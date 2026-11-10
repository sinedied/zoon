import { defineConfig } from "vite";
import { enginePlugin } from "./scripts/engine-plugin.ts";

/** The engine workbench: a dev server only (npm run bench). */
export default defineConfig({
  plugins: [enginePlugin()],
  server: {
    port: 5192,
    strictPort: true,
    // the page imports the app's tokens and components; the engines and the SDK are read by the plugin
    fs: { allow: ["../.."] },
  },
});
