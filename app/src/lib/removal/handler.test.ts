// Removal_Route tests (experience Req 21.2, 21.3, 21.4, 21.5, 21.7, 28.3). Memory store only: no network, no Upstash.
import { describe, expect, it } from "vitest";
import type { PageIndex } from "../reader/pageIndex";
import { MemoryKv } from "../reader/kv/memory";
import { bindRemoval } from "./bind";
import { clientKey } from "./clientKey";
import { handleRemoval, type RemovalDeps, type RemovalLogCode } from "./handler";
import { clientBucketKey, dayKey, REMOVAL_TTL_SEC, requestKey, utcDay } from "./store";

const SECRET = "test-only-not-a-real-secret";
const T0 = Date.UTC(2026, 5, 1, 12, 0, 0);
const IP = "203.0.113.77";

const pageIndex: PageIndex = {
  has: () => true,
  pages: () => [],
  page: (ed, file) => (ed === "31-533" && file === "page7.jpg" ? ({ ed, file } as never) : undefined),
};

interface Rig {
  kv: MemoryKv;
  deps: RemovalDeps;
  logs: unknown[];
  setNow(ms: number): void;
}

function rig(overrides: Partial<RemovalDeps> = {}): Rig {
  let t = T0;
  const kv = new MemoryKv(() => t);
  const logs: unknown[] = [];
  let n = 0;
  const deps = bindRemoval(
    {},
    {
      store: kv,
      secret: SECRET,
      pageIndex: async () => pageIndex,
      now: () => t,
      randomId: () => `id-${++n}`,
      log: (e) => logs.push(e),
      ...overrides,
    },
  );
  if (deps === null) throw new Error("bindRemoval returned null");
  return { kv, deps, logs, setNow: (ms) => (t = ms) };
}

const good = { type: "remove", url: "/report/31-533/page7.jpg/3", ed: "31-533", file: "page7.jpg", line: 3, message: "Please remove.", contact: "" };

function post(body: unknown, ip: string | null = IP, headers: Record<string, string> = {}): Request {
  const h: Record<string, string> = { "content-type": "application/json", ...headers };
  if (ip !== null) h["x-real-ip"] = ip;
  return new Request("http://localhost/api/removal", { method: "POST", headers: h, body: typeof body === "string" ? body : JSON.stringify(body) });
}

describe("Removal_Route validation (21.3)", () => {
  it("accepts a valid request with 202 {ok:true} and stores it", async () => {
    const r = rig();
    const res = await handleRemoval(post(good), r.deps);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await r.kv.get(requestKey(utcDay(T0), 1))).toContain('"id":"id-1"');
  });

  const cases: [string, Record<string, unknown>, string[]][] = [
    ["bad type", { ...good, type: "delete" }, ["type"]],
    ["empty url", { ...good, url: "" }, ["url"]],
    ["url over 300", { ...good, url: "x".repeat(301) }, ["url"]],
    ["non-string message", { ...good, message: 5 }, ["message"]],
    ["message over 2000", { ...good, message: "m".repeat(2001) }, ["message"]],
    ["contact over 200", { ...good, contact: "c".repeat(201) }, ["contact"]],
    ["malformed ED", { ...good, ed: "abc" }, ["ed"]],
    ["line 0", { ...good, line: 0 }, ["line"]],
    ["line 31", { ...good, line: 31 }, ["line"]],
    ["partial page (ed only)", { type: "error", url: "/x", ed: "31-533", message: "" }, ["file", "line"]],
    ["several fields, fixed order", { ...good, type: 1, url: "", line: 99 }, ["type", "url", "line"]],
  ];
  for (const [name, body, fields] of cases) {
    it(`400 names the invalid field(s): ${name}`, async () => {
      const r = rig();
      const res = await handleRemoval(post(body), r.deps);
      expect(res.status).toBe(400);
      const j = (await res.json()) as { error: string; invalid_fields: string[] };
      expect(j.error).toBe("invalid_request");
      expect(j.invalid_fields).toEqual(fields);
      expect(await r.kv.get(dayKey(utcDay(T0)))).toBeNull();
    });
  }

  it("accepts a request with no page fields", async () => {
    const r = rig();
    const res = await handleRemoval(post({ type: "error", url: "/lookup", message: "" }), r.deps);
    expect(res.status).toBe(202);
  });

  it("400 when ED, file and line are not in the Page_Index", async () => {
    const r = rig();
    const res = await handleRemoval(post({ ...good, file: "nope.jpg" }), r.deps);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { invalid_fields: string[] }).invalid_fields).toEqual(["ed", "file", "line"]);
    expect(await r.kv.get(dayKey(utcDay(T0)))).toBeNull();
  });

  it("400 for wrong content type, bad JSON and a body over 8,192 bytes", async () => {
    const r = rig();
    for (const req of [
      post(good, IP, { "content-type": "text/plain" }),
      post("{not json"),
      post({ ...good, message: "m".repeat(9000) }),
    ]) {
      const res = await handleRemoval(req, r.deps);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { invalid_fields: string[] }).invalid_fields).toEqual([]);
    }
    expect(await r.kv.get(dayKey(utcDay(T0)))).toBeNull();
  });
});

