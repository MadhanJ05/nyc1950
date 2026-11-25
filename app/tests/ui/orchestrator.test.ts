// @vitest-environment jsdom
// Example tests of the Lookup_Orchestrator (experience spec task 3.11). The fetch, sleep and clock are fakes: no
// network, no real timer. jsdom is only here to watch Storage and document.cookie.
//
// Validates: Requirements 5.3, 5.4, 5.6, 5.8, 5.11, 16.4, 28.1 (and 5.1, 5.2, 5.5, 5.7 on the way).
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSearch,
  parseAddress,
  READ_SLICE,
  REQUEST_TIMEOUT_MS,
  RETRY_DELAY_MS,
  type FetchInit,
  type SearchInput,
  type SearchState,
} from "../../src/lib/ui/orchestrator";

afterEach(() => vi.restoreAllMocks());

// ---------- fakes ----------

interface Call {
  url: string;
  body: Record<string, unknown>;
  signal: AbortSignal;
}
type Reply = Response | Error | Promise<Response>;
type Script = Record<string, Reply[] | ((call: Call, n: number) => Reply)>;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function harness(script: Script) {
  const calls: Call[] = [];
  const counts: Record<string, number> = {};
  let inFlight = 0;
  let maxInFlight = 0;
  const sleeps: number[] = [];
  const timeoutTimers: { resolve: () => void; signal: AbortSignal | undefined }[] = [];

  const fetch = async (url: string, init: FetchInit): Promise<Response> => {
    const call: Call = { url, body: JSON.parse(init.body) as Record<string, unknown>, signal: init.signal };
    calls.push(call);
    const n = (counts[url] = (counts[url] ?? 0) + 1);
    const s = script[url];
    const reply = typeof s === "function" ? s(call, n) : s?.[Math.min(n, s.length) - 1];
    if (reply === undefined) throw new Error(`no scripted reply for ${url}`);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      if (reply instanceof Error) throw reply;
      return await reply;
    } finally {
      inFlight--;
    }
  };
  // The 65 s timeout timers wait for the test to fire them; every other sleep (the 2 s retry pause) is instant.
  const sleep = (ms: number, signal?: AbortSignal): Promise<void> => {
    sleeps.push(ms);
    if (ms !== REQUEST_TIMEOUT_MS) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      timeoutTimers.push({ resolve, signal });
      signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
  };
  let clock = 1_000;
  const now = () => (clock += 10);
  const states: SearchState[] = [];
  const start = (input: SearchInput) => createSearch(input, { fetch, sleep, now }, (s) => states.push(s));
  return {
    start,
    calls,
    states,
    sleeps,
    timeoutTimers,
    urls: () => calls.map((c) => c.url),
    maxInFlight: () => maxInFlight,
  };
}

// ---------- canned bodies ----------

