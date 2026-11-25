import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Same "@/" alias as tsconfig.json, so components under test resolve their imports.
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    // Node by default. A component test opts into the DOM with `// @vitest-environment jsdom` on its first line.
    environment: "node",
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx", "src/**/*.test.ts"],
    // The money guard: api.anthropic.com is blocked in every test run (page-reader task 1.2).
    setupFiles: ["tests/setup/noAnthropic.ts"],
  },
});
