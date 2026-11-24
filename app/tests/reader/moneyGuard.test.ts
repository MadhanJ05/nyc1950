// Meta-tests for the test money guard (page-reader task 1.2, requirements 16.1, 16.2, 16.4).
//
// Nothing here uses the network. Attempts either go through a guard installed over a spy (the spy
// proves nothing was sent), or through the setup file's real guard after checking that it is
// installed, where the guard throws before any I/O.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import tls from "node:tls";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AnthropicBlockedError,
  hostsFromConnectArgs,
  installNetworkGuard,
  isBlockedHost,
  ViolationLedger,
  type NetworkGuard,
} from "../setup/anthropicGuard";
import {
  acknowledgeAnthropicAttempts,
  failOnAnthropicAttempts,
  pendingAnthropicAttempts,
} from "../setup/noAnthropic";

const APP_DIR = fileURLToPath(new URL("../../", import.meta.url));
const REPO_DIR = path.resolve(APP_DIR, "..");

function thisTestName(): string {
  const name = expect.getState().currentTestName;
  if (!name) throw new Error("no current test name");
  return name;
}

function requireSetupGuardInstalled(): void {
  // Checked before any deliberate attempt, so a missing guard fails here and nothing is sent.
  expect(globalThis.fetch.name).toBe("guardedFetch");
  expect(net.Socket.prototype.connect.name).toBe("guardedConnect");
  expect(tls.connect.name).toBe("guardedTlsConnect");
}

describe("host matching", () => {
  it("blocks api.anthropic.com in any case, with a trailing dot or brackets, and nothing else", () => {
    for (const h of ["api.anthropic.com", "API.Anthropic.COM", "api.anthropic.com.", " api.anthropic.com "]) {
      expect(isBlockedHost(h)).toBe(true);
    }
    for (const h of ["example.com", "anthropic.com", "api.anthropic.com.evil.example", "localhost", "", null, 443]) {
      expect(isBlockedHost(h)).toBe(false);
    }
  });

  it("reads the host from every connect() argument form", () => {
    expect(hostsFromConnectArgs([443, "api.anthropic.com"])).toEqual(["api.anthropic.com"]);
    expect(hostsFromConnectArgs([{ host: "api.anthropic.com", port: 443 }])).toEqual(["api.anthropic.com"]);
    expect(hostsFromConnectArgs([{ servername: "api.anthropic.com", port: 443 }])).toEqual(["api.anthropic.com"]);
    expect(hostsFromConnectArgs([[{ host: "api.anthropic.com" }, () => undefined]])).toEqual(["api.anthropic.com"]);
    expect(hostsFromConnectArgs([443, "x.test", { servername: "api.anthropic.com" }])).toContain("api.anthropic.com");
    expect(hostsFromConnectArgs([{ path: "/tmp/sock" }])).toEqual([]);
  });
});

describe("a guard installed over spies blocks before any send", () => {
  const real = {
    fetch: globalThis.fetch,
    connect: net.Socket.prototype.connect,
    tlsConnect: tls.connect,
  };
  let guard: NetworkGuard;
  let ledger: ViolationLedger;
  const spies = {
    fetch: vi.fn(async () => new Response("ok")),
    connect: vi.fn(function (this: net.Socket) {
      return this;
    }),
    tlsConnect: vi.fn(() => ({}) as tls.TLSSocket),
  };

  beforeEach(() => {
    for (const s of Object.values(spies)) s.mockClear();
    // The spies replace the real functions, so nothing under test can reach the network.
    globalThis.fetch = spies.fetch as unknown as typeof fetch;
    net.Socket.prototype.connect = spies.connect as unknown as typeof net.Socket.prototype.connect;
    (tls as { connect: unknown }).connect = spies.tlsConnect;
    ledger = new ViolationLedger();
    guard = installNetworkGuard({ ledger, getTestName: () => thisTestName() });
  });

  afterEach(() => {
    guard.restore();
    globalThis.fetch = real.fetch;
    net.Socket.prototype.connect = real.connect;
    (tls as { connect: unknown }).connect = real.tlsConnect;
  });

  it("blocks fetch for a string, URL and Request, and the spy is never reached", async () => {
    const name = thisTestName();
    const url = "https://api.anthropic.com/v1/messages";
    for (const input of [url, new URL(url), new Request(url, { method: "POST", body: "{}" })]) {
      const err = await fetch(input).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AnthropicBlockedError);
      expect((err as Error).message).toContain(name);
      expect((err as Error).message).toContain("api.anthropic.com");
    }
    expect(spies.fetch).not.toHaveBeenCalled();
    expect(ledger.peek().map((a) => [a.via, a.testName])).toEqual([
      ["fetch", name],
      ["fetch", name],
      ["fetch", name],
    ]);
  });

  it("blocks net.Socket#connect synchronously and the spy is never reached", () => {
    const name = thisTestName();
    const socket = new net.Socket();
    expect(() => socket.connect(443, "api.anthropic.com")).toThrow(AnthropicBlockedError);
    expect(() => socket.connect({ host: "api.anthropic.com", port: 443 })).toThrow(name);
    expect(spies.connect).not.toHaveBeenCalled();
    expect(ledger.peek().every((a) => a.via === "net.Socket.connect" && a.testName === name)).toBe(true);
    socket.destroy();
  });

  it("blocks tls.connect and the spy is never reached", () => {
    const name = thisTestName();
    expect(() => tls.connect({ host: "api.anthropic.com", port: 443 })).toThrow(AnthropicBlockedError);
    expect(() => tls.connect(443, "api.anthropic.com")).toThrow(name);
    expect(() => tls.connect({ port: 443, servername: "api.anthropic.com" })).toThrow(name);
    expect(spies.tlsConnect).not.toHaveBeenCalled();
    expect(ledger.peek()).toHaveLength(3);
  });

  it("passes other hosts straight through", async () => {
    await fetch("https://example.com/");
    new net.Socket().connect(443, "example.com");
    tls.connect({ host: "example.com", port: 443 });
    expect(spies.fetch).toHaveBeenCalledTimes(1);
    expect(spies.connect).toHaveBeenCalledTimes(1);
    expect(spies.tlsConnect).toHaveBeenCalledTimes(1);
    expect(ledger.peek()).toEqual([]);
  });

  it("restore() puts back exactly what was there before", () => {
    guard.restore();
    expect(globalThis.fetch).toBe(spies.fetch);
    expect(net.Socket.prototype.connect).toBe(spies.connect);
    expect(tls.connect).toBe(spies.tlsConnect);
    // afterEach restores again; a second restore must be harmless.
  });
});

