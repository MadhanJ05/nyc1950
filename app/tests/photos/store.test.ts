// The Photo_Store (nyc-map task 23.1; Req 62.7, 62.8): memory and Upstash REST, with a mocked fetch only.
import { describe, expect, it, vi } from "vitest";
import { MemoryPhotoStore, NONE, NONE_TTL_S, UpstashPhotoStore } from "@/lib/photos/store";

const IO = "IO_eba6192b-412f-4a5d-83bc-8d1351c9e435";
const TOKEN = "fake-token-for-tests";
const URL_ = "https://example-store.invalid";

function reply(result: unknown, status = 200): Response {
  return new Response(JSON.stringify(result), { status, headers: { "Content-Type": "application/json" } });
}

describe("MemoryPhotoStore", () => {
  it("keeps a record, forgets 'none' after 30 days, counts per day", async () => {
    let now = 0;
    const s = new MemoryPhotoStore(() => now);
    expect(await s.getRecord("1004480021")).toBeNull();
    await s.putRecord("1004480021", IO);
    await s.putRecord("1004127501", NONE);
    expect(await s.getRecord("1004480021")).toBe(IO);
    expect(await s.getRecord("1004127501")).toBe(NONE);
    now = NONE_TTL_S * 1000 + 1;
    expect(await s.getRecord("1004127501")).toBeNull();
    expect(await s.getRecord("1004480021")).toBe(IO);
    expect(await s.countFetch("2026-11-30")).toBe(1);
    expect(await s.countFetch("2026-11-30")).toBe(2);
    expect(await s.countFetch("2026-12-01")).toBe(1);
  });
});

describe("UpstashPhotoStore", () => {
  it("sends GET, SET and the day count to the REST API under ph:v2:", async () => {
    const calls: { url: string; body: unknown; auth: string | null }[] = [];
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      calls.push({ url: String(input), body, auth: new Headers(init?.headers).get("authorization") });
      if (String(input).endsWith("/pipeline")) return reply([{ result: 7 }, { result: 1 }]);
      return reply({ result: Array.isArray(body) && body[0] === "GET" ? IO : "OK" });
    });
    const s = new UpstashPhotoStore(URL_ + "/", TOKEN, { fetch: fetch as unknown as typeof globalThis.fetch });
    expect(await s.getRecord("1004480021")).toBe(IO);
    await s.putRecord("1004480021", IO);
    await s.putRecord("1004127501", NONE);
    expect(await s.countFetch("2026-11-30")).toBe(7);
    expect(calls.map((c) => [c.url, c.body])).toEqual([
      [URL_, ["GET", "ph:v2:io:1004480021"]],
      [URL_, ["SET", "ph:v2:io:1004480021", IO]],
      [URL_, ["SET", "ph:v2:io:1004127501", NONE, "EX", String(NONE_TTL_S)]],
      [`${URL_}/pipeline`, [["INCR", "ph:v2:day:2026-11-30"], ["EXPIRE", "ph:v2:day:2026-11-30", "172800"]]],
    ]);
    expect(calls.every((c) => c.auth === `Bearer ${TOKEN}`)).toBe(true);
  });

  it("treats a failed read as a miss, drops a failed write and counts in memory when the store is down", async () => {
    const fetch = vi.fn(async () => reply({ error: "down" }, 500));
    const s = new UpstashPhotoStore(URL_, TOKEN, { fetch: fetch as unknown as typeof globalThis.fetch });
    expect(await s.getRecord("1004480021")).toBeNull();
    await expect(s.putRecord("1004480021", IO)).resolves.toBeUndefined();
    expect(await s.countFetch("2026-11-30")).toBe(1);
    expect(await s.countFetch("2026-11-30")).toBe(2);
    const thrown = vi.fn(async () => {
      throw new Error(`connect failed ${URL_} ${TOKEN}`);
    });
    const t = new UpstashPhotoStore(URL_, TOKEN, { fetch: thrown as unknown as typeof globalThis.fetch });
    expect(await t.getRecord("1004480021")).toBeNull();
    expect(await t.countFetch("2026-11-30")).toBe(1);
  });
});
