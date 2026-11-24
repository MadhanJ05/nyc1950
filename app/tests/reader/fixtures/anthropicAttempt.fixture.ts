// Run only by moneyGuard.test.ts, in a child vitest process (this file is not matched by the
// normal `include`). Each test makes a blocked attempt on purpose; the parent checks which ones
// the setup file's afterEach failed. The guard is asserted to be installed before any attempt.
import net from "node:net";
import { beforeAll, expect, it } from "vitest";
import tls from "node:tls";
import { acknowledgeAnthropicAttempts } from "../../setup/noAnthropic";

beforeAll(() => {
  expect(globalThis.fetch.name).toBe("guardedFetch");
  expect(net.Socket.prototype.connect.name).toBe("guardedConnect");
  expect(tls.connect.name).toBe("guardedTlsConnect");
});

it("FIXTURE swallows the blocked error", async () => {
  try {
    await fetch("https://api.anthropic.com/v1/messages", { method: "POST", body: "{}" });
  } catch {
    // The code under test hides the failure. The test must still fail.
  }
});

it("FIXTURE swallows a blocked socket error", () => {
  try {
    new net.Socket().connect(443, "api.anthropic.com");
  } catch {
    // swallowed
  }
});

it("FIXTURE makes no attempt", () => {
  expect(1 + 1).toBe(2);
});

it("FIXTURE acknowledges its attempt", async () => {
  await fetch("https://api.anthropic.com/v1/messages").catch(() => undefined);
  expect(acknowledgeAnthropicAttempts()).toHaveLength(1);
});

it("FIXTURE passes after an earlier violation", () => {
  expect(true).toBe(true);
});
