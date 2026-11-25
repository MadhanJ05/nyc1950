// Feature: page-reader, Property 37: Failed batch results are never written
// Validates: Requirements 13.11, 13.12, 13.13
//
// Subject: `runPreread` of app/scripts/preread-showcase.ts (task 17.2) with a mock BatchClient and a MemoryKv.
// For generated batches that mix valid successes with every kind of failure (errored, canceled, expired, a result
// that cannot be read or mapped, a success cut off at max_tokens, a success that does not match the schema), the
// store gains a key exactly for each valid success, under the runtime `rd:v1:` key; every other Page is reported
// with its failure type; the exit code is 1 exactly when that list is not empty; and a Page that was already
// cached is left as it was.
//
// Offline: a mock batch client, a mock S3 fetcher, MemoryKv. No network, no real SDK client, no Claude call; the
// money guard (tests/setup/noAnthropic.ts) stays active. The `--confirm-spend` switch is passed only as the
// `confirmSpend: true` option of the exported function, whose client is the mock. `main()` is never called.
// The module under test is loaded with a dynamic import inside `beforeAll`, never by a module-level import.
//
// Seed: a fresh seed per run, printed with console.info and passed to fast-check. To replay a failure set
// PROPERTY_SEED=<the printed integer>, e.g. `PROPERTY_SEED=123456789 npx vitest run tests/reader/preread.property.test.ts`.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BatchClient, BatchItem, BatchResultItem } from "../../scripts/preread/batch";
import { KEY_PREFIX, createReaderCache, readKey, scanKey, type KvStore } from "../../src/lib/reader/cache";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import { parsePageIndex, type Page } from "../../src/lib/reader/pageIndex";
import { parseReading, postProcess } from "../../src/lib/reader/read";
import { parseScan } from "../../src/lib/reader/scan";
import { FakeClock, createMockFetch, entry, fullPerson, readText, scanText, smallPageJpeg } from "./helpers/mocks";

type Mod = typeof import("../../scripts/preread-showcase");
let M: Mod;
let jpeg: Uint8Array;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const TMP_ROOT = path.join(REPO, "tests", "results", "tmp");

const KEY = "sk-ant-api03-FAKE-TEST-KEY-0123456789abcdef";
const PROBE_KEY = `${KEY_PREFIX}preread:probe`;
const ED = "15-1";
const RUNS = 120;

function readSeed(): number {
  const given = process.env.PROPERTY_SEED;
  if (given !== undefined && given !== "") {
    const n = Number(given);
    if (!Number.isInteger(n)) throw new Error(`PROPERTY_SEED must be an integer, got "${given}"`);
    return n;
  }
  if (process.env.PROPERTY_QUICK === "1") return 20261124;
  return Math.floor(Math.random() * 2 ** 32) | 0;
}

