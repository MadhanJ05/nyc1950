// Vitest setup file (registered in vitest.config.ts `setupFiles`, before noAnthropic.ts): the NYC network guard.
//
// No test may call the Upstream_Tile_Service (nyc-map Req 11.8, 34.4). Any `fetch` whose URL host is
// api.nyc.gov is rejected before anything is sent, recorded with the current test name, and fails that
// test in `afterEach`, even when the code under test swallows the error. Raw `net`/`tls` connections to
// api.nyc.gov are blocked the same way.
//
// Mocked fetch. A test that installs its own fetch would otherwise bypass a wrapper around the original.
// So `vi.stubGlobal("fetch", fn)` and `vi.spyOn(globalThis, "fetch")` are patched to install a transparent
// Proxy of the mock: the Proxy checks the host, then calls the mock. Every property (`mock.calls`,
// `mockImplementation`, ...) goes to the mock, so `expect(fetch).toHaveBeenCalled()` still works.
// A plain `globalThis.fetch = fn` assignment is left alone: the money-guard meta-test needs exact identity
// after its own assignments. The net/tls guard still stops such a fetch from reaching the network.
//
// noAnthropic.ts is unchanged and keeps its own guard. This file is listed first, so its fetch wrapper sits
// inside noAnthropic's and survives noAnthropic's restore-and-reinstall when globals outlive a test file.
import net from "node:net";
import tls from "node:tls";
import { afterAll, afterEach, expect, vi } from "vitest";
import { hostsFromConnectArgs, normalizeHost } from "./anthropicGuard";

export const NYC_BLOCKED_HOST = "api.nyc.gov";
/** Also blocked (nyc-map task 23): the Municipal Archives' photo portal, which only the Photo_Recorder may reach. */
export const ARCHIVES_BLOCKED_HOST = "nycrecords.access.preservica.com";
/** Also blocked (nyc-map task 27): NYC Planning Labs GeoSearch, the Borough_Lot lookup of a tap outside Manhattan. */
export const GEOSEARCH_BLOCKED_HOST = "geosearch.planninglabs.nyc";
const BLOCKED_HOSTS: ReadonlySet<string> = new Set([NYC_BLOCKED_HOST, ARCHIVES_BLOCKED_HOST, GEOSEARCH_BLOCKED_HOST]);

export type NycGuardVia = "fetch" | "net.Socket.connect" | "tls.connect";

export interface NycAttempt {
  /** Name of the test running at the time, or `null` when no test was running. */
  testName: string | null;
  url: string;
  via: NycGuardVia;
}

export class NycApiBlockedError extends Error {
  readonly attempt: NycAttempt;
  constructor(attempt: NycAttempt) {
    const who = attempt.testName === null ? "outside a test" : `test "${attempt.testName}"`;
    super(
      `Blocked a request to ${attempt.url} (via ${attempt.via}) from ${who}. ` +
        "Tests must never reach api.nyc.gov or the Municipal Archives: use the fixture sets or a mock upstream. Nothing was sent.",
    );
    this.name = "NycApiBlockedError";
    this.attempt = attempt;
  }
}

const REGISTRY = Symbol.for("previous-occupants.noNycApi");
const PATCHED_VI = Symbol.for("previous-occupants.noNycApi.vi");

interface Registry {
  attempts: NycAttempt[];
  /** Proxies this guard installed over mocked fetches, so a mock is never wrapped twice. */
  proxies: WeakSet<object>;
  /** Wraps a mocked fetch in the host-checking Proxy. */
  guardMock(mock: unknown): unknown;
}

const holder = globalThis as unknown as Record<symbol, unknown>;

function currentTestName(): string | null {
  try {
    return expect.getState().currentTestName ?? null;
  } catch {
    return null;
  }
}

/** The URL of a `fetch` input (string, URL or Request), or `null` when it has none. */
export function urlFromFetchInput(input: unknown): URL | null {
  try {
    if (typeof input === "string") return new URL(input);
    if (input instanceof URL) return input;
    if (input && typeof input === "object" && typeof (input as { url?: unknown }).url === "string") {
      return new URL((input as { url: string }).url);
    }
  } catch {
    // A relative or malformed URL cannot name api.nyc.gov.
  }
  return null;
}

export function isNycHost(host: unknown): boolean {
  return BLOCKED_HOSTS.has(normalizeHost(host) as string);
}