describe("the setup file's guard in this run", () => {
  it("blocks fetch, names this test, and fails the test unless acknowledged", async () => {
    requireSetupGuardInstalled();
    const name = thisTestName();

    const err = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", body: "{}" }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(AnthropicBlockedError);
    expect((err as Error).message).toContain(name);

    // What afterEach would do now: it throws and names this test.
    expect(pendingAnthropicAttempts()).toHaveLength(1);
    expect(() => failOnAnthropicAttempts()).toThrow(name);
    // Reporting clears the record, so the same attempt fails only one test.
    expect(pendingAnthropicAttempts()).toEqual([]);
  });

  it("an acknowledged attempt is returned, cleared and no longer fails the test", async () => {
    requireSetupGuardInstalled();
    const name = thisTestName();

    await fetch("https://api.anthropic.com/v1/messages").catch(() => undefined); // swallowed on purpose
    const acknowledged = acknowledgeAnthropicAttempts();

    expect(acknowledged).toEqual([{ testName: name, host: "api.anthropic.com", via: "fetch" }]);
    expect(pendingAnthropicAttempts()).toEqual([]);
    expect(() => failOnAnthropicAttempts()).not.toThrow();
  });

  it("blocks raw sockets and tls, naming this test", () => {
    requireSetupGuardInstalled();
    const name = thisTestName();

    expect(() => new net.Socket().connect(443, "api.anthropic.com")).toThrow(name);
    expect(() => tls.connect({ host: "api.anthropic.com", port: 443 })).toThrow(name);

    const attempts = acknowledgeAnthropicAttempts();
    expect(attempts.map((a) => a.via)).toEqual(["net.Socket.connect", "tls.connect"]);
    expect(attempts.every((a) => a.testName === name)).toBe(true);
  });

  it("blocks https.get before a connection is made", async () => {
    requireSetupGuardInstalled();
    const name = thisTestName();

    // Depending on the Node version the error is thrown by https.get or emitted on the request.
    const error = await new Promise<Error>((resolve) => {
      try {
        const req = https.get("https://api.anthropic.com/v1/models", () => resolve(new Error("response")));
        req.on("error", resolve);
      } catch (e) {
        resolve(e as Error);
      }
    });
    expect(error).toBeInstanceOf(AnthropicBlockedError);
    expect(error.message).toContain(name);
    expect(acknowledgeAnthropicAttempts().length).toBeGreaterThanOrEqual(1);
  });

  it("does not disturb a mocked fetch to another host", async () => {
    const mock = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", mock);
    try {
      await fetch("https://geocoding.geo.census.gov/x");
      expect(mock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(pendingAnthropicAttempts()).toEqual([]);
  });
});

describe("afterEach fails the test that made the attempt (child vitest run)", () => {
  it("fails exactly the tests with an unacknowledged attempt, even when the error was swallowed", () => {
    const tmp = path.join(REPO_DIR, "tests", "results", "tmp", "money_guard_ts");
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    const configPath = path.join(tmp, "vitest.config.mjs");
    const outputPath = path.join(tmp, "report.json");
    writeFileSync(
      configPath,
      "export default " +
        JSON.stringify({
          root: APP_DIR,
          test: {
            environment: "node",
            include: ["tests/reader/fixtures/anthropicAttempt.fixture.ts"],
            setupFiles: ["tests/setup/noAnthropic.ts"],
          },
        }),
    );

    const vitestBin = path.join(APP_DIR, "node_modules", "vitest", "vitest.mjs");
    const result = spawnSync(
      process.execPath,
      [vitestBin, "run", "--config", configPath, "--reporter=json", `--outputFile=${outputPath}`],
      { cwd: APP_DIR, encoding: "utf8", timeout: 60_000, env: { ...process.env, ANTHROPIC_API_KEY: "" } },
    );
    expect(result.error).toBeUndefined();

    const report = JSON.parse(readFileSync(outputPath, "utf8")) as {
      testResults: { assertionResults: { title: string; status: string; failureMessages: string[] }[] }[];
    };
    const byTitle = new Map(report.testResults.flatMap((f) => f.assertionResults).map((a) => [a.title, a]));
    expect(byTitle.size).toBe(5);

    for (const title of ["FIXTURE swallows the blocked error", "FIXTURE swallows a blocked socket error"]) {
      const t = byTitle.get(title)!;
      expect(t.status).toBe("failed");
      const message = t.failureMessages.join("\n");
      expect(message).toContain(title); // the failure names the test
      expect(message).toContain("api.anthropic.com");
      expect(message).toContain("nothing was sent");
    }
    for (const title of [
      "FIXTURE makes no attempt",
      "FIXTURE acknowledges its attempt",
      "FIXTURE passes after an earlier violation",
    ]) {
      expect(byTitle.get(title)!.status).toBe("passed");
    }
    expect(result.status).not.toBe(0);

    rmSync(tmp, { recursive: true, force: true });
  }, 90_000);
});
