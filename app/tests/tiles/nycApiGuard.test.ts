// Meta-tests for the NYC network guard (nyc-map task 3.1, Req 11.8, 34.4).
//
// No network: every fetch here goes to a mock installed with vi.stubGlobal or vi.spyOn, and the guard
// must reject the api.nyc.gov calls before the mock is reached. The key is a fake placeholder.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acknowledgeNycAttempts,
  failOnNycAttempts,
  isNycHost,
  NycApiBlockedError,
  pendingNycAttempts,
} from "../setup/noNycApi";

const APP_DIR = fileURLToPath(new URL("../../", import.meta.url));
const REPO_DIR = path.resolve(APP_DIR, "..");
const NYC_URL = "https://api.nyc.gov/geoserver/gwc/service/tms/1.0.0/photo%3A1951@EPSG%3A900913@jpeg/16/19300/40365.jpeg";
const FAKE_HEADERS = { "Ocp-Apim-Subscription-Key": "FAKE-TEST-KEY" };

function thisTestName(): string {
  const name = expect.getState().currentTestName;
  if (!name) throw new Error("no current test name");
  return name;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("host matching", () => {
  it("matches api.nyc.gov in any case or with a trailing dot, and nothing else", () => {
    for (const h of ["api.nyc.gov", "API.NYC.GOV", "api.nyc.gov."]) expect(isNycHost(h)).toBe(true);
    for (const h of ["nyc.gov", "data.cityofnewyork.us", "api.nyc.gov.evil.example", "localhost", "", null]) {
      expect(isNycHost(h)).toBe(false);
    }
  });
});

describe("a mocked fetch", () => {
  it("vi.stubGlobal: blocks a string, URL and Request to api.nyc.gov before the mock, naming the test", async () => {
    const mock = vi.fn(async () => new Response("tile"));
    vi.stubGlobal("fetch", mock);
    const name = thisTestName();
    for (const input of [NYC_URL, new URL(NYC_URL), new Request(NYC_URL, { headers: FAKE_HEADERS })]) {
      const err = await fetch(input, { headers: FAKE_HEADERS }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(NycApiBlockedError);
      expect((err as Error).message).toContain(name);
      expect((err as Error).message).not.toContain("FAKE-TEST-KEY");
    }
    expect(mock).not.toHaveBeenCalled();
    expect(pendingNycAttempts().map((a) => [a.via, a.testName])).toEqual([
      ["fetch", name],
      ["fetch", name],
      ["fetch", name],
    ]);
    // What afterEach does now: it throws, names this test, and clears the record.
    expect(() => failOnNycAttempts()).toThrow(name);
    expect(pendingNycAttempts()).toEqual([]);
  });

  it("vi.stubGlobal: lets other hosts through to the mock, which is still the asserted mock", async () => {
    const mock = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", mock);
    await fetch("https://geocoding.geo.census.gov/x");
    await fetch("/api/tiles/1951/16/19300/25170");
    await fetch(new Request("https://nara-1950-census.s3.us-east-2.amazonaws.com/a.jpg"));
    expect(mock).toHaveBeenCalledTimes(3);
    expect(globalThis.fetch).toHaveBeenCalledTimes(3); // the Proxy forwards the mock's properties
    expect(pendingNycAttempts()).toEqual([]);
  });

  it("vi.spyOn with a mock implementation: blocks api.nyc.gov, lets other hosts through", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("ok"));
    const err = await fetch(NYC_URL).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NycApiBlockedError);
    await fetch("https://example.com/");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe("https://example.com/");
    expect(acknowledgeNycAttempts()).toEqual([{ testName: thisTestName(), url: NYC_URL, via: "fetch" }]);
  });
});

describe("afterEach fails the test that made the attempt (child vitest run)", () => {
  it("fails exactly the tests with an unacknowledged attempt, even when the error was swallowed", () => {
    // Scratch run under tests/results/tmp/, deleted at the end. The fixture uses vitest globals because
    // nothing under the repo's tests/ can resolve the `vitest` package.
    const tmp = path.join(REPO_DIR, "tests", "results", "tmp", "nyc_guard_ts");
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    try {
      writeFileSync(
        path.join(tmp, "nycAttempt.fixture.test.js"),
        [
          `const URL_ = ${JSON.stringify(NYC_URL)};`,
          `it("FIXTURE swallows a blocked stubbed fetch", async () => {`,
          `  vi.stubGlobal("fetch", vi.fn(async () => new Response("x")));`,
          `  await fetch(URL_).catch(() => undefined);`,
          `  vi.unstubAllGlobals();`,
          `});`,
          `it("FIXTURE fetches another host through its mock", async () => {`,
          `  const m = vi.fn(async () => new Response("x"));`,
          `  vi.stubGlobal("fetch", m);`,
          `  await fetch("https://example.com/");`,
          `  expect(m).toHaveBeenCalledTimes(1);`,
          `  vi.unstubAllGlobals();`,
          `});`,
          `it("FIXTURE passes after an earlier violation", () => {});`,
        ].join("\n"),
      );
      const configPath = path.join(tmp, "vitest.config.mjs");
      const outputPath = path.join(tmp, "report.json");
      writeFileSync(
        configPath,
        "export default " +
          JSON.stringify({
            root: tmp,
            test: {
              globals: true,
              environment: "node",
              include: ["nycAttempt.fixture.test.js"],
              setupFiles: [path.join(APP_DIR, "tests", "setup", "noNycApi.ts")],
            },
          }),
      );
      const vitestBin = path.join(APP_DIR, "node_modules", "vitest", "vitest.mjs");
      const result = spawnSync(
        process.execPath,
        [vitestBin, "run", "--config", configPath, "--reporter=json", `--outputFile=${outputPath}`],
        { cwd: APP_DIR, encoding: "utf8", timeout: 60_000, env: { ...process.env, NYC_API_KEY: "", ANTHROPIC_API_KEY: "" } },
      );
      expect(result.error).toBeUndefined();

      const report = JSON.parse(readFileSync(outputPath, "utf8")) as {
        testResults: { assertionResults: { title: string; status: string; failureMessages: string[] }[] }[];
      };
      const byTitle = new Map(report.testResults.flatMap((f) => f.assertionResults).map((a) => [a.title, a]));
      expect(byTitle.size).toBe(3);
      const failed = byTitle.get("FIXTURE swallows a blocked stubbed fetch")!;
      expect(failed.status).toBe("failed");
      const message = failed.failureMessages.join("\n");
      expect(message).toContain("FIXTURE swallows a blocked stubbed fetch");
      expect(message).toContain("api.nyc.gov");
      expect(message).toContain("nothing was sent");
      expect(byTitle.get("FIXTURE fetches another host through its mock")!.status).toBe("passed");
      expect(byTitle.get("FIXTURE passes after an earlier violation")!.status).toBe("passed");
      expect(result.status).not.toBe(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 90_000);
});
