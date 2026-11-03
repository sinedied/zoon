import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "opz", include: ["test/**/*.test.ts"] },
});
