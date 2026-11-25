// Shared fixtures of the E2E_Suite. The `context` fixture installs the global `**/*` route that aborts every request whose
// host is not 127.0.0.1 or localhost and fails the test (and so the run) when there was one (Req 28.6).
import { test as base, expect } from "@playwright/test";
import { isLocalUrl } from "../scripts/screens";

export const test = base.extend({
  context: async ({ context }, use) => {
    const blocked: string[] = [];
    await context.route("**/*", (route) => {
      const url = route.request().url();
      if (isLocalUrl(url) || url.startsWith("data:") || url.startsWith("blob:")) return route.fallback();
      blocked.push(url);
      return route.abort();
    });
    await use(context);
    expect(blocked, "requests that left the local server").toEqual([]);
  },
});

export { expect };
