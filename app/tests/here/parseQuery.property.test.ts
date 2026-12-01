// Feature: nyc-map, Property 33: The Here_Route accepts exactly well-formed queries
// Validates: Requirements 43.5, 43.6
//
// Subject: `parseHereQuery` (src/lib/here/here.ts), compared with an oracle written here from the requirement text,
// independent of the module's regexes and rounding: the decoded query holds exactly the keys `lat` and `lon`, once
// each, each value an optional `-`, 1 to 3 ASCII digits and optionally a `.` with 1 to 6 ASCII digits, the written
// position inside the City_Tile_Bounds (edges included; the Manhattan_Tile_Bounds until 1 Dec 2026); or exactly the key `bbl`, once, with 10 ASCII digits
// starting with `1`. Anything else is `{ error: "bad_request" }`, including any mix of `bbl` with `lat` or `lon`.
// An accepted position is rounded to 5 decimals. The oracle rounds the written decimal text exactly (by digits, half
// away from zero). When the 6th decimal is not 5 the result must equal it; on an exact tie (6th decimal 5) binary
// floating point may land on either neighbour (the project rounds with `Math.round(v * 1e5) / 1e5`, design
// "Format"), so either neighbour is accepted. Every accepted value must also lie on the 5-decimal grid.
//
// Generated queries mix: well-formed in-bounds points (0 to 6 decimals, trailing zeros, the exact bound values),
// values just outside each bound, too many decimals, malformed numbers (signs, exponents, commas, spaces, hex,
// non-ASCII digits, 4-digit integers, empty), valid and malformed BBLs, extra or look-alike keys, repeated keys,
// missing partners and `bbl` mixed with `lat`/`lon`, in any order. Keys and values are percent-encoded into a query
// string, which is parsed with URLSearchParams exactly as the route does.
//
// Offline and pure: no network, no model call.
//
// Seed: a fresh seed per run, printed with console.info and passed to fast-check. To replay a failure set
// PROPERTY_SEED=<the printed integer>. PROPERTY_QUICK=1 uses a fixed seed and fewer runs.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseHereQuery } from "@/lib/here/here";
import { CITY_TILE_BOUNDS } from "@/lib/tiles/bounds";

const QUICK = process.env.PROPERTY_QUICK === "1";
const RUNS = QUICK ? 20 : 100;

function readSeed(): number {
  const given = process.env.PROPERTY_SEED;
  if (given !== undefined && given !== "") {
    const n = Number(given);
    if (!Number.isInteger(n)) throw new Error(`PROPERTY_SEED must be an integer, got "${given}"`);
    return n;
  }
  if (QUICK) return 20261125;
  return Math.floor(Math.random() * 2 ** 32) | 0;
}

