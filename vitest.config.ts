import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: ["packages/opz", "dev/cli", "dev/bench", "app"],
  },
});
