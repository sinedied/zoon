import { defineProject } from "vitest/config";
import { catalogPlugin } from "./scripts/catalog-plugin.ts";
import { workletPlugin } from "./scripts/worklet-plugin.ts";

export default defineProject({
  plugins: [catalogPlugin(), workletPlugin()],
  define: { __APP_COMMIT__: JSON.stringify(""), __APP_DEV__: "true" },
  test: { name: "app", include: ["test/**/*.test.ts"], environment: "happy-dom" },
});