function install(): Registry {
  // Installed once per realm: when globals outlive a test file, the first guard is reused, not stacked.
  const existing = holder[REGISTRY] as Registry | undefined;
  if (existing) return existing;
  const reg: Registry = { attempts: [], proxies: new WeakSet(), guardMock: (m) => m };
  holder[REGISTRY] = reg;

  const block = (url: string, via: NycGuardVia): NycApiBlockedError => {
    const attempt: NycAttempt = { testName: currentTestName(), url, via };
    reg.attempts.push(attempt);
    return new NycApiBlockedError(attempt);
  };

  /** Rejects a fetch to api.nyc.gov; returns `null` to let the call through. */
  const check = (input: unknown): Promise<never> | null => {
    const url = urlFromFetchInput(input);
    return url !== null && isNycHost(url.hostname) ? Promise.reject(block(url.href, "fetch")) : null;
  };

  const realFetch = globalThis.fetch;
  globalThis.fetch = function guardedFetch(this: unknown, ...args: Parameters<typeof fetch>) {
    return check(args[0]) ?? realFetch.apply(this, args);
  } as typeof fetch;

  const realConnect = net.Socket.prototype.connect as (...a: unknown[]) => unknown;
  net.Socket.prototype.connect = function guardedConnect(this: unknown, ...args: unknown[]) {
    const host = hostsFromConnectArgs(args).find(isNycHost);
    if (host !== undefined) throw block(host, "net.Socket.connect");
    return realConnect.apply(this, args);
  } as typeof net.Socket.prototype.connect;

  const realTlsConnect = tls.connect as (...a: unknown[]) => unknown;
  (tls as { connect: unknown }).connect = function guardedTlsConnect(this: unknown, ...args: unknown[]) {
    const host = hostsFromConnectArgs(args).find(isNycHost);
    if (host !== undefined) throw block(host, "tls.connect");
    return realTlsConnect.apply(this, args);
  };

  reg.guardMock = (mock: unknown): unknown => {
    if (typeof mock !== "function" || reg.proxies.has(mock)) return mock;
    const proxy = new Proxy(mock, {
      apply(target, thisArg, args: unknown[]) {
        return check(args[0]) ?? Reflect.apply(target, thisArg, args);
      },
    });
    reg.proxies.add(proxy);
    return proxy;
  };
  reg.proxies.add(globalThis.fetch);
  return reg;
}

/** vi.stubGlobal / vi.spyOn on fetch: the mock gets the same host check. Once per `vi` object. */
function patchVi(reg: Registry): void {
  const viObj = vi as unknown as Record<string | symbol, unknown>;
  if (viObj[PATCHED_VI]) return;
  viObj[PATCHED_VI] = true;
  const stubGlobal = vi.stubGlobal.bind(vi);
  viObj.stubGlobal = (name: string | symbol | number, value: unknown) => {
    stubGlobal(name, value);
    if (name === "fetch") {
      const desc = Object.getOwnPropertyDescriptor(globalThis, "fetch")!;
      Object.defineProperty(globalThis, "fetch", { ...desc, value: reg.guardMock(value) });
    }
    return vi;
  };
  const spyOn = vi.spyOn.bind(vi) as (...a: unknown[]) => unknown;
  viObj.spyOn = (object: unknown, key: unknown, ...rest: unknown[]) => {
    const spy = spyOn(object, key, ...rest);
    if (object === globalThis && key === "fetch" && rest[0] === undefined && globalThis.fetch === spy) {
      globalThis.fetch = reg.guardMock(spy) as typeof fetch;
    }
    return spy;
  };
}

const shared = install();
patchVi(shared);

/** Attempts recorded and not yet acknowledged or reported. */
export function pendingNycAttempts(): NycAttempt[] {
  return [...shared.attempts];
}

/** Takes the recorded attempts and clears them. Only a test that triggers the guard on purpose calls this. */
export function acknowledgeNycAttempts(): NycAttempt[] {
  return shared.attempts.splice(0);
}

/** What `afterEach` runs: throws, naming the test, when unacknowledged attempts exist, and clears them. */
export function failOnNycAttempts(): void {
  const attempts = shared.attempts.splice(0);
  if (attempts.length === 0) return;
  const lines = attempts.map(
    (a) => `  - ${a.testName === null ? "(no test running)" : `test "${a.testName}"`}: ${a.url} via ${a.via}`,
  );
  throw new Error(
    "A test tried to reach api.nyc.gov (blocked, nothing was sent). The test is failed even if the code " +
      `under test swallowed the error:\n${lines.join("\n")}`,
  );
}

afterEach(() => {
  failOnNycAttempts();
});

afterAll(() => {
  failOnNycAttempts();
});
