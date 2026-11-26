import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Same "@/" alias as tsconfig.json, so components under test resolve their imports.
  // `server-only` resolves to Next's empty marker module, as it does in a server bundle (nyc-map task 2.2).
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "server-only": fileURLToPath(new URL("./node_modules/next/dist/compiled/server-only/empty.js", import.meta.url)),
    },
  },
  test: {
    // Two projects, so that the leftover-directory check (experience 11.19, Req 34.3) runs after every other file:
    // vitest starts a project with a higher `groupOrder` only when the lower ones have finished.
    projects: [
      {
        extends: true,
        test: {
          name: "component",
        // Node by default. A component test opts into the DOM with `// @vitest-environment jsdom` on its first line.
        // The money guard: api.anthropic.com is blocked in every test run (page-reader task 1.2).
          environment: "node",
          include: ["tests/**/*.test.ts", "tests/**/*.test.tsx", "src/**/*.test.ts"],
          exclude: ["tests/zz-tmp-leftovers.test.ts", "**/node_modules/**"],
          // syncDynamic: `next/dynamic` renders the loaded component synchronously (nyc-map task 1.11).
          // noNycApi: no test reaches api.nyc.gov (nyc-map task 3.1). Listed before noAnthropic, see noNycApi.ts.
          setupFiles: ["tests/setup/noNycApi.ts", "tests/setup/noAnthropic.ts", "tests/setup/syncDynamic.ts"],
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: {
          name: "last",
          globalSetup: ["tests/setup/runStart.ts"],
          environment: "node",
          include: ["tests/zz-tmp-leftovers.test.ts"],
          setupFiles: ["tests/setup/noNycApi.ts", "tests/setup/noAnthropic.ts"],
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
});
