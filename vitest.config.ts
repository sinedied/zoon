import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: ["packages/core", "dev/cli", "dev/bench", "packages/app"],
  },
});
