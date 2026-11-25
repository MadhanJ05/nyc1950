// E2E_Suite configuration (experience spec task 10.1, Req 28.4 and 28.6). Chromium only. One project per fixture world,
// each with its own `next start` on 127.0.0.1 (ports 3101 to 3103) in Fixture_Mode: recorded data, no network, no model
// call. The build is done first by `scripts/e2e.sh` (`READER_FIXTURES=1 npm run build`); this file only starts servers.
// Local only: nothing here reaches the network, and the specs fail the run on any request that leaves 127.0.0.1.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

const APP_DIR = path.dirname(fileURLToPath(import.meta.url));

/** Fixture worlds and their ports. The world names are the `world` values of e2e/screens.json. */
export const WORLDS = [
  { world: "main", port: 3101 },
  { world: "calibrated", port: 3102 },
  { world: "withheld", port: 3103 },
] as const;

// An obvious fake, the same one scripts/screens.sh uses. A real REMOVAL_HASH_SECRET never reaches an E2E run.
const FAKE_REMOVAL_HASH_SECRET = "test-only-not-a-real-secret";

export default defineConfig({
  testDir: "./e2e",
  testMatch: /.*\.spec\.ts$/,
  // The fixture servers keep state in memory (limiters, counters): one worker, in order, keeps the runs repeatable.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  outputDir: path.resolve(APP_DIR, "..", "tests", "results", "tmp", "playwright"),
  use: { ...devices["Desktop Chrome"], deviceScaleFactor: 1, trace: "off", video: "off" },
  projects: WORLDS.map(({ world, port }) => ({
    name: world,
    grep: new RegExp(`@world-${world}\\b`),
    use: { baseURL: `http://127.0.0.1:${port}` },
  })),
  webServer: WORLDS.map(({ world, port }) => ({
    command: `node_modules/.bin/next start -H 127.0.0.1 -p ${port}`,
    cwd: APP_DIR,
    url: `http://127.0.0.1:${port}/`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: "ignore" as const,
    stderr: "pipe" as const,
    env: {
      NODE_ENV: "production",
      READER_FIXTURES: "1",
      READER_FIXTURE_WORLD: world,
      // Fixture_Mode is refused when VERCEL_ENV is "production"; an empty value is "not production".
      VERCEL_ENV: "",
      REMOVAL_HASH_SECRET: process.env.REMOVAL_HASH_SECRET || FAKE_REMOVAL_HASH_SECRET,
      // The money guard: the key is never handed to a fixture server.
      ANTHROPIC_API_KEY: "",
    },
  })),
});