describe("Removal_Route honeypot (21.4)", () => {
  it("answers 202 {ok:true} and stores nothing, even when other fields are invalid", async () => {
    for (const body of [{ ...good, website: "http://spam.example" }, { type: "bogus", website: "x" }]) {
      const r = rig();
      const res = await handleRemoval(post(body), r.deps);
      expect(res.status).toBe(202);
      expect(await res.json()).toEqual({ ok: true });
      expect(await r.kv.get(dayKey(utcDay(T0)))).toBeNull();
      expect(await r.kv.get(requestKey(utcDay(T0), 1))).toBeNull();
      expect(await r.kv.get(clientBucketKey(clientKey(IP, SECRET), T0))).toBeNull();
      expect(r.logs).toEqual([{ code: "honeypot", ms: 0 }]);
    }
  });

  it("an empty honeypot does not trigger it", async () => {
    const r = rig();
    const res = await handleRemoval(post({ ...good, website: "" }), r.deps);
    expect(res.status).toBe(202);
    expect(await r.kv.get(requestKey(utcDay(T0), 1))).not.toBeNull();
  });
});

describe("Removal_Route abuse limits (21.5)", () => {
  it("answers 429 to the 6th request from one client in 10 minutes", async () => {
    const r = rig();
    for (let i = 0; i < 5; i++) expect((await handleRemoval(post(good), r.deps)).status).toBe(202);
    const res = await handleRemoval(post(good), r.deps);
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: "rate_limited" });
    expect(await r.kv.get(dayKey(utcDay(T0)))).toBe("5"); // the refused request is not stored
    expect(await r.kv.get(requestKey(utcDay(T0), 6))).toBeNull();
    // another client is unaffected
    expect((await handleRemoval(post(good, "198.51.100.9"), r.deps)).status).toBe(202);
  });

  it("the client counter expires after 600 seconds", async () => {
    const r = rig();
    const key = clientBucketKey(clientKey(IP, SECRET), T0);
    await handleRemoval(post(good), r.deps);
    expect(await r.kv.get(key)).toBe("1");
    r.setNow(T0 + 599_000);
    expect(await r.kv.get(key)).toBe("1");
    r.setNow(T0 + 600_000);
    expect(await r.kv.get(key)).toBeNull();
  });

  it("answers 429 to the 101st request of the day, whoever sends it", async () => {
    const r = rig();
    for (let i = 0; i < 100; i++) {
      const res = await handleRemoval(post(good, `192.0.2.${i}`), r.deps);
      expect(res.status).toBe(202);
    }
    const res = await handleRemoval(post(good, "192.0.2.200"), r.deps);
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: "rate_limited" });
    expect(await r.kv.get(dayKey(utcDay(T0)))).toBe("100");
    expect(await r.kv.get(requestKey(utcDay(T0), 101))).toBeNull();
  });

  it("two simultaneous requests from one client at its limit do not both pass", async () => {
    const r = rig();
    for (let i = 0; i < 4; i++) expect((await handleRemoval(post(good), r.deps)).status).toBe(202);
    const statuses = (await Promise.all([handleRemoval(post(good), r.deps), handleRemoval(post(good), r.deps)])).map((x) => x.status).sort();
    expect(statuses).toEqual([202, 429]);
    expect(await r.kv.get(dayKey(utcDay(T0)))).toBe("5");
    expect(await r.kv.get(clientBucketKey(clientKey(IP, SECRET), T0))).toBe("5"); // the refused one was given back
  });

  it("two simultaneous requests at the day limit do not both pass, and the numbering has no gap", async () => {
    const r = rig();
    for (let i = 0; i < 99; i++) expect((await handleRemoval(post(good, `192.0.2.${i}`), r.deps)).status).toBe(202);
    const statuses = (await Promise.all([handleRemoval(post(good, "192.0.2.201"), r.deps), handleRemoval(post(good, "192.0.2.202"), r.deps)])).map((x) => x.status).sort();
    expect(statuses).toEqual([202, 429]);
    expect(await r.kv.get(dayKey(utcDay(T0)))).toBe("100");
    expect(await r.kv.get(requestKey(utcDay(T0), 100))).not.toBeNull();
    expect(await r.kv.get(requestKey(utcDay(T0), 101))).toBeNull();
  });

  it("the day limit starts over on the next UTC day", async () => {
    const r = rig();
    for (let i = 0; i < 100; i++) await handleRemoval(post(good, `192.0.2.${i}`), r.deps);
    r.setNow(Date.UTC(2026, 5, 2, 0, 0, 1));
    expect((await handleRemoval(post(good, "192.0.2.250"), r.deps)).status).toBe(202);
  });
});

