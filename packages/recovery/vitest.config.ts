import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "recovery", include: ["test/**/*.test.ts"] },
});
