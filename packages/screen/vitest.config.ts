import { defineProject } from "vitest/config";
import { enginesPlugin } from "./scripts/engines-plugin.ts";

export default defineProject({
  plugins: [enginesPlugin()],
  test: { name: "screen", include: ["test/**/*.test.ts"], environment: "happy-dom" },
});