const SEED = readSeed();
console.info(`Property 33 (parseQuery.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);

// The City_Tile_Bounds since 1 Dec 2026 (nyc-map task 25): a tap anywhere on the whole-city map is answered.
const [W, S, E, N] = CITY_TILE_BOUNDS;
const BAD = { error: "bad_request" };

// ---------------------------------------------------------------------------------------------------------------
// Oracle

const isAsciiDigit = (c: string | undefined): boolean => c !== undefined && c.length === 1 && c >= "0" && c <= "9";

interface Decimal {
  negative: boolean;
  int: string;
  frac: string;
}

/** Parses the requirement's decimal grammar by hand: `-`? digit{1,3} (`.` digit{1,6})?; null when it does not fit. */
function parseDecimal(s: string): Decimal | null {
  let i = 0;
  const negative = s[0] === "-";
  if (negative) i++;
  const intStart = i;
  while (isAsciiDigit(s[i])) i++;
  const int = s.slice(intStart, i);
  if (int.length < 1 || int.length > 3) return null;
  if (i === s.length) return { negative, int, frac: "" };
  if (s[i] !== ".") return null;
  i++;
  const fracStart = i;
  while (isAsciiDigit(s[i])) i++;
  const frac = s.slice(fracStart, i);
  if (i !== s.length || frac.length < 1 || frac.length > 6) return null;
  return { negative, int, frac };
}

/** The decimal rounded to 5 places by its digits, half away from zero: the low and high neighbours on a tie. */
function roundDecimal(d: Decimal): { value: number; tie: boolean; down: number; up: number } {
  const frac6 = d.frac.padEnd(6, "0");
  const micro = Number(d.int) * 1e6 + Number(frac6); // at most 999,999,999: exact
  const sixth = micro % 10;
  const down = Math.floor(micro / 10);
  const text = (q: number): number =>
    Number(`${d.negative ? "-" : ""}${Math.floor(q / 1e5)}.${String(q % 1e5).padStart(5, "0")}`) + 0;
  const near = sixth >= 5 ? down + 1 : down;
  // For a negative value "down" (toward zero in magnitude) and "up" (away) are the two neighbours either way.
  return { value: text(near), tie: sixth === 5, down: text(down), up: text(down + 1) };
}

type Expected =
  | { kind: "bad" }
  | { kind: "bbl"; bbl: string }
  | { kind: "point"; lat: ReturnType<typeof roundDecimal>; lon: ReturnType<typeof roundDecimal> };

function oracle(pairs: readonly (readonly [string, string])[]): Expected {
  const keys = pairs.map(([k]) => k).sort();
  if (keys.length === 1 && keys[0] === "bbl") {
    const b = pairs[0][1];
    const ok = b.length === 10 && b[0] === "1" && [...b].every((c) => isAsciiDigit(c));
    return ok ? { kind: "bbl", bbl: b } : { kind: "bad" };
  }
  if (keys.length === 2 && keys[0] === "lat" && keys[1] === "lon") {
    const latText = pairs.find(([k]) => k === "lat")![1];
    const lonText = pairs.find(([k]) => k === "lon")![1];
    const lat = parseDecimal(latText);
    const lon = parseDecimal(lonText);
    if (lat === null || lon === null) return { kind: "bad" };
    const la = Number(latText);
    const lo = Number(lonText);
    if (!(la >= S && la <= N && lo >= W && lo <= E)) return { kind: "bad" };
    return { kind: "point", lat: roundDecimal(lat), lon: roundDecimal(lon) };
  }
  return { kind: "bad" };
}

// ---------------------------------------------------------------------------------------------------------------
// Generators

/** A value with exactly `decimals` places (0 to 6) between lo and hi (inclusive), as written text. */
function inRangeText(lo: number, hi: number): fc.Arbitrary<string> {
  const loM = Math.ceil(lo * 1e6 - 1e-6);
  const hiM = Math.floor(hi * 1e6 + 1e-6);
  return fc.tuple(fc.integer({ min: loM, max: hiM }), fc.integer({ min: 0, max: 6 })).map(([m, decimals]) => {
    const v = m / 1e6;
    return decimals === 0 ? String(Math.trunc(v)) : v.toFixed(decimals);
  });
}

const boundText = (v: number): string => v.toFixed(6);

/** Just outside a bound by 1e-6 (or 1 in the last of fewer places), plus far-away values. */
const outsideText = (lo: number, hi: number): fc.Arbitrary<string> =>
  fc.oneof(
    fc.constant((lo - 1e-6).toFixed(6)),
    fc.constant((hi + 1e-6).toFixed(6)),
    fc.constant((lo - 0.01).toFixed(2)),
    fc.constant((hi + 0.01).toFixed(2)),
    fc.constant("0"),
    fc.constant("-0.0"),
    fc.integer({ min: -999, max: 999 }).map(String),
    // Lat and lon swapped.
    fc.constant(boundText(lo === S ? W : S)),
  );

function malformedText(valid: fc.Arbitrary<string>): fc.Arbitrary<string> {
  return fc.oneof(
    // 7 to 9 decimals: the value padded to 6 places, then 1 to 3 more digits (zeros included).
    fc.tuple(valid, fc.stringMatching(/^\d{1,3}$/)).map(([v, more]) => `${Number(v).toFixed(6)}${more}`),
    valid.map((v) => `+${v.replace(/^-/, "")}`),
    valid.map((v) => ` ${v}`),
    valid.map((v) => `${v} `),
    valid.map((v) => v.replace(".", ",")),
    valid.map((v) => `${v}e0`),
    valid.map((v) => `--${v.replace(/^-/, "")}`),
    valid.map((v) => `00${v.replace(/^-/, "")}`), // 4 or 5 integer digits
    valid.map((v) => v.replace(/\d/, "٤")), // Arabic-Indic digit
    valid.map((v) => v.replace(/^(-?\d+)\.?/, "$1.")), // dangling point when no fraction follows
    fc.constantFrom("", "-", ".", ".5", "-.5", "40.", "4000.1", "-1000", "0x28", "NaN", "Infinity", "-Infinity", "1e1", "40.7.1", "４０.７"),
    fc.string({ maxLength: 12 }),
  );
}

const latValid = fc.oneof(
  { weight: 6, arbitrary: inRangeText(S, N) },
  { weight: 1, arbitrary: fc.constantFrom(boundText(S), boundText(N)) },
);
const lonValid = fc.oneof(
  { weight: 6, arbitrary: inRangeText(W, E) },
  { weight: 1, arbitrary: fc.constantFrom(boundText(W), boundText(E)) },
);
const latAny = fc.oneof(
  { weight: 8, arbitrary: latValid },
  { weight: 2, arbitrary: outsideText(S, N) },
  { weight: 3, arbitrary: malformedText(latValid) },
);
const lonAny = fc.oneof(
  { weight: 8, arbitrary: lonValid },
  { weight: 2, arbitrary: outsideText(W, E) },
  { weight: 3, arbitrary: malformedText(lonValid) },
);

const bblValid = fc.integer({ min: 0, max: 999_999_999 }).map((n) => `1${String(n).padStart(9, "0")}`);
const bblAny = fc.oneof(
  { weight: 4, arbitrary: bblValid },
  {
    weight: 4,
    arbitrary: fc.oneof(
      fc.tuple(fc.constantFrom("0", "2", "3", "4", "5", "9"), bblValid).map(([d, b]) => `${d}${b.slice(1)}`),
      bblValid.map((b) => b.slice(0, 9)),
      bblValid.map((b) => `${b}0`),
      bblValid.map((b) => ` ${b}`),
      bblValid.map((b) => `${b.slice(0, 5)}-${b.slice(5)}`),
      bblValid.map((b) => b.replace(/\d$/, "a")),
      bblValid.map((b) => `+${b}`),
      bblValid.map((b) => `${b.slice(0, 9)}.0`),
      bblValid.map((b) => b.replace(/\d$/, "٣")),
      fc.constantFrom("", "1", "1e9", "1000000000.", "0x3B9ACA00"),
      fc.string({ maxLength: 12 }),
    ),
  },
);

const otherKey = fc.oneof(
  fc.constantFrom("zoom", "LAT", "Lon", "BBL", "lat ", " lon", "latitude", "lng", "bbl2", "callback", "", "__proto__", "v"),
  fc.string({ maxLength: 6 }).filter((k) => k !== "lat" && k !== "lon" && k !== "bbl"),
);
const anyValue = fc.oneof(latAny, lonAny, bblAny, fc.string({ maxLength: 8 }));

type Pair = readonly [string, string];

const pointPairs: fc.Arbitrary<Pair[]> = fc.tuple(latAny, lonAny).map(([a, b]) => [["lat", a], ["lon", b]]);
const bblPairs: fc.Arbitrary<Pair[]> = bblAny.map((b) => [["bbl", b]]);

/** A base query, then optionally one or two disturbances: an extra key, a repeat, a dropped key or a mixed bbl. */
const query: fc.Arbitrary<Pair[]> = fc
  .tuple(
    fc.oneof(pointPairs, bblPairs),
    fc.array(
      fc.oneof(
        fc.tuple(fc.constant("extra"), otherKey, anyValue),
        fc.tuple(fc.constant("repeat"), fc.constant(""), anyValue),
        fc.tuple(fc.constant("drop"), fc.constant(""), fc.constant("")),
        fc.tuple(fc.constant("mix-bbl"), fc.constant("bbl"), bblAny),
        fc.tuple(fc.constant("mix-lat"), fc.constant("lat"), latAny),
        fc.tuple(fc.constant("mix-lon"), fc.constant("lon"), lonAny),
      ),
      { maxLength: 2 },
    ),
    fc.boolean(),
  )
  .map(([base, edits, disturb]) => {
    const pairs: Pair[] = [...base];
    if (!disturb) return pairs;
    for (const [op, key, value] of edits) {
      if (op === "repeat" && pairs.length > 0) pairs.push([pairs[0][0], value]);
      else if (op === "drop" && pairs.length > 0) pairs.pop();
      else if (op !== "repeat" && op !== "drop") pairs.push([key, value]);
    }
    return pairs;
  })
  .chain((pairs) => fc.shuffledSubarray(pairs, { minLength: pairs.length, maxLength: pairs.length }));

const encode = (pairs: readonly Pair[]): string =>
  pairs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");

/** True when v is on the 5-decimal grid. */
const onGrid = (v: number): boolean => Number(v.toFixed(5)) === v;

function check(pairs: readonly Pair[]): void {
  const qs = encode(pairs);
  const got = parseHereQuery(new URLSearchParams(qs));
  const want = oracle(pairs);
  if (want.kind === "bad") {
    expect(got, qs).toEqual(BAD);
    return;
  }
  if (want.kind === "bbl") {
    expect(got, qs).toEqual({ kind: "bbl", bbl: want.bbl });
    return;
  }
  expect("kind" in got && got.kind, qs).toBe("point");
  const p = got as { kind: "point"; lat: number; lon: number };
  for (const [axis, w] of [
    ["lat", want.lat],
    ["lon", want.lon],
  ] as const) {
    const v = p[axis];
    expect(onGrid(v), `${qs} ${axis}=${v} off the 5-decimal grid`).toBe(true);
    if (w.tie) expect([w.down, w.up], `${qs} ${axis}`).toContain(v);
    else expect(v, `${qs} ${axis}`).toBe(w.value);
  }
}

// ---------------------------------------------------------------------------------------------------------------

describe("Property 33: The Here_Route accepts exactly well-formed queries", () => {
  it("parseHereQuery agrees with the oracle on generated query strings", () => {
    fc.assert(
      fc.property(query, (pairs) => {
        check(pairs);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("agrees with the oracle on hand-picked edge cases", () => {
    const cases: Pair[][] = [
      [["lat", "40.72716"], ["lon", "-73.98672"]],
      [["lon", "-73.98672"], ["lat", "40.72716"]],
      [["lat", boundText(S)], ["lon", boundText(W)]],
      [["lat", boundText(N)], ["lon", boundText(E)]],
      [["lat", (N + 1e-6).toFixed(6)], ["lon", "-73.98"]],
      [["lat", "40.7271649"], ["lon", "-73.98"]],
      [["lat", "40.727165"], ["lon", "-73.986725"]],
      [["lat", "40.7"]],
      [["bbl", "1004340012"]],
      [["bbl", "2004340012"]],
      [["bbl", "1004340012"], ["lat", "40.7"]],
      [["bbl", "1004340012"], ["bbl", "1004340012"]],
      [["lat", "40.7"], ["lon", "-73.98"], ["zoom", "15"]],
      [],
    ];
    for (const c of cases) check(c);
  });
});
