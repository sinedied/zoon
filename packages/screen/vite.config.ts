import { defineConfig } from "vite";
import { enginesPlugin } from "./scripts/engines-plugin.ts";

/** The live screen: a dev server only (npm run screen), never built or deployed for now. */
export default defineConfig({
  base: "./",
  plugins: [enginesPlugin()],
  server: {
    port: 5198,
    strictPort: true,
    // the screen imports the app's tokens, services and components
    fs: { allow: ["../.."] },
  },
  preview: { port: 5199 },
});
