import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts", "src/**/*.test.ts"],
    // The money guard: api.anthropic.com is blocked in every test run (page-reader task 1.2).
    setupFiles: ["tests/setup/noAnthropic.ts"],
  },
});