describe("Removal_Route without its secret (21.7)", () => {
  it("answers 503 and stores nothing when REMOVAL_HASH_SECRET is missing", async () => {
    const r = rig({ secret: undefined });
    const res = await handleRemoval(post(good), r.deps);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: "removal_unavailable" });
    expect(await r.kv.get(dayKey(utcDay(T0)))).toBeNull();
    expect(r.logs).toEqual([{ code: "removal_unavailable", ms: 0 }]);
  });

  it("answers 503 when no store is bound (null deps)", async () => {
    const res = await handleRemoval(post(good), null);
    expect(res.status).toBe(503);
  });

  it("answers 503 when the store fails, without reporting why", async () => {
    const r = rig();
    const broken = { ...r.deps, store: { ...r.kv, incrBy: async () => { throw new Error("secret-detail 203.0.113.77"); } } as never };
    const res = await handleRemoval(post(good), broken);
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain("secret-detail");
  });
});

describe("Removal_Route retention (21.2)", () => {
  it("keeps a stored request for 90 days and then it expires", async () => {
    expect(REMOVAL_TTL_SEC).toBe(90 * 86400);
    const r = rig();
    await handleRemoval(post(good), r.deps);
    const key = requestKey(utcDay(T0), 1);
    r.setNow(T0 + REMOVAL_TTL_SEC * 1000 - 1000);
    expect(await r.kv.get(key)).not.toBeNull();
    r.setNow(T0 + REMOVAL_TTL_SEC * 1000);
    expect(await r.kv.get(key)).toBeNull();
  });

  it("stores no IP, client key or hash in the request", async () => {
    const r = rig();
    await handleRemoval(post(good), r.deps);
    const stored = (await r.kv.get(requestKey(utcDay(T0), 1))) as string;
    expect(Object.keys(JSON.parse(stored)).sort()).toEqual(
      ["contact", "created", "ed", "file", "id", "line", "message", "type", "url", "v"].sort(),
    );
    expect(stored).not.toContain(IP);
    expect(stored).not.toContain(clientKey(IP, SECRET));
  });
});

describe("Removal_Route logs and responses (28.3)", () => {
  it("logs only {code, ms}, and nothing contains the IP or client key", async () => {
    const r = rig();
    const key = clientKey(IP, SECRET);
    const seen: string[] = [];
    const codes: RemovalLogCode[] = [];
    const reqs: Request[] = [
      post(good),
      post({ ...good, type: "x" }),
      post({ ...good, website: "spam" }),
      ...Array.from({ length: 5 }, () => post(good)), // pushes this client over its limit
      post(good, IP, { "x-forwarded-for": "198.51.100.1" }),
    ];
    for (const req of reqs) {
      const res = await handleRemoval(req, r.deps);
      seen.push(res.status.toString(), await res.text());
    }
    const unavailable = rig({ secret: undefined });
    seen.push(await (await handleRemoval(post(good), unavailable.deps)).text());
    for (const l of [...r.logs, ...unavailable.logs]) {
      expect(Object.keys(l as object).sort()).toEqual(["code", "ms"]);
      codes.push((l as { code: RemovalLogCode }).code);
    }
    expect(codes).toEqual(expect.arrayContaining(["accepted", "invalid_request", "honeypot", "rate_limited", "removal_unavailable"]));
    const everything = JSON.stringify([seen, r.logs, unavailable.logs]);
    expect(everything).not.toContain(IP);
    expect(everything).not.toContain(key);
    expect(everything).not.toContain(SECRET);
    expect(everything).not.toContain("198.51.100.1");
  });
});
