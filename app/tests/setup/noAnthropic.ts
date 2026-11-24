// Vitest setup file (registered in vitest.config.ts `setupFiles`): the test money guard.
//
// Every test run blocks connections to api.anthropic.com before any byte is sent, records the
// attempt with the current test name, and fails that test in `afterEach` (requirement 16.2).
// A test that triggers the guard on purpose (the meta-test) calls `acknowledgeAnthropicAttempts()`
// to take the recorded attempts, which clears them so the test itself can pass.
import { afterAll, afterEach, expect } from "vitest";
import {
  describeViolations,
  installNetworkGuard,
  ViolationLedger,
  type AnthropicAttempt,
  type NetworkGuard,
} from "./anthropicGuard";

const REGISTRY = Symbol.for("previous-occupants.noAnthropic");

interface Registry {
  guard: NetworkGuard;
  ledger: ViolationLedger;
}

const holder = globalThis as unknown as Record<symbol, Registry | undefined>;

function currentTestName(): string | null {
  try {
    return expect.getState().currentTestName ?? null;
  } catch {
    return null;
  }
}

function registry(): Registry {
  // Node built-ins outlive module resets and, without isolation, test files. Remove an earlier
  // guard first so wrappers never stack.
  holder[REGISTRY]?.guard.restore();
  const ledger = new ViolationLedger();
  const guard = installNetworkGuard({ ledger, getTestName: currentTestName });
  const created = { guard, ledger };
  holder[REGISTRY] = created;
  return created;
}

const shared = registry();

/** Attempts recorded and not yet acknowledged or reported. */
export function pendingAnthropicAttempts(): AnthropicAttempt[] {
  return shared.ledger.peek();
}

/**
 * Takes the recorded attempts and clears them. Only a test that triggers the guard on purpose
 * should call this. The attempts it returns no longer fail the test.
 */
export function acknowledgeAnthropicAttempts(): AnthropicAttempt[] {
  return shared.ledger.drain();
}

/**
 * What `afterEach` runs: throws, naming the test, when unacknowledged attempts exist. It clears
 * them first, so one violation fails only the test that made it.
 */
export function failOnAnthropicAttempts(): void {
  const attempts = shared.ledger.drain();
  if (attempts.length > 0) throw new Error(describeViolations(attempts));
}

afterEach(() => {
  failOnAnthropicAttempts();
});

afterAll(() => {
  failOnAnthropicAttempts();
});