const cand = (ed: string) => ({ ed, quality: "exact", reason: null, basis: "contains", confidence: "high", distance_m: 0, sides: [`${ed} side`], geometry: null, notes: [] });
const resolveOk = (eds: string[]) => ({
  status: eds.length === 1 ? "confident" : "candidates",
  city: "manhattan",
  candidates: eds.map(cand),
  candidate_total: eds.length,
  side_point: null,
  tie_break: "none",
  address_exists_today: true,
  map_position: null,
  message: "",
});
const files = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}-${i + 1}.jpg`);
const progress = (ed: string, scanned: number, total: number, finished = false) => ({
  eds: [{ ed, page_total: total, scanned, complete: scanned === total, failed: [] }],
  matches_found: finished ? 1 : 0,
  current_ed: ed,
  finished,
});
const result = (outcome: string) => ({ outcome, message: "", candidate_eds: ["31-533"], matches: [], unchecked_pages: [] });
const started = (ed: string, pages: string[]) => ({
  lookup_id: "L1",
  eds: [{ ed, page_count: 6, pages }],
  next: { ed, pages: pages.slice(0, 3) },
});

const ADDRESS: SearchInput = { address: "74 E 7th St", city: "Manhattan" };

// ---------- tests ----------

describe("Lookup_Orchestrator: a `found` search", () => {
  const pages = files("p", 6);
  const plan = files("r", 6);

  const script = (): Script => ({
    "/api/resolve": [json(resolveOk(["31-533", "31-534", "31-535", "31-536", "31-537"]))],
    "/api/reader/lookup": [json(started("31-533", pages))],
    "/api/reader/scan": [
      json({ lookup_id: "L1", progress: progress("31-533", 3, 6), next: { ed: "31-533", pages: pages.slice(3) }, notices: [] }),
      json({ lookup_id: "L1", progress: progress("31-533", 6, 6, true), next: null, notices: [], read_plan: plan, result: result("found") }),
    ],
    "/api/reader/read": [
      json({ lookup_id: "L1", remaining: plan.slice(4), notices: [], result: result("found") }),
      json({ lookup_id: "L1", remaining: [], notices: ["cap_calls"], result: result("found") }),
    ],
  });

  it("sends resolve, lookup, scans and reads in order, one request at a time", async () => {
    const h = harness(script());
    const search = h.start(ADDRESS);
    const last = await search.done;

    expect(h.urls()).toEqual([
      "/api/resolve",
      "/api/reader/lookup",
      "/api/reader/scan",
      "/api/reader/scan",
      "/api/reader/read",
      "/api/reader/read",
    ]);
    expect(h.maxInFlight()).toBe(1);
    expect(h.calls[0].body).toEqual({ address: "74 E 7th St", city: "Manhattan" });
    expect(last.phase).toBe("done");
    expect(last.result?.outcome).toBe("found");
    expect(last.service).toBeNull();
    expect(h.sleeps).not.toContain(RETRY_DELAY_MS); // no retry happened
  });

  it("sends the parsed house and street, the resolved city and every Candidate ED in order, no cut to 4 (Req 5.2, 36.3)", async () => {
    const h = harness(script());
    await h.start(ADDRESS).done;
    expect(h.calls[1].body).toEqual({
      house_number: "74",
      street: "E 7th St",
      city: "manhattan",
      eds: ["31-533", "31-534", "31-535", "31-536", "31-537"],
    });
  });

  it("scans exactly the pages of each `next` batch (Req 5.3)", async () => {
    const h = harness(script());
    await h.start(ADDRESS).done;
    const scans = h.calls.filter((c) => c.url === "/api/reader/scan");
    expect(scans.map((c) => c.body)).toEqual([
      { lookup_id: "L1", pages: pages.slice(0, 3) },
      { lookup_id: "L1", pages: pages.slice(3) },
    ]);
  });

  it("reads the read plan in slices of 4, then the `remaining` pages (Req 5.4)", async () => {
    const h = harness(script());
    await h.start(ADDRESS).done;
    const reads = h.calls.filter((c) => c.url === "/api/reader/read");
    expect(READ_SLICE).toBe(4);
    expect(reads.map((c) => c.body)).toEqual([
      { lookup_id: "L1", pages: plan.slice(0, 4) },
      { lookup_id: "L1", pages: plan.slice(4) },
    ]);
  });

  it("emits the phases, the in-flight scan pages, the ledger and the collected notices", async () => {
    const h = harness(script());
    const last = await h.start(ADDRESS).done;
    const phases = h.states.map((s) => s.phase).filter((p, i, a) => a[i - 1] !== p);
    expect(phases).toEqual(["resolving", "starting", "scanning", "reading", "done"]);
    expect(h.states.some((s) => s.inFlight.join() === pages.slice(0, 3).join())).toBe(true);
    expect(h.states.some((s) => s.inFlight.join() === pages.slice(3).join())).toBe(true);
    expect(last.inFlight).toEqual([]);
    expect(h.states.find((s) => s.phase === "scanning")?.ledger).toMatchObject({ ed: "31-533", scanned: 0, total: 6, sides: ["31-533 side"], edIndex: 1, read: 0, etaSeconds: null });
    expect(last.notices).toEqual(["cap_calls"]);
    expect(new Set(h.states.map((s) => s.searchId)).size).toBe(1);
  });

  it("ends with the scan result when there is no read plan (Req 5.5)", async () => {
    const s = script();
    s["/api/reader/scan"] = [
      json({ lookup_id: "L1", progress: progress("31-533", 6, 6, true), next: null, notices: [], result: result("not_found") }),
    ];
    const h = harness(s);
    const last = await h.start(ADDRESS).done;
    expect(h.urls()).toEqual(["/api/resolve", "/api/reader/lookup", "/api/reader/scan"]);
    expect(last.phase).toBe("done");
    expect(last.result?.outcome).toBe("not_found");
  });
});

describe("Lookup_Orchestrator: requests that are not sent", () => {
  it("sends no lookup for an address without a house number", async () => {
    const h = harness({ "/api/resolve": [json(resolveOk(["31-533"]))] });
    const last = await h.start({ address: "East 7th Street" }).done;
    expect(h.urls()).toEqual(["/api/resolve"]);
    expect(last.phase).toBe("done");
    expect(last.result).toBeNull();
    expect(last.resolve?.status).toBe("confident");
  });

  it("sends no reader request for not_covered, and maps geocoder_unavailable to its Service_State", async () => {
    const notCovered = { ...resolveOk([]), status: "not_covered", city: null };
    const h1 = harness({ "/api/resolve": [json(notCovered)] });
    const a = await h1.start(ADDRESS).done;
    expect(h1.urls()).toEqual(["/api/resolve"]);
    expect(a.phase).toBe("done");
    expect(a.resolve?.status).toBe("not_covered");

    const h2 = harness({ "/api/resolve": [json({ ...resolveOk([]), status: "geocoder_unavailable", city: null }, 503)] });
    const b = await h2.start(ADDRESS).done;
    expect(h2.urls()).toEqual(["/api/resolve"]);
    expect(b.phase).toBe("failed");
    expect(b.service).toBe("geocoder_unavailable");
  });

  it("parses the house number as the suggestions do", () => {
    expect(parseAddress("74 E 7th St")).toEqual({ house: "74", street: "E 7th St" });
    expect(parseAddress("74A  Joy St")).toEqual({ house: "74A", street: "Joy St" });
    expect(parseAddress("74  1/2 E 7th St")).toEqual({ house: "74 1/2", street: "E 7th St" });
    expect(parseAddress("Broadway")).toBeNull();
  });
});

describe("Lookup_Orchestrator: retry and failure", () => {
  const okLookupScript = (lookup: Script[string]): Script => ({
    "/api/resolve": [json(resolveOk(["31-533"]))],
    "/api/reader/lookup": lookup,
  });

  it("retries once after 2 s on a network error, then ends in network_error (Req 5.6)", async () => {
    const h = harness(okLookupScript([new TypeError("offline"), new TypeError("offline")]));
    const last = await h.start(ADDRESS).done;
    expect(h.urls()).toEqual(["/api/resolve", "/api/reader/lookup", "/api/reader/lookup"]);
    expect(h.sleeps.filter((ms) => ms === RETRY_DELAY_MS)).toHaveLength(1);
    expect(last.phase).toBe("failed");
    expect(last.service).toBe("network_error");
  });

  it("retries once on HTTP 500 and uses the retry's answer", async () => {
    const pages = files("p", 3);
    const h = harness({
      ...okLookupScript([json({ error: "internal" }, 500), json(started("31-533", pages))]),
      "/api/reader/scan": [
        json({ lookup_id: "L1", progress: progress("31-533", 3, 3, true), next: null, notices: [], result: result("not_found") }),
      ],
    });
    const last = await h.start(ADDRESS).done;
    expect(h.urls().filter((u) => u === "/api/reader/lookup")).toHaveLength(2);
    expect(last.phase).toBe("done");
    expect(last.service).toBeNull();
  });

  it("ends in network_error when the retry also returns 500", async () => {
    const h = harness(okLookupScript([json({}, 500), json({}, 500)]));
    const last = await h.start(ADDRESS).done;
    expect(h.urls().filter((u) => u === "/api/reader/lookup")).toHaveLength(2);
    expect(last.service).toBe("network_error");
  });

  it("aborts a request after 65 s and counts it as a network error (Req 5.7)", async () => {
    const hang = (call: Call): Reply => new Promise<Response>(() => void call.signal); // never answers
    const h = harness({ "/api/resolve": hang });
    const search = h.start(ADDRESS);
    await vi.waitFor(() => expect(h.timeoutTimers).toHaveLength(1));
    h.timeoutTimers[0].resolve();
    await vi.waitFor(() => expect(h.timeoutTimers).toHaveLength(2)); // the retry started
    expect(h.calls[0].signal.aborted).toBe(true);
    h.timeoutTimers[1].resolve();
    const last = await search.done;
    expect(h.urls()).toEqual(["/api/resolve", "/api/resolve"]);
    expect(last.service).toBe("network_error");
  });
});

describe("Lookup_Orchestrator: HTTP 429", () => {
  it("shows rate_limited and sends no retry (Req 16.4)", async () => {
    const h = harness({
      "/api/resolve": [json(resolveOk(["31-533"]))],
      "/api/reader/lookup": [json({ error: "rate_limited", message: "x" }, 429)],
    });
    const last = await h.start(ADDRESS).done;
    expect(h.urls()).toEqual(["/api/resolve", "/api/reader/lookup"]);
    expect(h.sleeps).not.toContain(RETRY_DELAY_MS);
    expect(last.phase).toBe("failed");
    expect(last.service).toBe("rate_limited");
    expect(last.resolve?.status).toBe("confident");
  });

  it("keeps the result already returned when a later request gets 429", async () => {
    const plan = files("r", 6);
    const h = harness({
      "/api/resolve": [json(resolveOk(["31-533"]))],
      "/api/reader/lookup": [json(started("31-533", files("p", 3)))],
      "/api/reader/scan": [
        json({ lookup_id: "L1", progress: progress("31-533", 3, 3, true), next: null, notices: [], read_plan: plan, result: result("found") }),
      ],
      "/api/reader/read": [json({}, 429)],
    });
    const last = await h.start(ADDRESS).done;
    expect(h.urls().filter((u) => u === "/api/reader/read")).toHaveLength(1);
    expect(last.service).toBe("rate_limited");
    expect(last.result?.outcome).toBe("found");
  });
});

describe("Lookup_Orchestrator: cancel", () => {
  it("sends nothing more and drops the response of a scan in flight (Req 5.8)", async () => {
    let release!: (r: Response) => void;
    const late = new Promise<Response>((resolve) => (release = resolve));
    const h = harness({
      "/api/resolve": [json(resolveOk(["31-533"]))],
      "/api/reader/lookup": [json(started("31-533", files("p", 6)))],
      "/api/reader/scan": [late], // the fake ignores the abort signal, like a slow server
    });
    const search = h.start(ADDRESS);
    await vi.waitFor(() => expect(h.urls()).toContain("/api/reader/scan"));
    const before = h.states.length;

    search.cancel();
    expect(search.state().phase).toBe("cancelled");
    expect(h.calls.at(-1)?.signal.aborted).toBe(true);

    // The late answer would have finished the search with a read plan.
    release(json({ lookup_id: "L1", progress: progress("31-533", 6, 6, true), next: null, notices: [], read_plan: files("r", 2), result: result("found") }));
    const last = await search.done;

    expect(h.urls().filter((u) => u === "/api/reader/scan")).toHaveLength(1);
    expect(h.urls()).not.toContain("/api/reader/read");
    expect(last.phase).toBe("cancelled");
    expect(last.result).toBeNull();
    expect(h.states.length).toBe(before + 1); // only the `cancelled` state came after
    expect(h.states.at(-1)?.phase).toBe("cancelled");
    expect(last.input).toEqual(ADDRESS); // the form can be refilled
  });

  it("cancels while the retry pause is running and sends no retry", async () => {
    const fetchSpy = vi.fn((): Promise<Response> => Promise.reject(new TypeError("offline")));
    const sleepSpy = vi.fn(
      (ms: number, signal?: AbortSignal) =>
        new Promise<void>((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted")))),
    );
    const search = createSearch(ADDRESS, { fetch: fetchSpy, sleep: sleepSpy, now: () => 0 }, () => undefined);
    await vi.waitFor(() => expect(sleepSpy).toHaveBeenCalledWith(RETRY_DELAY_MS, expect.anything()));
    search.cancel();
    const last = await search.done;
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(last.phase).toBe("cancelled");
  });
});

describe("Lookup_Orchestrator: nothing is stored", () => {
  it("never writes Storage or document.cookie during a full search (Req 5.11)", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const cookie = vi.spyOn(Document.prototype, "cookie", "set");
    const plan = files("r", 2);
    const h = harness({
      "/api/resolve": [json(resolveOk(["31-533"]))],
      "/api/reader/lookup": [json(started("31-533", files("p", 3)))],
      "/api/reader/scan": [
        json({ lookup_id: "L1", progress: progress("31-533", 3, 3, true), next: null, notices: [], read_plan: plan, result: result("found") }),
      ],
      "/api/reader/read": [json({ lookup_id: "L1", remaining: [], notices: [], result: result("found") })],
    });
    const last = await h.start(ADDRESS).done;
    expect(last.phase).toBe("done");
    expect(setItem).not.toHaveBeenCalled();
    expect(cookie).not.toHaveBeenCalled();
    expect(document.cookie).toBe("");
  });
});
