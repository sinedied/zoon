import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      "packages/core",
      "packages/cli",
      "packages/lab",
      "packages/app",
      "packages/recovery",
      "packages/screen",
      // zoon-internal's packages, when it is cloned (npm run internal)
      "internal/packages/*",
    ],
  },
});
