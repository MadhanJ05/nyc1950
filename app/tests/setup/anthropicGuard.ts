// Network guard core: blocks connections to api.anthropic.com before any byte is sent.
//
// No vitest imports here, so the offline CLI (`eval-reader.ts`, task 12.5) can reuse
// `installNetworkGuard` and the test setup file (`noAnthropic.ts`) can wrap it with hooks.
//
// It wraps `globalThis.fetch`, `net.Socket.prototype.connect` and `tls.connect`. A blocked
// attempt throws `AnthropicBlockedError` and is also written to a `ViolationLedger`, so the code
// under test cannot hide it by swallowing the error.
import net from "node:net";
import tls from "node:tls";

export const BLOCKED_HOSTS: readonly string[] = ["api.anthropic.com"];

export type GuardVia = "fetch" | "net.Socket.connect" | "tls.connect";

export interface AnthropicAttempt {
  /** Name of the test running at the time, or `null` when no test was running. */
  testName: string | null;
  host: string;
  via: GuardVia;
}

export class AnthropicBlockedError extends Error {
  readonly attempt: AnthropicAttempt;
  constructor(attempt: AnthropicAttempt) {
    const who = attempt.testName === null ? "outside a test" : `test "${attempt.testName}"`;
    super(
      `Blocked a connection to ${attempt.host} (via ${attempt.via}) from ${who}. ` +
        "Tests must never reach the Anthropic API: inject a mock ModelClient. No byte was sent.",
    );
    this.name = "AnthropicBlockedError";
    this.attempt = attempt;
  }
}

/** Records blocked attempts until they are reported (`drain`). */
export class ViolationLedger {
  private entries: AnthropicAttempt[] = [];
  record(attempt: AnthropicAttempt): void {
    this.entries.push(attempt);
  }
  /** Current recorded attempts (a copy). */
  peek(): AnthropicAttempt[] {
    return [...this.entries];
  }
  /** Returns the recorded attempts and clears them. */
  drain(): AnthropicAttempt[] {
    const out = this.entries;
    this.entries = [];
    return out;
  }
}

export function normalizeHost(host: unknown): string | null {
  if (typeof host !== "string" || host === "") return null;
  let h = host.trim().toLowerCase();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  while (h.endsWith(".")) h = h.slice(0, -1);
  return h === "" ? null : h;
}

/**
 * Host list that blocks every host. The offline Reader_Harness (`eval-reader.ts`, Req 14.2) passes it
 * as `hosts`, because it may make no network connection at all. The default stays Anthropic only.
 */
export const BLOCK_ALL_HOSTS: readonly string[] = ["*"];

export function isBlockedHost(host: unknown, blocked: readonly string[] = BLOCKED_HOSTS): boolean {
  const h = normalizeHost(host);
  return h !== null && (blocked.includes("*") || blocked.includes(h));
}

function hostFromFetchInput(input: unknown): string | null {
  try {
    if (typeof input === "string") return normalizeHost(new URL(input).hostname);
    if (input instanceof URL) return normalizeHost(input.hostname);
    if (input && typeof input === "object" && typeof (input as { url?: unknown }).url === "string") {
      return normalizeHost(new URL((input as { url: string }).url).hostname);
    }
  } catch {
    // A relative or malformed URL cannot name api.anthropic.com.
  }
  return null;
}

/** Hosts named by the arguments of `net.Socket#connect` or `tls.connect`. */
export function hostsFromConnectArgs(args: unknown[]): string[] {
  let first = args[0];
  if (Array.isArray(first)) first = first[0]; // node's internal normalized form: [options, cb]
  const out: (string | null)[] = [];
  if (first && typeof first === "object") {
    const o = first as { host?: unknown; hostname?: unknown; servername?: unknown };
    out.push(normalizeHost(o.host), normalizeHost(o.hostname), normalizeHost(o.servername));
  } else if (typeof args[1] === "string") {
    out.push(normalizeHost(args[1])); // (port, host, ...)
    if (args[2] && typeof args[2] === "object") out.push(normalizeHost((args[2] as { servername?: unknown }).servername));
  }
  return out.filter((h): h is string => h !== null);
}

export interface NetworkGuardOptions {
  /** Where attempts are recorded. A new private ledger by default. */
  ledger?: ViolationLedger;
  /** Name of the running test; `null` when none. */
  getTestName?: () => string | null;
  hosts?: readonly string[];
}

export interface NetworkGuard {
  ledger: ViolationLedger;
  /** Restores every wrapped function to what it was before this guard was installed. */
  restore(): void;
}

type Loose = Record<string, unknown>;

export function installNetworkGuard(options: NetworkGuardOptions = {}): NetworkGuard {
  const ledger = options.ledger ?? new ViolationLedger();
  const getTestName = options.getTestName ?? (() => null);
  const hosts = options.hosts ?? BLOCKED_HOSTS;

  const block = (host: string, via: GuardVia): AnthropicBlockedError => {
    const attempt: AnthropicAttempt = { testName: getTestName(), host, via };
    ledger.record(attempt);
    return new AnthropicBlockedError(attempt);
  };

  const patches: { target: Loose; key: string; original: unknown }[] = [];
  const patch = (target: object, key: string, make: (original: (...a: unknown[]) => unknown) => unknown) => {
    const t = target as Loose;
    const original = t[key] as (...a: unknown[]) => unknown;
    patches.push({ target: t, key, original });
    t[key] = make(original);
  };

  patch(globalThis, "fetch", (original) => {
    return function guardedFetch(this: unknown, ...args: unknown[]) {
      const host = hostFromFetchInput(args[0]);
      if (host !== null && isBlockedHost(host, hosts)) return Promise.reject(block(host, "fetch"));
      return original.apply(this, args);
    };
  });

  patch(net.Socket.prototype, "connect", (original) => {
    return function guardedConnect(this: unknown, ...args: unknown[]) {
      const named = hostsFromConnectArgs(args);
      let host = named.find((h) => isBlockedHost(h, hosts));
      // With "block all", a TCP connect that names no host (node then uses localhost) is blocked too.
      // A connect to a local socket path is not a network connection.
      const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
      const isPath =
        typeof first === "string" ||
        (first !== null && typeof first === "object" && typeof (first as { path?: unknown }).path === "string");
      if (host === undefined && named.length === 0 && hosts.includes("*") && !isPath) host = "localhost";
      if (host !== undefined) throw block(host, "net.Socket.connect");
      return original.apply(this, args);
    };
  });

  patch(tls, "connect", (original) => {
    return function guardedTlsConnect(this: unknown, ...args: unknown[]) {
      const host = hostsFromConnectArgs(args).find((h) => isBlockedHost(h, hosts));
      if (host !== undefined) throw block(host, "tls.connect");
      return original.apply(this, args);
    };
  });

  return {
    ledger,
    restore() {
      for (const p of patches.reverse()) p.target[p.key] = p.original;
      patches.length = 0;
    },
  };
}

/** Message of the failure that `afterEach` raises for recorded attempts. */
export function describeViolations(attempts: AnthropicAttempt[]): string {
  const lines = attempts.map(
    (a) => `  - ${a.testName === null ? "(no test running)" : `test "${a.testName}"`}: ${a.host} via ${a.via}`,
  );
  return (
    `A test tried to reach api.anthropic.com (blocked, nothing was sent). The test is failed even if the code ` +
    `under test swallowed the error:\n${lines.join("\n")}`
  );
}
