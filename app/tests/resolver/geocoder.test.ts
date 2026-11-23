import fc from "fast-check";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildGeocodeUrl,
  fetchGeographies,
  flipFilter,
  parseGeographies,
  requestedDirection,
  type FetchLike,
} from "../../src/lib/resolver/geocoder";

// Matches reduced to what the filter reads, plus an id to check order and identity.
const m = (id: string, pre: string) => ({ id, pre });
const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

describe("requestedDirection", () => {
  it("reads a leading or trailing direction from the street part", () => {
    expect(requestedDirection("E 7th St")).toBe("e");
    expect(requestedDirection("W. 103rd Street")).toBe("w");
    expect(requestedDirection("East 7th St")).toBe("e");
    expect(requestedDirection("Huntington Ave S")).toBe("s");
  });

  it("returns an empty direction when the street has none or is invalid", () => {
    expect(requestedDirection("Broadway")).toBe("");
    expect(requestedDirection("West St")).toBe(""); // direction word is the core name
    expect(requestedDirection("")).toBe("");
    expect(requestedDirection("!!!")).toBe("");
  });
});

describe("flipFilter (11.2, 11.3)", () => {
  const list = [m("a", "w"), m("b", "e"), m("c", ""), m("d", "e"), m("e", "w")];

  it("requested E: keeps E and empty pre-direction, drops W, in the order given", () => {
    expect(ids(flipFilter(list, "e"))).toEqual(["b", "c", "d"]);
  });

  it("requested W: keeps W and empty pre-direction, drops E, in the order given", () => {
    expect(ids(flipFilter(list, "w"))).toEqual(["a", "c", "e"]);
  });

  it("is case-insensitive on both the requested and the match direction", () => {
    expect(ids(flipFilter([m("a", "E"), m("b", "W")], "E"))).toEqual(["a"]);
  });

  it.each(["", "n", "s", "ne", "sw"])("requested %j: keeps matches of every pre-direction", (dir) => {
    expect(ids(flipFilter(list, dir))).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("returns an empty list when every match is a flip", () => {
    expect(flipFilter([m("a", "w"), m("b", "w")], "e")).toEqual([]);
  });

  it("returns an empty list for no matches", () => {
    expect(flipFilter([], "e")).toEqual([]);
    expect(flipFilter([], "")).toEqual([]);
  });

  it("keeps matches whose pre-direction is another non-empty value only when the request has no E/W", () => {
    const mixed = [m("a", "n"), m("b", "e")];
    expect(ids(flipFilter(mixed, "e"))).toEqual(["b"]);
    expect(ids(flipFilter(mixed, ""))).toEqual(["a", "b"]);
  });

  it("does not modify its input and always returns a new array", () => {
    const input = [m("a", "w"), m("b", "e")];
    const copy = structuredClone(input);
    const out = flipFilter(input, "e");
    expect(input).toEqual(copy);
    expect(flipFilter(input, "")).not.toBe(input);
    expect(out[0]).toBe(input[1]); // same match objects, not copies
  });

  it("gives the same list when applied twice", () => {
    const once = flipFilter(list, "e");
    expect(flipFilter(once, "e")).toEqual(once);
  });
});

describe("Property 20: Direction-flip filter", () => {
  // Feature: district-resolver, Property 20: Direction-flip filter
  // **Validates: Requirements 11.2, 11.3, 11.8**
  const preArb = fc.constantFrom("", "e", "w", "n", "s", "ne", "nw", "se", "sw", "E", "W", "N");
  const reqArb = fc.constantFrom("", "e", "w", "n", "s", "ne", "nw", "se", "sw", "E", "W");
  // The id is the index, so order and identity can be checked.
  const listArb = fc
    .array(preArb, { maxLength: 30 })
    .map((pres) => pres.map((pre, i) => ({ id: String(i), pre })));

  const keeps = (pre: string, req: string): boolean => {
    const want = req.toLowerCase();
    if (want !== "e" && want !== "w") return true;
    const p = pre.toLowerCase();
    return p === "" || p === want;
  };

  it("keeps exactly the matches the rule allows, as an in-order subsequence of the input", () => {
    fc.assert(
      fc.property(listArb, reqArb, (list, req) => {
        const out = flipFilter(list, req);
        // Same as the reference subsequence: order and identity are kept.
        const expected = list.filter((x) => keeps(x.pre, req));
        expect(out.length).toBe(expected.length);
        out.forEach((x, i) => expect(x).toBe(expected[i]));
      }),
      { numRuns: 200 },
    );
  });

  it("requested E or W: no match of the opposite direction survives", () => {
    fc.assert(
      fc.property(listArb, fc.constantFrom("e", "w", "E", "W"), (list, req) => {
        const want = req.toLowerCase();
        const flip = want === "e" ? "w" : "e";
        for (const x of flipFilter(list, req)) {
          expect(x.pre.toLowerCase()).not.toBe(flip);
          expect(["", want]).toContain(x.pre.toLowerCase());
        }
      }),
      { numRuns: 200 },
    );
  });

  it("requested direction empty (or not E/W): keeps the whole list, in order", () => {
    fc.assert(
      fc.property(listArb, fc.constantFrom("", "n", "s", "ne", "nw", "se", "sw"), (list, req) => {
        const out = flipFilter(list, req);
        expect(out).toEqual(list);
        expect(out).not.toBe(list);
      }),
      { numRuns: 200 },
    );
  });

  it("is idempotent: filter(filter(x)) equals filter(x)", () => {
    fc.assert(
      fc.property(listArb, reqArb, (list, req) => {
        const once = flipFilter(list, req);
        expect(flipFilter(once, req)).toEqual(once);
      }),
      { numRuns: 200 },
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Task 6.2: URL builder, response parser, fetch with timeout and retry (no network)
// ---------------------------------------------------------------------------------------------

const SAMPLE_URL = new URL("./samples/geographies_74_e_7th.json", import.meta.url);
const sample = (): unknown => JSON.parse(readFileSync(SAMPLE_URL, "utf8"));

describe("buildGeocodeUrl (10.12, 11.1)", () => {
  const base = { street: "74 E 7th St", city: "New York", state: "NY", zip: null };

  it("builds the verified onelineaddress URL with the fixed parameters", () => {
    const u = new URL(buildGeocodeUrl(base));
    expect(`${u.origin}${u.pathname}`).toBe("https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress");
    expect([...u.searchParams.keys()].sort()).toEqual(["address", "benchmark", "format", "layers", "vintage"]);
    expect(u.searchParams.get("address")).toBe("74 E 7th St, New York, NY");
    expect(u.searchParams.get("benchmark")).toBe("Public_AR_Current");
    expect(u.searchParams.get("vintage")).toBe("Current_Current");
    expect(u.searchParams.get("layers")).toBe("2020 Census Blocks");
    expect(u.searchParams.get("format")).toBe("json");
  });

  it("adds the ZIP after the state when given", () => {
    const u = new URL(buildGeocodeUrl({ ...base, zip: "10003" }));
    expect(u.searchParams.get("address")).toBe("74 E 7th St, New York, NY 10003");
  });

  it("omits the city when coverage came from the ZIP", () => {
    const u = new URL(buildGeocodeUrl({ street: "74 E 7th St", city: null, state: "NY", zip: "10003" }));
    expect(u.searchParams.get("address")).toBe("74 E 7th St, NY 10003");
  });

  it("trims the values", () => {
    const u = new URL(buildGeocodeUrl({ street: "  74 E 7th St ", city: " New York ", state: "NY", zip: null }));
    expect(u.searchParams.get("address")).toBe("74 E 7th St, New York, NY");
  });

  it("keeps reserved and non-ASCII characters inside the single address parameter", () => {
    const street = "1 A&format=xml#frag?x=1/%20 Straße";
    const url = buildGeocodeUrl({ street, city: "New York", state: "NY", zip: null });
    expect(url).not.toContain("#");
    const u = new URL(url);
    expect([...u.searchParams.keys()].sort()).toEqual(["address", "benchmark", "format", "layers", "vintage"]);
    expect(u.searchParams.get("format")).toBe("json");
    expect(u.searchParams.get("address")).toBe(`${street}, New York, NY`);
  });
});

describe("parseGeographies (design 3.2, 14.1)", () => {
  it("reads the committed sample into one GeocodeMatch", () => {
    expect(parseGeographies(sample())).toEqual([
      {
        matched: "74 E 7TH ST, NEW YORK, NY, 10003",
        zip: "10003",
        pre: "e",
        lat: 40.72706,
        lon: -73.9878,
        side_point: { lat: 40.7271968, lon: -73.9871476 },
        tiger_side: "L",
        tiger_line_id: "59653255",
        block_geoid: "360610057002001",
      },
    ]);
  });

  // A copy of the sample with the first match edited by `edit`.
  const withMatch = (edit: (m: Record<string, any>) => void): unknown => {
    const body = sample() as any;
    edit(body.result.addressMatches[0]);
    return body;
  };
  const first = (body: unknown) => parseGeographies(body)![0];

  it("gives side_point null when the block, its layer or either coordinate is missing or malformed", () => {
    const cases: Array<(m: Record<string, any>) => void> = [
      (m) => delete m.geographies,
      (m) => (m.geographies["2020 Census Blocks"] = []),
      (m) => delete m.geographies["2020 Census Blocks"][0].INTPTLAT,
      (m) => (m.geographies["2020 Census Blocks"][0].INTPTLON = "west"),
      (m) => (m.geographies["2020 Census Blocks"][0].INTPTLAT = "+91.0000000"),
      (m) => (m.geographies["2020 Census Blocks"][0].INTPTLON = "-180.5"),
      (m) => (m.geographies["2020 Census Blocks"][0].INTPTLAT = "1e2"),
      (m) => (m.geographies["2020 Census Blocks"][0].INTPTLAT = 40.7), // number, not the documented string
    ];
    for (const edit of cases) expect(first(withMatch(edit)).side_point).toBeNull();
  });

  it("accepts the range limits and unsigned values", () => {
    const body = withMatch((m) => {
      m.geographies["2020 Census Blocks"][0].INTPTLAT = "90";
      m.geographies["2020 Census Blocks"][0].INTPTLON = "-180.000000";
    });
    expect(first(body).side_point).toEqual({ lat: 90, lon: -180 });
  });

  it("gives null tiger fields when tigerLine is absent or has an unknown side", () => {
    const a = first(withMatch((m) => delete m.tigerLine));
    expect([a.tiger_side, a.tiger_line_id]).toEqual([null, null]);
    const b = first(withMatch((m) => (m.tigerLine = { tigerLineId: "1", side: "X" })));
    expect([b.tiger_side, b.tiger_line_id]).toEqual([null, "1"]);
  });

  it("falls back to the ZIP at the end of matchedAddress and lowercases the pre-direction", () => {
    const m = first(
      withMatch((x) => {
        delete x.addressComponents.zip;
        x.addressComponents.preDirection = "W";
      }),
    );
    expect(m.zip).toBe("10003");
    expect(m.pre).toBe("w");
    const none = first(withMatch((x) => delete x.addressComponents));
    expect(none.pre).toBe("");
  });

  it("gives block_geoid null unless GEOID has 15 digits", () => {
    expect(first(withMatch((m) => (m.geographies["2020 Census Blocks"][0].GEOID = "36061"))).block_geoid).toBeNull();
  });

  it("returns an empty list for zero matches and null when addressMatches is missing", () => {
    expect(parseGeographies({ result: { addressMatches: [] } })).toEqual([]);
    expect(parseGeographies({ result: {} })).toBeNull();
    expect(parseGeographies({ result: { addressMatches: "x" } })).toBeNull();
    expect(parseGeographies({ errors: ["bad"] })).toBeNull();
    expect(parseGeographies(null)).toBeNull();
    expect(parseGeographies("text")).toBeNull();
  });

  it("drops a match without a matched address or coordinates and keeps the others in order", () => {
    const body = sample() as any;
    const good = body.result.addressMatches[0];
    const noCoords = { ...structuredClone(good), coordinates: {} };
    const noText = { ...structuredClone(good), matchedAddress: 5 };
    body.result.addressMatches = [noCoords, good, noText, null];
    expect(parseGeographies(body)!.map((x) => x.matched)).toEqual(["74 E 7TH ST, NEW YORK, NY, 10003"]);
  });
});

describe("fetchGeographies (11.1, 11.4)", () => {
  const URL_ = "https://example.invalid/geo?address=x";
  const okBody = () => ({ ok: true, status: 200, json: async () => sample() });

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("returns the parsed matches after one attempt on success, passing an abort signal", async () => {
    const fetchFn = vi.fn<FetchLike>(async () => okBody());
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const r = await fetchGeographies(URL_, fetchFn);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.attempts).toBe(1);
      expect(r.matches).toHaveLength(1);
    }
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls[0][0]).toBe(URL_);
    expect(fetchFn.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(timeoutSpy).toHaveBeenCalledWith(10_000);
  });

  it("returns ok with no matches for a parseable empty response (cacheable no-match)", async () => {
    const fetchFn = vi.fn<FetchLike>(async () => ({ ok: true, status: 200, json: async () => ({ result: { addressMatches: [] } }) }));
    expect(await fetchGeographies(URL_, fetchFn)).toEqual({ ok: true, matches: [], attempts: 1 });
  });

  it("retries once after a failed first attempt and succeeds", async () => {
    const fetchFn = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) })
      .mockResolvedValueOnce(okBody());
    const r = await fetchGeographies(URL_, fetchFn);
    expect(r).toMatchObject({ ok: true, attempts: 2 });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["non-2xx status", async () => ({ ok: false, status: 500, json: async () => ({}) }), "HTTP 500"],
    ["network error", async () => Promise.reject(new TypeError("fetch failed")), "network or parse error"],
    ["body that is not JSON", async () => ({ ok: true, status: 200, json: async () => Promise.reject(new SyntaxError("x")) }), "network or parse error"],
    ["missing result.addressMatches", async () => ({ ok: true, status: 200, json: async () => ({ result: {} }) }), "response has no result.addressMatches"],
  ])("fails after exactly 2 attempts on %s", async (_name, impl, error) => {
    const fetchFn = vi.fn<FetchLike>(impl as FetchLike);
    const r = await fetchGeographies(URL_, fetchFn);
    expect(r).toEqual({ ok: false, attempts: 2, error });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("does not let a thrown fetch escape, and never puts the URL in the error", async () => {
    const fetchFn = vi.fn<FetchLike>(() => {
      throw new Error(`boom ${URL_}`);
    });
    const r = await fetchGeographies(URL_, fetchFn);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain("example.invalid");
  });

  it("times out each attempt after 10 s: two hung attempts fail at 20 s, not before", async () => {
    // Real AbortSignal.timeout is not driven by fake timers, so make the signal from fake setTimeout
    // and check that the client asks for 10_000 ms each time.
    const asked: number[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      asked.push(ms);
      const c = new AbortController();
      setTimeout(() => c.abort(new DOMException("timed out", "TimeoutError")), ms);
      return c.signal;
    });
    const fetchFn = vi.fn<FetchLike>(
      (_url, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
    );

    let settled: unknown = null;
    const p = fetchGeographies(URL_, fetchFn).then((r) => (settled = r));

    await vi.advanceTimersByTimeAsync(9_999);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(settled).toBeNull();

    await vi.advanceTimersByTimeAsync(1); // first attempt times out at 10 s, second starts
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(settled).toBeNull();

    await vi.advanceTimersByTimeAsync(9_999);
    expect(settled).toBeNull();

    await vi.advanceTimersByTimeAsync(1); // second attempt times out at 20 s
    await p;
    expect(settled).toEqual({ ok: false, attempts: 2, error: "timeout" });
    expect(asked).toEqual([10_000, 10_000]);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("recovers when only the first attempt times out", async () => {
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      const c = new AbortController();
      setTimeout(() => c.abort(new DOMException("timed out", "TimeoutError")), ms);
      return c.signal;
    });
    let calls = 0;
    const fetchFn = vi.fn<FetchLike>((_url, { signal }) => {
      calls++;
      if (calls === 2) return Promise.resolve(okBody());
      return new Promise((_res, rej) => signal.addEventListener("abort", () => rej(signal.reason)));
    });
    const p = fetchGeographies(URL_, fetchFn);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await p).toMatchObject({ ok: true, attempts: 2 });
  });
});
