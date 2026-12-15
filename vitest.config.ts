import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      "packages/core",
      "packages/cli",
      "packages/cfw",
      "packages/emu",
      "packages/lab",
      "packages/app",
      "packages/recovery",
      "packages/screen",
    ],
  },
});
