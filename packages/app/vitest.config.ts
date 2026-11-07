import { defineProject } from "vitest/config";
import { catalogPlugin } from "./scripts/catalog-plugin.ts";

export default defineProject({
  plugins: [catalogPlugin()],
  define: { __APP_VERSION__: JSON.stringify("test") },
  test: { name: "app", include: ["test/**/*.test.ts"], environment: "happy-dom" },
});