const SEED = readSeed();
console.info(`Property 37 (preread.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);

beforeAll(async () => {
  M = await import("../../scripts/preread-showcase");
  jpeg = await smallPageJpeg(430, 490);
});

mkdirSync(TMP_ROOT, { recursive: true });
const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

// ---------- the store: records every mutation ----------

class MutationSpyKv implements KvStore {
  readonly mutated: string[] = [];
  constructor(readonly inner: KvStore) {}
  get = (key: string) => this.inner.get(key);
  mget = (keys: string[]) => this.inner.mget(keys);
  async set(key: string, value: string, ttlSec?: number): Promise<void> {
    this.mutated.push(key);
    await this.inner.set(key, value, ttlSec);
  }
  async incrBy(key: string, by: number, ttlSec?: number): Promise<number> {
    this.mutated.push(key);
    return this.inner.incrBy(key, by, ttlSec);
  }
  async hincrBy(key: string, field: string, by: number, ttlSec?: number): Promise<number> {
    this.mutated.push(key);
    return this.inner.hincrBy(key, field, by, ttlSec);
  }
  hgetall = (key: string) => this.inner.hgetall(key);
  /** Keys mutated other than the pre-spend probe write. */
  get dataWrites(): string[] {
    return this.mutated.filter((k) => k !== PROBE_KEY);
  }
}

// ---------- generated outcomes ----------

type Outcome =
  | { kind: "valid"; lines: number[]; usage: boolean }
  | { kind: "errored"; errorType: string | undefined }
  | { kind: "canceled" }
  | { kind: "expired" }
  | { kind: "no_text" } // succeeded, no text and no usage
  | { kind: "garbage_text"; text: string } // succeeded, text that is not JSON
  | { kind: "unmapped_id" } // a result whose custom_id is not `p<index>`: its Page gets no result
  | { kind: "max_tokens"; truncated: boolean; lines: number[] }
  | { kind: "schema_invalid"; variant: number };

const linesArb = fc.uniqueArray(fc.integer({ min: 1, max: 30 }), { minLength: 0, maxLength: 4 });

const outcomeArb: fc.Arbitrary<Outcome> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ kind: fc.constant("valid" as const), lines: linesArb, usage: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("errored" as const), errorType: fc.constantFrom<string | undefined>("overloaded_error", "api_error", undefined) }) },
  { weight: 1, arbitrary: fc.constant<Outcome>({ kind: "canceled" }) },
  { weight: 1, arbitrary: fc.constant<Outcome>({ kind: "expired" }) },
  { weight: 1, arbitrary: fc.constant<Outcome>({ kind: "no_text" }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("garbage_text" as const), text: fc.constantFrom("", "not json", "```json\n{}\n```", '{"entries":[', "null", "42") }) },
  { weight: 1, arbitrary: fc.constant<Outcome>({ kind: "unmapped_id" }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("max_tokens" as const), truncated: fc.boolean(), lines: linesArb }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("schema_invalid" as const), variant: fc.integer({ min: 0, max: 4 }) }) },
);

const caseArb = fc.record({
  stage: fc.constantFrom<"scan" | "read">("scan", "read"),
  // `cached`: already in the cache before the run, so the Page is not selected and must not be touched.
  pages: fc.array(fc.record({ cached: fc.boolean(), outcome: outcomeArb }), { minLength: 1, maxLength: 8 }),
  reverse: fc.boolean(),
});

const USAGE = { scan: { input: 2950, output: 900 }, read: { input: 5550, output: 2000 } } as const;

const validText = (stage: "scan" | "read", lines: readonly number[]): string =>
  stage === "scan"
    ? scanText(lines.map((l, i) => entry(l, String(10 + i * 2))))
    : readText(lines.map((l, i) => ({ line: l, given_name: `Name${i}`, surname: "Quigley" })));

/** Text of the right shape for the other stage, or broken for this one: it never parses. */
const invalidTexts = (stage: "scan" | "read"): string[] =>
  stage === "scan"
    ? ['{"entries":[{"line":1}]}', '{"entries":"x"}', "{}", "[]", '{"persons":[]}']
    : ['{"persons":[{"line":"x"}]}', '{"persons":"x"}', "{}", "[]", JSON.stringify({ persons: [{ ...fullPerson({ line: 1 }), legibility: "unknown" }] })];

function resultFor(stage: "scan" | "read", index: number, o: Outcome): BatchResultItem {
  const customId = `p${index}`;
  const usage = USAGE[stage];
  switch (o.kind) {
    case "valid":
      return { customId, index, type: "succeeded", text: validText(stage, o.lines), stopReason: "end_turn", usage: o.usage ? usage : null };
    case "errored":
      return o.errorType === undefined ? { customId, index, type: "errored" } : { customId, index, type: "errored", errorType: o.errorType };
    case "canceled":
      return { customId, index, type: "canceled" };
    case "expired":
      return { customId, index, type: "expired" };
    case "no_text":
      return { customId, index, type: "succeeded", text: null, stopReason: null, usage: null };
    case "garbage_text":
      return { customId, index, type: "succeeded", text: o.text, stopReason: "end_turn", usage };
    case "unmapped_id":
      return { customId: `weird-${index}`, index: null, type: "succeeded", text: validText(stage, [1]), stopReason: "end_turn", usage };
    case "max_tokens":
      return {
        customId,
        index,
        type: "succeeded",
        text: o.truncated ? validText(stage, o.lines).slice(0, -3) : validText(stage, o.lines),
        stopReason: "max_tokens",
        usage,
      };
    case "schema_invalid":
      return { customId, index, type: "succeeded", text: invalidTexts(stage)[o.variant], stopReason: "end_turn", usage };
  }
}

/** The failure type the report must print for a Page, or null when the Page is a valid success. */
function expectedFailure(o: Outcome): string | null {
  switch (o.kind) {
    case "valid":
      return null;
    case "errored":
      return `errored${o.errorType === undefined ? "" : ` (${o.errorType})`}`;
    case "canceled":
      return "canceled";
    case "expired":
      return "expired";
    case "no_text":
    case "garbage_text":
    case "schema_invalid":
      return "does not parse against the schema";
    case "unmapped_id":
      return "no result in the batch";
    case "max_tokens":
      return "cut off at the output limit";
  }
}

/** A mock batch client that answers every item of its one batch from the script (indexed by the item index). */
function scriptedClient(results: Map<number, BatchResultItem>, reverse: boolean) {
  const submitted: BatchItem[] = [];
  const client: BatchClient = {
    async submit(_spec, items) {
      submitted.push(...items);
      return [{ id: "msgbatch_1", indexes: items.map((i) => i.index), bytes: 0 }];
    },
    async poll(id) {
      return { id, status: "ended", done: true, counts: { processing: 0, succeeded: 0, errored: 0, canceled: 0, expired: 0 } };
    },
    results() {
      return {
        async *[Symbol.asyncIterator]() {
          const all = submitted.map((i) => results.get(i.index)).filter((r): r is BatchResultItem => r !== undefined);
          for (const r of reverse ? all.reverse() : all) yield r;
        },
      };
    },
  };
  return { client, submitted };
}

// ---------- the property ----------

describe("Property 37: Failed batch results are never written (13.11, 13.12, 13.13)", () => {
  it("writes exactly the valid successes under the runtime keys, reports every other Page, exits 1 only then, and leaves cached Pages alone", async () => {
    await fc.assert(
      fc.asyncProperty(caseArb, async ({ stage, pages: cases, reverse }) => {
        const repoRoot = mkdtempSync(path.join(TMP_ROOT, "preread-prop-"));
        roots.push(repoRoot);
        try {
          // The world: one Boston ED with `cases.length` Pages (file 0 is the cover sheet).
          const files = Array.from({ length: cases.length + 1 }, (_, i) => `${String(i).padStart(4, "0")}.jpg`);
          const index = parsePageIndex(
            JSON.stringify({ schema_version: 1, cities: { boston: { [ED]: [{ folder: `1950census/${ED}`, prefix: `${ED}-`, files }] }, manhattan: {} } }),
          );
          const pages: Page[] = index.pages("boston", ED);
          expect(pages).toHaveLength(cases.length);
          mkdirSync(path.join(repoRoot, "data", "ref"), { recursive: true });
          writeFileSync(
            path.join(repoRoot, "data", "ref", "showcases.json"),
            JSON.stringify({ schema_version: 1, eds: [{ city: "boston", ed: ED, showcase: "West End", district_name: "", description: "d" }] }),
          );
          if (stage === "read") {
            writeFileSync(path.join(repoRoot, "data", "ref", "showcase_pages.json"), JSON.stringify({ schema_version: 1, pages: pages.map((p) => ({ ed: p.ed, file: p.file })) }));
          }

          // Seed the store. Cached Pages hold a sentinel that differs from anything the mock can return.
          const inner = new MemoryKv();
          const seed = createReaderCache(inner, { event: () => undefined });
          const resultKey = (p: Page): string => (stage === "scan" ? scanKey(p) : readKey(p));
          for (let i = 0; i < pages.length; i++) {
            if (stage === "read") await seed.putScan(pages[i], { v: 1, entries: [entry(1, "999")] }); // a Page_Scan for every Page
            if (cases[i].cached) {
              if (stage === "scan") await seed.putScan(pages[i], { v: 1, entries: [entry(1, "999")] });
              else await seed.putReading(pages[i], { v: 1, persons: [fullPerson({ line: 1, surname: "Sentinel" })] });
            }
          }
          // Every key that holds a value before the run, with that value.
          const seededValues = new Map<string, string>();
          for (const k of pages.flatMap((p) => [scanKey(p), readKey(p)])) {
            const v = await inner.get(k);
            if (v !== null) seededValues.set(k, v);
          }

          // Results, keyed by the selection index (the position among the Pages the run selects).
          const selectedCases = cases.map((c, i) => ({ ...c, page: pages[i] })).filter((c) => !c.cached);
          const results = new Map<number, BatchResultItem>();
          selectedCases.forEach((c, k) => results.set(k, resultFor(stage, k, c.outcome)));
          const mock = scriptedClient(results, reverse);

          const kv = new MutationSpyKv(inner);
          const lines: string[] = [];
          const clock = new FakeClock();
          const code = await M.runPreread({
            stage,
            repoRoot,
            confirmSpend: true,
            kv,
            apiKey: KEY,
            makeBatchClient: () => mock.client,
            fetch: createMockFetch(clock, jpeg).fetch,
            pageIndex: index,
            log: (l) => lines.push(l),
            cacheLogger: { event: () => undefined },
            sleep: async () => undefined,
            pollIntervalMs: 1,
          });
          const text = lines.join("\n");

          // Expected sets.
          const validPages = selectedCases.filter((c) => expectedFailure(c.outcome) === null).map((c) => c.page);
          const failedCases = selectedCases.filter((c) => expectedFailure(c.outcome) !== null);

          // Only the selected Pages were submitted.
          expect(mock.submitted.length).toBe(selectedCases.length);

          // 1. The store gains a key exactly for each valid success, each once, under the runtime `rd:v1:` key.
          expect([...kv.dataWrites].sort()).toEqual(validPages.map(resultKey).sort());
          for (const k of kv.dataWrites) expect(k.startsWith(KEY_PREFIX)).toBe(true);

          // 2. A failed Page has no entry; a valid one holds exactly the parsed, post-processed result.
          const cache = createReaderCache(inner, { event: () => undefined });
          for (const c of failedCases) expect(await inner.get(resultKey(c.page))).toBeNull();
          for (const c of selectedCases) {
            if (expectedFailure(c.outcome) !== null) continue;
            const o = c.outcome as Extract<Outcome, { kind: "valid" }>;
            if (stage === "scan") expect(await cache.getScan(c.page)).toEqual(parseScan(validText("scan", o.lines)));
            else expect(await cache.getReading(c.page)).toEqual(postProcess(parseReading(validText("read", o.lines))!));
          }

          // 3. Nothing already cached is overwritten, and no other key (scans of the read stage included) is touched.
          for (const [k, v] of seededValues) expect(await inner.get(k)).toBe(v);
          for (const w of kv.dataWrites) expect(seededValues.has(w)).toBe(false);

          // 4. The report lists every failed Page with its failure type, and nothing else.
          const failedLines = lines.filter((l) => l.startsWith("FAILED: "));
          expect(failedLines.sort()).toEqual(failedCases.map((c) => `FAILED: ED ${c.page.ed} ${c.page.file}: ${expectedFailure(c.outcome)}`).sort());
          // With nothing selected the command stops before the report: no batch, no write, exit 0.
          if (selectedCases.length > 0) {
            expect(text).toContain(`Pages failed: ${failedCases.length}`);
            expect(text).toContain(`Pages written to the Reader_Cache: ${validPages.length}`);
          } else {
            expect(mock.submitted).toEqual([]);
            expect(kv.mutated).toEqual([]);
          }

          // 5. The exit status is 1 exactly when the failure list is not empty (nothing selected exits 0).
          expect(code).toBe(failedCases.length > 0 ? 1 : 0);
        } finally {
          rmSync(repoRoot, { recursive: true, force: true });
        }
      }),
      { numRuns: RUNS, seed: SEED },
    );
  }, 300_000);
});
