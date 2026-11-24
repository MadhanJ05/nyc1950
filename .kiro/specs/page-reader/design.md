# Design Document: page-reader

## Overview

The page reader turns the resolver's candidate districts plus a house number and street into the people who lived there in 1950, each with the page and line they were read from. It extends the measured prototypes (`pipeline/run_pages.py`, `run_households.py`, `score.py`, `lib.py`) and keeps their prompts, crop boxes and scoring rules. The parts that change are the ones a deployed app needs: short resumable requests, a shared cache, cost guards, evidence crops and a free offline harness.

Three choices shape the design:

1. **The runtime is TypeScript in the existing Next.js app** (`app/src/lib/reader/`). The scan and read post-processing (apartment rule, carry-forward, matching, ditto and legibility rules) exists once, in TS. The offline harness, the showcase pre-read and the paid eval all call that same code, so what is scored is what runs.
2. **Pages are the unit of caching and cost.** A Page_Scan and a Household_Reading are keyed by (ED, image file, model, Prompt_Version). Lookups, showcases and repeat visits all reduce to "is this page cached?".
3. **Lookup state lives in the store, and every derived value is recomputed from it.** The client drives a loop of short requests (start, scan ≤16 pages, read ≤4 pages). The server holds only a small Lookup record and counters in Upstash. Progress, the current ED, Line_Matches and the outcome are pure functions of the cached Page_Scans and that record. Any request can be retried, and an interrupted lookup never pays twice for a page.

### Research findings that shape the design

| Finding | Source | Design consequence |
|---|---|---|
| Haiku on the address-column crop reads 97.3% of house numbers; a downscaled whole page reads 81% | `docs/reader-findings.md` | Only the Address_Crop and Household_Crop are ever sent to a model (Req 3.4, 3.5) |
| Measured tokens: scan ≈ 2,673 in / 386–1,558 out (≈ 900 average); read ≈ 5,550 in / ≈ 2,000 out | `tests/baselines/pages_haiku_strip.json`, `households_sonnet.json` (`in`, `out` fields) | Cost model constants (section 7) |
| Prototype prices: Haiku $0.10 / $0.50, Sonnet $2.00 / $10.00 per MTok | `pipeline/run_pages.py` `PRICE` | Price_Table seed values |
| One cold lookup over 43 pages took 47 s from a home connection, 26 s of it the Haiku scan at parallelism 16 | `docs/reader-findings.md` | Scan batches of ≤ 16 pages per request, several requests per lookup |
| Vercel functions must finish in about 60 s | steering `tech.md`, findings | Each request stops starting work at 35 s and returns by 50 s (Req 6.1, 6.2); model and fetch attempts are deadline-aware and resumable across requests |
| A page image is about 4,300 × 4,900 px, 6 MB; `files[0]` is the cover sheet | glossary steering, findings | Image index 0 is never a Page; decoding is limited to 4 concurrent images per request to bound memory |
| Message Batches API: 50% price, results usually within an hour, at most 256 MB per batch | Anthropic Message Batches docs (https://docs.anthropic.com/en/docs/build-with-claude/batch-processing) | Showcase pre-read submits in chunks of ≤ 200 MB of request body and records batch IDs so an interrupted run resumes without resubmitting |
| The existing resolver binds its cache through an interface with memory, file and Upstash bindings; only `route.ts` reads `process.env`; Upstash is called over REST with `fetch` | `app/src/lib/resolver/cache/*.ts`, `app/src/app/api/resolve/route.ts`, `app/tests/resolver/route.test.ts` | Reader_Cache uses the same pattern and the same REST client style; the env-reader test's allowlist gains the reader route files |
| The resolver Street_Normalizer keeps ordinal suffixes in the core (`W 61st St` → core `61st`, `W 61 St` → core `61`) | `app/src/lib/resolver/streetKey.ts` | The reader canonicalizes ordinals before normalizing (decision D3, accepted) |
| The Alias_Table lives in `data/ref/aliases.json` and is not yet copied into `app/data/` | `.kiro/specs/district-resolver/design.md` §1.4, `app/scripts/copy-data.mjs` | `copy-data.mjs` gains `aliases.json`, `page_index.json` and `suppressions.json` |
| The resolver harness already has a network guard (`installNetworkGuard` in `app/scripts/eval-resolver.ts`) and pytest tests patch `socket` | `app/scripts/eval-resolver.ts`, `tests/test_corners.py` | The reader harness reuses that guard; a vitest setup file and a pytest autouse fixture block `api.anthropic.com` for every test |

## Architecture

```mermaid
flowchart LR
  subgraph Offline["Offline (Python + TS scripts, free unless marked)"]
    NARA[(data/nara/ny.json, ma.json)]
    PIB[Page_Index builder<br/>pipeline/build_page_index.py]
    SEL[Showcase_Selector<br/>pipeline/select_showcases.py]
    PRE[Showcase_Preread<br/>app/scripts/preread-showcase.ts<br/>PAID, --confirm-spend]
    HAR[Reader_Harness<br/>app/scripts/eval-reader.ts]
    REC[(tests/baselines/pages_*_strip.json<br/>households_*.json)]
    KEYS[(tests/fixtures/*_key.json)]
  end
  subgraph Data["Committed data (copied into app/data/ at prebuild)"]
    PI[(data/ref/page_index.json)]
    SH[(data/ref/showcases.json<br/>showcase_pages.json)]
    SUP[(data/ref/suppressions.json)]
    AL[(data/ref/aliases.json)]
  end
  subgraph Runtime["Next.js route handlers (Node, Vercel Hobby)"]
    LK[POST /api/reader/lookup]
    SC[POST /api/reader/scan]
    RD[POST /api/reader/read]
    LC[GET /api/reader/line/ed/file/line]
    CORE[lib/reader: scanner, matcher,<br/>reader, outcome, evidence]
    RC[Reader_Cache<br/>Upstash, prefix rd:v1:]
    SL[Spend_Ledger + Lookup store<br/>Upstash]
  end
  S3[(NARA S3 bucket)]
  CL[Claude API<br/>Haiku scan / Sonnet read]
  UI[Client orchestrator<br/>séance UI]

  NARA --> PIB --> PI
  NARA --> SEL --> SH
  PI --> SEL
  SH --> PRE
  PRE -->|same keys as routes| RC
  PRE -.batch.-> CL
  REC --> HAR
  KEYS --> HAR
  HAR --> CORE
  PRE --> CORE
  UI --> LK & SC & RD & LC
  LK & SC & RD --> CORE
  CORE --> RC & SL
  CORE --> S3
  CORE -.-> CL
  LC --> S3
  LC --> SUP
  CORE --> PI & SUP & AL
```

### Runtime request flow

The client calls the resolver, splits the typed address into house number and street (leading number token, shared helper `splitAddress`), and starts a Lookup with the candidate ED IDs in resolver order.

```mermaid
sequenceDiagram
  participant C as Client (séance UI)
  participant L as /api/reader/lookup
  participant S as /api/reader/scan
  participant R as /api/reader/read
  participant X as /api/reader/line
  participant K as Reader_Cache / Lookup store
  participant B as S3
  participant M as Claude

  C->>L: {house_number, street, city, eds[]}
  L->>K: SET rd:v1:lk:<id> (TTL 24 h)
  L-->>C: {lookup_id, eds[{ed, page_count, pages[]}], next:{ed, pages[≤16]}}
  loop until scan.finished
    C->>S: {lookup_id, pages[≤16] of next.ed}
    S->>K: MGET cached scans, attempt ledger
    par uncached pages (≤16, ≤4 decoding at once)
      S->>B: GET image (20 s, 1 retry)
      S->>M: Haiku, Address_Crop (≤30 s, 1 retry)
      S->>K: PUT Page_Scan
    end
    S-->>C: {progress, next | finished, read_plan?, result?}
  end
  loop pages of read_plan, ≤4 per request
    C->>R: {lookup_id, pages[≤4]}
    R->>K: GET cached readings
    R->>B: GET image
    R->>M: Sonnet, Household_Crop (≤45 s, 1 retry)
    R->>K: PUT Household_Reading
    R-->>C: {result (whole lookup so far)}
  end
  C->>X: GET line crops (img src, CDN-cached 30 days)
  X->>B: GET image
  X-->>C: JPEG
```

Per-request timing (Req 6.1, 6.2): each scan or read request records `t0`. No new S3 fetch or model call starts after `t0 + 35 s`. Every attempt gets a timeout of `min(nominal, t0 + 50 s − now)`: 20 s for an S3 attempt, 30 s for a scan call, 45 s for a read call. An attempt cut short by the request deadline counts as one failed attempt and is recorded in the attempt ledger. The page is then returned as unscanned (or unread), and the next request makes the second attempt. A page becomes `fetch_failed`, `scan_failed` or `read_failed` only after two failed attempts of that kind. `export const maxDuration = 60` on every reader route.

Read requests are capped at 4 pages so that 4 parallel Sonnet calls fit in one request. A lookup's first read request usually covers all its matched pages (1–2 in practice).

### Why the Lookup state is cache-backed, not signed

A signed stateless token would carry the request, but the Lookup_Caps (100 pages, 120 calls) and the attempt ledger must not be under client control. Upstash is already required (Req 10.4) and supports atomic `HINCRBY`, so the server keeps:

| Key | Type | Content | TTL |
|---|---|---|---|
| `rd:v1:lk:<id>` | string (JSON) | `LookupRecord`: validated request, Street_Key, page lists per ED, created time | 24 h |
| `rd:v1:lk:<id>:n` | hash | `pages` (pages that needed a model scan), `calls` (model calls incl. retries), `budget_stop` (0/1) | 24 h |
| `rd:v1:lk:<id>:att` | hash | `<kind>:<file>` → failed attempt count (kind `f` fetch, `s` scan, `r` read) | 24 h |

`lookup_id` is 128 random bits, base64url (22 characters). An unknown or expired ID is an `invalid_request` (Req 6.9). Concurrent requests for the same lookup are safe: page results are idempotent cache writes, and caps are reserved with `HINCRBY` before each call and released if the call is refused.

## Components and Interfaces

### File layout

| Path | Lang | Role |
|---|---|---|
| `app/src/lib/reader/types.ts` | TS | All request, response and record types (section Data Models) |
| `app/src/lib/reader/validate.ts` | TS | Lookup_Request, scan and read request validation |
| `app/src/lib/reader/pageIndex.ts` | TS | Loads `data/page_index.json`, expands runs to Pages |
| `app/src/lib/reader/images.ts` | TS | `fetchPage` (S3, timeouts, retry classification), `cropBox`, `makeCrop` (sharp), decode semaphore |
| `app/src/lib/reader/prompts.ts` | TS | Scan and read prompts, schemas, Prompt_Versions, `max_tokens` |
| `app/src/lib/reader/model.ts` | TS | `ModelClient` interface, Anthropic SDK binding, `callStructured` |
| `app/src/lib/reader/scan.ts` | TS | `parseScan`, `scanPage` (fetch → crop → call → parse → cache) |
| `app/src/lib/reader/match.ts` | TS | Apartment rule, carry-forward, house/street equality, `findLineMatches` |
| `app/src/lib/reader/read.ts` | TS | `parseReading`, ditto and legibility post-processing, `readPage`, `selectPersons` |
| `app/src/lib/reader/header.ts` | TS | `parseHeader`, `readHeader` (cache → guard → fetch → crop → call → parse → put) for matched Pages (section 17) |
| `app/src/lib/reader/lookup.ts` | TS | Lookup store, progress, current ED, read plan, outcome, result assembly |
| `app/src/lib/reader/evidence.ts` | TS | Evidence builder, Line_Crop geometry, suppression lookup |
| `app/src/lib/reader/cost.ts` | TS | Price_Table, token estimates, Spend_Ledger, caps, env parsing |
| `app/src/lib/reader/cache.ts` | TS | `KvStore`, `ReaderCache`, key functions, validators |
| `app/src/lib/reader/kv/{memory,upstash,file}.ts` | TS | Store bindings |
| `app/src/lib/reader/log.ts` | TS | Typed logger (whitelisted fields only) |
| `app/src/lib/reader/handlers.ts` | TS | Request → Response for each route; no env access |
| `app/src/app/api/reader/{lookup,scan,read}/route.ts` | TS | Route files: read env, bind deps, call handlers |
| `app/src/app/api/reader/line/[ed]/[file]/[line]/route.ts` | TS | Line_Crop route |
| `app/src/app/api/reader/header/[ed]/[file]/route.ts` | TS | Header_Crop route (section 17) |
| `app/scripts/eval-reader.ts` + `app/scripts/reader-eval/{adapter,score}.ts` | TS | Reader_Harness, Recording_Adapter, scorer, Paid_Eval |
| `app/scripts/preread-showcase.ts` | TS | Showcase_Preread (`scan` and `read` stages) |
| `pipeline/build_page_index.py` | Py | Page_Index builder |
| `pipeline/select_showcases.py`, `pipeline/showcases_criteria.md` | Py/md | Showcase_Selector and its documented criteria |
| `pipeline/reader_reference.py` | Py | Writes the Python-scorer reference counts used by the parity test (free) |
| `data/ref/page_index.json`, `west_end_streets.json`, `showcases.json`, `showcase_pages.json`, `suppressions.json` | data | Committed inputs |
| `tests/baselines/reader_baseline.json`, `reader_python_reference.json` | data | Harness baseline, Python reference counts |

Every module below receives its I/O (model client, image fetcher, store, clock, logger) as arguments (Req 16.3).

### 1. Route handlers and HTTP API

All reader routes return `Content-Type: application/json` and `Cache-Control: no-store`, except the Line_Crop and Header_Crop routes. Error bodies are `{ error: ErrorCode, message, invalid_fields? }`.

| Route | Body | Success | Errors |
|---|---|---|---|
| `POST /api/reader/lookup` | `LookupRequest` | 200 `LookupStarted` | 400 `invalid_request`; 503 `reader_unavailable` (Page_Index unreadable, Upstash missing) |
| `POST /api/reader/scan` | `ScanRequest` | 200 `ScanResponse` | 400 `invalid_request`; 503 `reader_unavailable` |
| `POST /api/reader/read` | `ReadRequest` | 200 `ReadResponse` | 400 `invalid_request`; 503 `reader_unavailable` |
| `GET /api/reader/line/:ed/:file/:line` | none | 200 `image/jpeg` | 404 (unknown page, bad line, suppressed); 502 `source_unavailable` |
| `GET /api/reader/header/:ed/:file` | none | 200 `image/jpeg` | 404 (unknown page); 502 `source_unavailable` |

Route files are the only reader files that read `process.env` (Req 12.5). They read `ANTHROPIC_API_KEY`, the Upstash pair (`upstashCredentials()` from the resolver), `READER_DAILY_BUDGET_USD`, `READER_MAX_PAGES` and `READER_MAX_CALLS`, then build a `ReaderDeps` object. `app/tests/resolver/route.test.ts`'s env-reader allowlist is extended with the five reader route files.

Missing secrets (Req 12.6): with no Upstash pair, `lookup`, `scan` and `read` return 503 `reader_unavailable` before any work, because the Lookup store cannot exist. With no Anthropic key, the model client is `null`. Cached pages are still served, and any page that needs a model call gets the reader-unavailable notice (`notice: "reader_unavailable"`) in place of a call. No message names a variable value.

`handlers.ts` holds `handleLookup`, `handleScan`, `handleRead` and `handleLineCrop`. Each takes `(req: Request, deps: ReaderDeps)` and is tested without Next.js, like `handleResolve`.

```ts
interface ReaderDeps {
  pageIndex: () => Promise<PageIndex>;          // throws → reader_unavailable (Req 2.4)
  aliases: () => Promise<AliasIndex>;
  suppressions: () => Promise<SuppressionSet>;
  cache: ReaderCache;                           // Upstash, prefix rd:v1: (shared with the Showcase_Preread)
  store: KvStore;                               // Upstash (Lookup store, Spend_Ledger)
  model: ModelClient | null;                    // null when ANTHROPIC_API_KEY is missing
  fetchImage: (url: string, timeoutMs: number) => Promise<Uint8Array>;
  limits: { dailyBudgetMicro: number | null; maxPages: number; maxCalls: number };
  now: () => number;                            // ms; UTC day derived from it
  log: ReaderLogger;
  randomId: () => string;
}
```

### 2. Validation (`validate.ts`)

`validateLookupRequest(body, pageIndex) → { ok: true, value } | { ok: false, invalid_fields }` (Req 1.1, 1.2):

- `house_number`: trimmed, matches `^\d{1,6}(?:[A-Za-z]|\s?1/2|½)?$`.
- `street`: 2–100 characters, at least one `\p{L}`, and `normalize(canonicalStreet(street))?.core` is non-empty.
- `city`: `manhattan` or `boston`.
- `eds`: array of 1–4 strings, no duplicates, each a key of `pageIndex.cities[city]`.

All four checks run, so `invalid_fields` names every failing field. Validation happens before any store, S3 or model access. A rejected request gets no Lookup_Id.

`validateScanRequest` (Req 6.9): `lookup_id` resolves to a Lookup record; `pages` holds 1–16 distinct file names, all Pages of one ED that the scan has reached (the current ED, or an earlier candidate ED that is already complete; a Page of a later ED is invalid). A Page that already has a cached Page_Scan is accepted and answered from the cache with no S3 request and no model call, which is what a repeat lookup over a warm cache sends (`LookupStarted.next` is computed before the cache is read). `validateReadRequest`: `pages` holds 1–4 distinct file names, each in the lookup's read plan. A failed check changes nothing in the store.

### 3. Page_Index (`pipeline/build_page_index.py`, `pageIndex.ts`)

The builder reads `data/nara/ny.json` (place exactly `New York`) and `data/nara/ma.json` (place exactly `Boston, Suffolk`) with `lib.eds()`. For each distinct `ed`, it appends one **run** per metadata record, in metadata order (Req 2.1, 2.2). Each run records the record's `schedule_image.folder`, the longest common prefix of its file names, and the file-name suffixes. Prefix compression keeps the file under the 5,000,000-byte limit (Req 2.3) and is lossless.

```json
{
  "schema_version": 1,
  "cities": {
    "boston": {
      "15-346": [
        { "folder": "<roll 3489 folder>", "prefix": "<common prefix>", "files": ["0101.jpg", "0102.jpg"] },
        { "folder": "<roll 3490 folder>", "prefix": "<common prefix>", "files": ["0001.jpg"] }
      ]
    },
    "manhattan": { "31-1450": [ { "folder": "...", "prefix": "...", "files": ["..."] } ] }
  }
}
```

The image index of a file is its position in the concatenation of an ED's runs, so index 0 is the cover sheet (Req 2.1). Output is `json.dumps(sort_keys=True, separators=(",", ":"))` plus LF, written to a temp file and renamed only after every check passes (Req 2.3, 2.5). Check failures exit 1 with the cause:

- a missing or unparseable metadata file;
- an output over 5,000,000 bytes;
- any ED in `data/outlines/manhattan.geojson` or `boston.geojson` (feature property `ed`) with no entry, or with only a cover sheet. Every such ED ID is listed (Req 2.6).

`pageIndex.ts` loads the copy in `app/data/page_index.json` once per instance (a failed load is retried, like `onceOnSuccess`). It exposes `pages(city, ed): Page[]`, where `Page = { ed, file, folder, image_index }` and `image_index ≥ 1`, plus `page(ed, file)`.

### 4. Images and crops (`images.ts`)

**Fetch** (Req 3.1–3.3, 3.7): URL `https://nara-1950-census.s3.us-east-2.amazonaws.com/${folder}/${file}`, with path segments URL-encoded. One attempt is one `fetch` with `AbortSignal.timeout(t)`. Timeouts, connection errors and HTTP 5xx are retryable. Any other non-2xx is final immediately. There is no IIIF code path. A body that sharp cannot decode is `fetch_failed`, with no retry.

**Crop geometry** mirrors `pipeline/lib.py crop()` exactly (Req 3.6):

```ts
function cropBox(W: number, H: number, [x, y, w, h]: Box) {
  const left = Math.trunc((W * x) / 100), top = Math.trunc((H * y) / 100);
  const right = Math.trunc((W * (x + w)) / 100), bottom = Math.trunc((H * (y + h)) / 100);
  const cw = right - left, ch = bottom - top;
  const s = Math.min(1, 2576 / Math.max(cw, ch), Math.pow(3_750_000 / (cw * ch), 0.5));
  const out = s < 1 ? [Math.trunc(cw * s), Math.trunc(ch * s)] : [cw, ch];
  return { left, top, right, bottom, width: out[0], height: out[1] };
}
const BOX_STRIP: Box = [5, 17, 13, 52];   // Address_Crop
const BOX_TOP: Box = [5, 17, 88, 52];     // Household_Crop
```

JavaScript and Python both evaluate `W * x / 100` left to right in IEEE doubles, so the integer boxes agree. Python's `** 0.5` and `Math.pow(…, 0.5)` can differ in the last bit. The parity test (Property 2) therefore checks TS against a golden table that Python writes, rather than assuming agreement.

`makeCrop(bytes, box) → { jpeg, width, height }` runs `sharp(bytes).extract(box).grayscale().resize(width, height, { kernel: "lanczos3", fit: "fill" }).toColourspace("b-w").jpeg({ quality: 85 })`. The output is single-channel, at quality 85 like `jpeg_bytes()`. Pixel values may differ slightly from PIL. Parity is defined on the box and the output size, as Req 3.6 states. A semaphore allows at most 4 concurrent decodes per instance, which keeps peak memory near 4 × 21 MB of raw grayscale.

### 5. Prompts, schemas and the model client (`prompts.ts`, `model.ts`)

```ts
export const SCAN_MODEL = "claude-haiku-5-5";
export const READ_MODEL = "claude-sonnet-5-5";
export const SCAN_PROMPT_VERSION = "scan-2026-11-22a";
export const READ_PROMPT_VERSION = "read-2026-11-22a";
export const SCAN_MAX_TOKENS = 16000;  // run_pages.py (Req 4.1)
export const READ_MAX_TOKENS = 8000;   // 30 people ≈ 3,600 tokens; prototype used 20000 (decision D6)
export const EFFORT = "low";           // the recorded baselines were made at effort "low"
```

**Scan prompt and schema:** `PROMPT` and `SCHEMA` of `pipeline/run_pages.py`, copied verbatim (column 1 street rule, column 2 house and unit rule, crossed-out corrections, "Do not infer"). The schema is `{entries: [{line: integer, house_number, unit, street: string, confidence: "high"|"low"}]}` with `additionalProperties: false` at both levels.

**Read prompt:** the `run_households.py` prompt with the age line replaced and three lines added. The full text:

```text
This image shows lines 1-30 of a page of the handwritten 1950 United States census (Form P1).
Transcribe every person listed. For each line that names a person, return:
- line: printed line number
- surname, given_name: as written ("Last name first" column). A dash or ditto mark under a surname means the same surname as the line above: write that surname out and set surname_from_ditto to true; otherwise set surname_from_ditto to false.
- relationship: relationship to head as written (head, wife, son, lodger, ...). If crossed out and replaced, give the replacement; if only crossed out, give "".
- sex: "M" or "F"
- age_as_written: the age exactly as written, as text ("34", "3/12" for an infant recorded in months, "" if it cannot be read).
- birthplace: state or country, spelled out in full (e.g. "Ill." -> "Illinois").
- occupation, industry: columns 20a and 20b as written, "" if blank.
- legibility: "clear" if every value on the line is clearly legible; "unclear" if any value is uncertain or any field other than the names cannot be read; "illegible" if the surname or given name cannot be read.
If a value cannot be read, return "" for it. Never guess or correct a value.
Spell names exactly as the enumerator wrote them, even if unusual. Skip lines that say "No one home", "vacant" or similar, and lines that are struck through.
```

**Read schema:** `{persons: [{line: integer, surname, given_name: string, surname_from_ditto: boolean, relationship, sex, age_as_written, birthplace, occupation, industry: string, legibility: "clear"|"unclear"|"illegible"}]}`, all fields required, `additionalProperties: false` at both levels (Req 7.2, 7.13). The parser enforces `line` 1–30. Line limits are not written into the schema because numeric bounds may not be supported by structured outputs.

**Privacy:** no prompt mentions race, color or column 9, and no schema has a field for them (Req 12.1). `prompts.ts`, `types.ts` and `cache.ts` must not contain those words even in comments, because the offline check scans their whole text (Req 12.4).

**Prompt-version lock:** `app/src/lib/reader/prompts.lock.json` stores `{scan: {version, sha256}, read: {version, sha256}}`, where each hash is taken over prompt + canonical schema JSON + model + max_tokens. A test fails when a hash changes but its version string does not. The cache then can never serve results from an old prompt under the new version (Req 10.1).

**Model client:**

```ts
interface ModelRequest { model: string; maxTokens: number; prompt: string; schema: object; imageJpeg: Uint8Array; }
interface ModelResult {
  text: string | null; stopReason: string | null;
  usage: { input: number; output: number } | null;    // null when the call ended without usage
  error?: "timeout" | "network" | "api";
}
interface ModelClient { call(req: ModelRequest, timeoutMs: number): Promise<ModelResult>; }
```

`anthropicClient(apiKey)` wraps `@anthropic-ai/sdk` `messages.create({ model, max_tokens, output_config: { effort: "low", format: { type: "json_schema", schema } }, messages: [{ role: "user", content: [image, text] }] })` with `maxRetries: 0`, since our own retry and cost accounting own retries. The binding never throws. It always returns a `ModelResult`, so the cost code sees every call (Req 4.3, 11.1, 11.2).

### 6. Scanner (`scan.ts`) and matcher (`match.ts`)

**`parseScan(text) → PageScan | null`** (Req 4.2, 12.3): `JSON.parse`, then require `entries` to be an array of objects with the five fields of the right types. Entries whose `line` is not an integer 1–30 are dropped. The first entry wins for a repeated line. Each kept entry is rebuilt from exactly the five Scan_Entry fields, which drops any extra field. Values are not trimmed or changed. Output is `{ v: 1, entries }`, sorted by line. A stop reason of `max_tokens`, or a schema failure, returns `null`, which counts as a failed attempt (Req 4.5).

**`scanPage(page, deps, deadline) → ScanOutcome`:**
1. Cached scan under `scanKey(page)` → return it, with no fetch and no call (Req 6.3).
2. Guards, in order: caps (section 7), model present, budget reservation. A refusal returns `{ state: "unscanned", stop: "cap" | "budget" | "unavailable" }`.
3. Fetch with one retry, then crop to BOX_STRIP, then call with one retry. Each failed attempt increments `att` (`f:` or `s:`). Two failed fetch attempts give `fetch_failed`, two failed scan attempts give `scan_failed`. When time runs out, the result is `unscanned`.
4. On success, `await cache.putScan(key, scan)` before the response (Req 4.4, 6.4). Failures are never written (Req 3.7, 10.6).

**Street text canonicalization (decision D3):** `canonicalStreet(s)` replaces `\b(\d+)(st|nd|rd|th)\b` with `$1` (case-insensitive) before `normalize()`. It applies on both sides of every comparison and in validation.

**`streetMatch(a, b, city, aliases): boolean`** (Req 5.4, Street_Match): let `ka = normalize(canonicalStreet(a))` and `kb = normalize(canonicalStreet(b))`. They match when `ka.dir === kb.dir && ka.core === kb.core && (ka.type === kb.type || !ka.type || !kb.type)`. They also match when an alias entry of the city has `old`/`new` keys that match `ka` and `kb` (either way round) under the same rule. Vanished entries add no relation. The relation is symmetric by construction.

**`houseEqual(a, b)`** (Req 5.4): `canon(h) = { digits: h.replace("½", "1/2").replace(/[^0-9/]/g, ""), suffix: (h.match(/\d\s*([A-Za-z])\s*$/)?.[1] ?? "").toLowerCase() }`. The two are equal when both `digits` and `suffix` are equal. A suffix on one side only is not equal.

**`applyApartmentRule(e)`** (Req 5.1): if `/^\d{1,2}$/.test(e.house_number.trim())`, return `{ ...e, house_number: "", unit: e.unit ? `${hn} ${e.unit}` : hn }`.

**`carryForward(pages: PageScanSlot[]) → EffectiveLine[][]`** (Req 5.2, 5.3): input is one ED's Pages in image order, each slot either a Page_Scan or a failure or unscanned marker. Output is 30 `EffectiveLine { line, house, street, written, confidence }` per scanned Page. State `(house, street)` starts empty and is reset to empty after any non-scanned slot or any image-index gap (Req 5.3). For each line 1–30:
- If the line has a Scan_Entry with a non-empty (post-apartment-rule) `house_number`, set `house` from it, `written = true`.
- If that entry's `street` is non-empty, set `street` from it.
- A line with no Scan_Entry, or with an apartment-only entry, keeps the carried state.

**`findLineMatches(effective, request, city, aliases) → LineMatch[]`** (Req 5.4–5.9): a line is `exact` when `houseEqual(line.house, req)` and `streetMatch(line.street, req.street)`. It is `street_unconfirmed` when `houseEqual` holds and `line.street === ""`. Otherwise it is no match, including a non-empty street that does not match (Req 5.6). A Line_Match is a maximal run of consecutive lines (in image order, then line order, crossing to the next Page only when it is consecutive and scanned) that share one Match_Strength. Each run lists one segment per Page `{ file, image_index, first_line, last_line }`. `low_confidence` is true when any line of the run has a Scan_Entry with `confidence: "low"` (Req 5.9). Runs are ordered by first segment image index, then first line (Req 5.7).

Merging adjacent dwellings at the same address into one run is deliberate (decision D4). Two apartments of one building on consecutive lines are one household list for the user. The rule also makes carry-forward idempotent (Req 5.10): re-running `carryForward` on its own output, with every line treated as written, yields the same effective addresses and therefore the same runs.

### 7. Cost controls (`cost.ts`)

**Price_Table** (USD per MTok, from `run_pages.py`):

| Model | Input | Output | Batch input | Batch output |
|---|---|---|---|---|
| `claude-haiku-5-5` | 0.10 | 0.50 | 0.05 | 0.25 |
| `claude-sonnet-5-5` | 2.00 | 10.00 | 1.00 | 5.00 |

Costs are kept in integer **micro-dollars**, so `INCRBY` is exact. `costMicro(model, in, out, batch=false) = ceil((in·pIn + out·pOut) · (batch ? 0.5 : 1))`, where the prices are in micro-dollars per token (USD/MTok).

**Input estimate:** `estIn = ceil(width·height / 750) + 600`. This is the image-token formula from Claude's vision docs plus a fixed allowance for prompt and schema. For an Address_Crop of 558 × 2,564 it gives 2,508 against a measured 2,673. The estimate is used only for worst-case reservations. It is multiplied by 1.25 for safety: `worstMicro = costMicro(model, ceil(1.25·estIn), maxTokens)`. Worst case is about $0.0084 for a Haiku scan and $0.096 for a Sonnet read.

**Spend_Ledger:** key `rd:v1:spend:<YYYY-MM-DD>` (UTC), integer micro-dollars, `EXPIRE` 8 days.
- Before a call: `total = INCRBY key worst`. If `total > budgetMicro`, then `DECRBY key worst` and refuse (Req 11.3). Concurrent requests cannot jointly overspend, because each reservation is atomic.
- After a call: `INCRBY key (actual − worst)` when the call reported usage, and nothing when it did not, so the worst case stays booked (Req 11.1, 11.2).
- Any ledger read or write error refuses the call (Req 11.9).
- Budget refused, unset or invalid (`parseBudget(env)` returns `null` unless the value is a finite number > 0) → cache-only mode (Req 11.4, 11.5). The lookup gets `notice: "budget_exhausted"` and `budget_stop = 1` on the Lookup record.

**Lookup_Caps** (Req 11.6, 11.7): `parseCap(v, default)` accepts `^\d+$` > 0, else the default (100 pages, 120 calls). Before the first model call for a page, `HINCRBY n pages 1`. Before every call (retries included), `HINCRBY n calls 1`. If either exceeds its cap, the counter is decremented back and the call is refused with `stop: "cap_pages"` or `"cap_calls"`. Household reads count against `calls`.

**Expected per-lookup cost** (measured tokens):
- Scan: 2,700 in / 900 out on Haiku = $0.00072 per page, or $0.031 for 43 pages.
- Read: 5,550 in / 2,000 out on Sonnet = $0.031 per page.

A 43-page lookup with 2 matched pages (original plus callback) costs about $0.093, under the $0.15 of Req 11.8 and near the $0.10 target. The 8-page read limit puts the worst real lookup at about 100 × $0.00072 + 8 × $0.031 ≈ $0.32.

### 8. Household reader (`read.ts`)

**`parseReading(text, stopReason?) → HouseholdReading | null`** (Req 7.2, 7.9, 7.10, 7.13, 7.14, 12.2). It separates structural failures, which reject the whole reading, from field failures, which are repaired field by field.

- **Structural failures return `null`** (a failed attempt, retried once): a `max_tokens` stop; text that is not JSON; a value that is not an object; `persons` missing or not an array; an entry that is not an object; an entry whose `line` is not an integer; and any entry whose `legibility` is the marker `unknown`. The `unknown` rule exists because the Recording_Adapter gives `unknown` to every old recording, and such a reading must never reach a user through the parser or the cache (Req 7.13). Old behaviour that rejected a whole reading because one person had one bad field is gone: it threw away good data.
- **Kept as before:** integer lines outside 1–30 are dropped, the first entry per line wins, extra keys are discarded, each person is rebuilt from exactly the 11 fields, and the output is `{ v: 1, persons }` sorted by line.
- **Field failures keep the person** (Req 7.14). A field fails when it is missing, has the wrong type, or (for `legibility`) is neither `clear`, `unclear` nor `illegible` and is not the marker `unknown`. The failing field is replaced by its uncertain value, and the person's legibility is raised to at least `unclear` (never lowered). Nothing is converted, corrected or guessed: a number `34` in `age_as_written` becomes `""`, not `"34"`.

**Uncertain-field representation (decision D10).** The types stay exactly as in Data Models: no `null`, no new field. The existing "cannot be read" form of a string field is `""` (Req 7.5), so every one of the 8 string fields becomes `""`. `surname_from_ditto` becomes `false`, which records only that no ditto mark was recorded; it never triggers the ditto rule, so no surname is filled in from another line, and the raised legibility marks the line as uncertain. `legibility` itself becomes `unclear`. An empty surname or given name then reaches `postProcess`, which raises legibility to `illegible` as for any unreadable name.

**Cache validity is strict** (Req 10.9). `parseReadingValue` is the lenient parser for fresh model output. The cache validates with `isCanonicalReading(value)`: the value must be `{ kind: "reading", v: 1, persons }` and parsing it must change nothing (no field repaired, nothing dropped, no extra key, sorted, unique lines, no `unknown`). Anything else is a miss, so a damaged cached value is never silently repaired.

**Post-processing** `postProcess(reading)`. It runs after parsing and before caching, so the cache holds final values. It is idempotent.
1. **Ditto** (Req 7.4): walk persons in line order, keeping `lastWritten` = surname of the latest person with `surname_from_ditto === false` and a non-empty surname. A ditto person gets `surname = lastWritten`. If there is none, it gets `surname = ""` and legibility raised to at least `unclear`.
2. **Unreadable names** (Req 7.5): an empty `given_name`, or an empty non-ditto `surname`, raises legibility to `illegible`. Raising follows the order `clear < unclear < illegible` and never lowers a value. No value is ever filled in or corrected (Req 7.6, 9.5).

**`readPage(page, deps, deadline)`** works like `scanPage`: Household_Crop (BOX_TOP), Sonnet, 45 s nominal timeout, one retry, `r:` attempts, `read_failed` after two failed attempts, and the result written to `readKey(page)` before returning (Req 7.1, 7.9, 7.11). At most one successful call per Page per Prompt_Version: a cached reading short-circuits. Within a request, pages are deduplicated, so one reading serves every Line_Match on that page (Req 7.2).

**`selectPersons(reading, segment)`** (Req 7.7, 7.8) returns the persons with `first_line ≤ line ≤ last_line`, in ascending order. An empty result makes the segment `no_persons`.

**Read plan** (Req 7.12): the distinct Pages of all Line_Matches in candidate-ED order, then image order. The first 8 make up `read_plan`, and later pages are `not_read`. Cached pages count toward the 8.

### 9. Evidence, Line_Crop and suppression (`evidence.ts`)

**Evidence** (Req 8.1, 8.2):

```ts
interface Evidence {
  ed: string; file: string; image_url: string; image_index: number; line: number;
  line_crop_url: string;                 // /api/reader/line/<ed>/<file>/<line>
  line_box_pct: { x: number; y: number; w: number; h: number }; // for the full-page zoom outline
}
```

`buildEvidence(page, line)` builds it from the Page_Index entry. `validEvidence(e)` checks that every field is non-empty, that `image_index ≥ 1` and `line` is 1–30, and that `image_url` and `line_crop_url` encode the same ED, file and line. A person whose Evidence fails the check is dropped and logged as `evidence_invalid` (Req 8.2).

**Line_Crop geometry** (Req 8.4), from the line number and page size only:

```
T = trunc(H·17/100), B = trunc(H·69/100), L = trunc(W·5/100), R = trunc(W·93/100)
p = (B − T) / 30                         // line pitch (~85 px on a 4,900 px page)
c(n) = T + (n − 0.5)·p                   // centre of line n, evenly spaced
top = max(0, floor(c(n) − 1.25·p)), bottom = min(H, ceil(c(n) + 1.25·p))
crop (L, top, R, bottom) → grayscale → resize to width 1600 (lanczos3) → JPEG q80, no metadata
```

The margin is 0.75 pitch beyond the line's own half-height, more than the required half line, which absorbs scan offsets. The output is a pure function of (image bytes, line) with a pinned sharp version and fixed encoder options, so it is byte-identical across requests.

**Route** `GET /api/reader/line/:ed/:file/:line` (Req 8.3–8.8):
1. Return 404 if `line` is not `^([1-9]|[12]\d|30)$`, the page is not in the Page_Index, or the (ed, file, line) is suppressed. None of these makes an S3 request.
2. Fetch the image with an 8 s timeout and no retry. On failure, return 502 `{error: "source_unavailable"}` with `Cache-Control: no-store`.
3. Return 200 `image/jpeg` with `Cache-Control: public, max-age=2592000, s-maxage=2592000, immutable`.

The route makes no model call.

**Suppression_List** `data/ref/suppressions.json`: `{schema_version: 1, entries: [{ed, file, line, added: "YYYY-MM-DD"}, {ed, file, added: "YYYY-MM-DD"}]}`. An entry with a `line` is a person entry; an entry with no `line` is a header entry (section 17, Req 18.18). The loader builds one `Set` of `"${ed}|${file}|${line}"` for person entries and `"${ed}|${file}|header"` for header entries. It is applied at result assembly, so cached readings are filtered too (Req 9.6). A suppressed line appears as `{ line, status: "suppressed" }` with no person fields and no crop URL. A removal is a commit plus a redeploy. A Vercel deployment starts with an empty CDN cache, so the redeploy also stops serving the old line crop.

### 10. Lookup orchestration and outcome (`lookup.ts`)

**`progress(record, scans, att, n) → Progress`:** for each ED, every Page is in one of these states: `scanned` (cached Page_Scan), `fetch_failed`, `scan_failed` (two failed attempts recorded), or `unscanned`. An ED is complete when no Page is `unscanned` (Req 6.5). The **current ED** is the first ED, in request order, that is not complete. The scan is **finished** when either:
- the first complete ED in request order that has Line_Matches has been reached (Req 6.6), or
- every ED is complete (Req 6.7), or
- a cap or budget stop means nothing more can be scanned.

`next` is the first 16 `unscanned` Pages of the current ED. The scanner never sees Pages of a later ED until the current one is complete (Req 1.4).

**`outcome(progress, matches, n) → LookupOutcome`** (Req 9.1) applies the rules in order:
1. `found`: any `exact` match.
2. `found_unconfirmed`: any `street_unconfirmed` match.
3. `budget_exhausted`: `budget_stop` is set and no Page of the lookup has a Page_Scan.
4. `incomplete`: any Page is failed, or unscanned because of a cap or budget stop.
5. `not_found`: otherwise. Every Page has a Page_Scan.

The messages come from fixed templates per outcome. Only `not_found` uses the "not found on the census pages" template (Req 3.8, 9.2, 9.3). Cap stops add `notice: "cap_pages" | "cap_calls"` naming the cap (Req 11.6).

**`assembleResult(record, deps) → LookupResult`:** recomputes matches from cached scans, loads cached readings for pages in the read plan, applies `selectPersons`, Evidence and suppression, and sets the Line_Status of each segment:
- `read`: the segment has persons;
- `no_persons`;
- `read_failed`;
- `not_read`: the page is beyond the read limit;
- `pending`: the page is in the read plan but not yet read (transient).

It attaches `match_strength`, `street_note: "street not legible on the page"` for `street_unconfirmed` matches (Req 9.4), `low_confidence`, and `report_link` whenever there is any Line_Match (Req 9.8). `REPORT_LINK` is a committed constant in `app/src/lib/reader/config.ts`.

### 11. Reader_Cache and stores (`cache.ts`, `kv/*`)

```ts
interface KvStore {                              // the commands the reader needs, nothing more
  get(key: string): Promise<string | null>;
  mget(keys: string[]): Promise<(string | null)[]>;
  set(key: string, value: string, ttlSec?: number): Promise<void>;
  incrBy(key: string, by: number, ttlSec?: number): Promise<number>;
  hincrBy(key: string, field: string, by: number, ttlSec?: number): Promise<number>;
  hgetall(key: string): Promise<Record<string, string>>;
}
interface ReaderCache {
  getScan(page: PageRef): Promise<PageScan | null>;       // invalid or unreadable → null (miss)
  getScans(pages: PageRef[]): Promise<(PageScan | null)[]>;
  putScan(page: PageRef, scan: PageScan): Promise<void>;  // never throws; logs key only on failure
  getReading(page: PageRef): Promise<HouseholdReading | null>;
  putReading(page: PageRef, r: HouseholdReading): Promise<void>;
  getHeader(page: PageRef): Promise<PageHeader | null>;    // invalid or unreadable → null (miss)
  putHeader(page: PageRef, h: PageHeader): Promise<void>;  // never throws; logs key only on failure
}
```

**Keys** (Req 10.1), prefix `rd:v1:`, which shares nothing with `geo:v1:` (Req 10.4):
- `rd:v1:scan:<SCAN_MODEL>:<SCAN_PROMPT_VERSION>:<ed>:<file>`
- `rd:v1:read:<READ_MODEL>:<READ_PROMPT_VERSION>:<ed>:<file>`
- `rd:v1:hd:<HEADER_MODEL>:<HEADER_PROMPT_VERSION>:<ed>:<file>` (section 17; Req 18.7)

Fields are joined with `:`. ED IDs, model IDs and versions never contain `:`, and file names are percent-encoded, so the key is injective.

**Bindings:**
- `MemoryKv`: tests, including the Showcase_Preread tests (Req 10.5).
- `UpstashKv`: REST over `fetch`, same pattern as `UpstashGeocodeCache`, with a 3 s timeout. Errors in `get`/`mget` become misses (Req 10.7). Errors in `set` are logged as `cache_write_failed` with the key only and swallowed (Req 10.8). `incrBy` and `hincrBy` errors throw, because the ledger and caps must fail closed. The route handlers and the Showcase_Preread both bind this, with the same `rd:v1:` key functions, so pre-read results are found by runtime lookups (Req 10.4, 10.5).
- `FileKv`: a local JSON file, `{schema_version: 1, entries: {key: valueJson}}` with sorted keys, temp file and rename. Only offline tools use it: the Reader_Harness and Paid_Eval, with files under `tests/results/` (gitignored). No committed file holds Page_Scans, Household_Readings or other person data (Req 10.5).

Values are canonical JSON (fixed field order), `{kind: "scan" | "reading", v: 1, ...}`. `getScan` validates with `parseScan`'s check, requiring that parsing changes nothing, and `getReading` with the strict `isCanonicalReading` (section 8), so the lenient field repair of Req 7.14 never touches a cached value. A value that fails is a miss, and the next good result overwrites it (Req 10.9). Values have no expiry (Req 10.2).

### 12. Showcase_Selector (`pipeline/select_showcases.py`)

Reads only `data/nara/ma.json`, `data/nara/ny.json`, `data/ref/west_end_streets.json` and `data/ref/page_index.json`, and makes no network or model call (Req 17.1). On every run it prints the criteria from `pipeline/showcases_criteria.md` and the street list (Req 17.2).

- **Ward** (Req 17.3): a metadata ward field if one exists (`ward`). Otherwise the first match of `(?i)\bward\s*(?:no\.?\s*|#\s*)?(\d+)\b` in the district name, then in the description. `int(group) == 3`, so "Ward 13" and "Ward 30" do not match.
- **Bounded-by clause:** the text after the first case-insensitive `Bounded by`, up to `This Enumeration` or the end. It is parsed with `tiger2.parse_sides()`, which handles `N/A`, comma-separated multi-street sides and split points. Split points are removed before comparison.
- **West End** (Req 17.4): ward 3, at least one boundary, and every boundary in `west_end_streets.json`. Street boundaries are compared by `street_key.normalize(canonical_street(name))`. Non-street entries (`Charles River`) are compared as lowercased, whitespace-collapsed text.
- **San Juan Hill** (Req 17.5): every boundary is in the fixed allowed set: W 59th to W 65th St, Amsterdam Ave, West End Ave, 11th Ave, 12th Ave, Hudson River. The set also holds spelled-out variants (`Eleventh Avenue`, `Twelfth Avenue`), listed in the criteria file.
- **Reported, not selected** (Req 17.6): Boston EDs with no determinable ward, and EDs with no Bounded-by clause.
- **Output** (Req 17.7, 17.8): `data/ref/showcases.json`, `{schema_version: 1, eds: [{ed, city, showcase, district_name, description}]}`, sorted by (city, ed), `json.dumps(indent=1, ensure_ascii=False, sort_keys=True)` + LF, written by temp file and rename. Counts are printed against 21 and 19, with a warning on mismatch and exit 0 (Req 17.9). A selected ED missing from the Page_Index, or an unreadable metadata file, exits 1 and leaves the old file untouched (Req 17.10).

`data/ref/showcase_pages.json` (`{schema_version: 1, pages: [{ed, file, note}]}`, ≤ 60) is curated by hand after Stage 1, for example by browsing the warm scans by street. The coordinator reviews both files before any `--confirm-spend` run (Req 17.12).

### 13. Showcase_Preread (`app/scripts/preread-showcase.ts`)

`npm --prefix app run preread -- <scan|read> [--confirm-spend]`. It runs on the builder's machine and reads `ANTHROPIC_API_KEY` and the Upstash pair (`upstashCredentials()`) from the environment only. It binds the Reader_Cache to `UpstashKv` with the same `rd:v1:` key functions as the route handlers, so every result lands under the runtime key (Req 10.5, 13.11). Nothing it produces is committed to git. Selection reads the cache, so the Upstash pair is needed in every mode: if it is missing, the command prints the cause without any value, exits 1, and makes no call and no write. The tests bind `MemoryKv` and a mock batch client instead.

```mermaid
flowchart TD
  A[Load showcases.json + Page_Index; validate 13.1] -->|fail| X1[print cause + IDs, exit 1, no call, no write]
  A --> U{Upstash pair set?}
  U -->|no| X3[print cause without values, exit 1, no call, no write]
  U -->|yes| B[Print counts vs 21 / 19, warn on mismatch 13.3, 13.17]
  B --> C{stage}
  C -->|scan| D[Select every Page of every Showcase_ED without cached scan 13.4]
  C -->|read| E[Validate showcase_pages.json 13.5] -->|fail| X1
  E --> F[Select listed Pages without cached reading 13.7;<br/>drop those without cached scan as 'scan missing' 13.8]
  D & F --> G{selected = 0?}
  G -->|yes| Z[print 'no page needs work', exit 0 13.14]
  G -->|no| H[Print count + estimate at Batch_Price 13.9]
  H --> I{--confirm-spend?}
  I -->|no| Z2[exit 0, no call 13.10]
  I -->|yes| J{API key set?}
  J -->|no| X2[print cause, exit 1 13.18]
  J -->|yes| K[Fetch + crop with runtime images.ts; build requests with runtime prompts.ts<br/>chunk ≤ 200 MB; submit; record batch IDs in data/cache/preread_batches.json]
  K --> L[Poll every 60 s; stream results]
  L --> M[parseScan / parseReading + postProcess; write Upstash under runtime keys; list failures 13.11, 13.12]
  M --> N[Report counts + actual batch cost; exit 1 if any failed 13.13]
```

- Request `custom_id`s are `p<index>` into the selection list. That satisfies the API's ID pattern and maps each result back to its page.
- `data/cache/preread_batches.json` (gitignored) records submitted batch IDs per stage and selection hash. A re-run with the same selection resumes polling and does not resubmit.
- If submission is rejected, nothing is written (Req 13.18).
- Estimate (Req 13.9): `pages × costMicro(model, measuredIn, measuredOut, batch=true)`, with measured tokens of 2,700 / 900 for scan and 5,550 / 2,000 for read. 1,199 pages give $0.43 and 60 pages give $0.93, within the $0.80 and $1.50 bounds of Req 13.16.
- Pages not pre-read take the normal lookup path (Req 13.15, 13.19). Nothing in the runtime treats showcase pages specially.

### 14. Reader_Harness (`app/scripts/eval-reader.ts`)

**Language:** TypeScript, because Req 14.1 scores the adapted results through the runtime post-processing (`parseScan`, `applyApartmentRule`, `parseReading`, `postProcess`), and that code is TS. The scoring rules are ported from `score.py` and `run_households.py`. Equivalence is proven, not assumed:
- `pipeline/reader_reference.py` (free, offline) runs `score.score`, `score.lookups` and `run_households.score` on the four recordings and writes `tests/baselines/reader_python_reference.json`.
- `tests/test_reader_reference.py` asserts that the committed file equals a fresh Python run.
- A vitest test runs the TS scorer with the apartment rule disabled and asserts identical counts (Property 25).

Commands: `npm --prefix app run eval:reader [-- --update-baseline]`. Pytest wrapper `tests/test_reader_harness.py` runs the same CLI through `npx tsx` so that `.venv/bin/pytest -q` gates it too.

Run order:
1. Install the network guard (`installNetworkGuard` from `eval-resolver.ts`). Any attempt exits 1 naming the host, and the baseline is untouched (Req 14.2).
2. Hash both Answer_Keys (sha256 of bytes) and compare with `reader_baseline.json`. A mismatch exits 1 naming the key, before scoring (Req 14.10).
3. For each Answer_Key page, check that a Recorded_Response exists and adapt it. A missing or bad recording exits 1 naming ED and page (Req 14.12).
4. Score:
   - House numbers: on adapted Scan_Entries after the apartment rule, using `score.py`'s rules (same line, or ±1 when that line has no key entry; denominator = matched non-excluded entries with a house; missed lines counted separately) (Req 14.3).
   - Households: by line. A missing person counts wrong in every field. Age is correct when `age_as_written === String(key.age)` (Req 14.4).
   - Lookup pairs (Req 5.11): run `carryForward` and `findLineMatches` per key ED with each key house and street, and count the (ED, house, page) pairs found. The count must be ≥ the Python `lookups()` pair count from the reference file.
5. Compare unrounded ratios. Equality passes (Req 14.5). Floors are Sonnet house 0.99, Haiku house 0.97, Sonnet surname close 0.95 and Sonnet given close 0.95 (Req 14.6). Baseline ratios for the same four measures are checked too (Req 14.7).
6. Print one line per measure. Write `tests/results/reader_eval/<page>.json` with per-page counts and wrong fields (Req 14.13). Exit 0 only when every check passes.
7. With `--update-baseline` and all floors passing, rewrite `reader_baseline.json` (counts for every measure plus key hashes). Otherwise the file is left byte-identical (Req 14.8, 14.9).

Recordings are opened read-only, and hashes are compared before and after (Req 14.11). The target runtime is about 2 s, with a 30 s limit (Req 14.14).

**Recording_Adapter** (`app/scripts/reader-eval/adapter.ts`, Req 14.15–14.18; only the harness imports it, checked by a test that greps `app/src`):
- **Scan:** `adaptScan(rec) = parseScan(JSON.stringify({ entries: rec.entries }))`. A `null` result means the conversion failed.
- **Household:** each person is copied field by field. `legibility` becomes `"unknown"` and `surname_from_ditto` becomes `false` when absent, and `age_as_written` becomes `String(age)`, or `""` when `age` is null or absent. A recorded `-1` becomes `"-1"`, which scores as wrong unless the key also says −1; this matches the prototype. Field types are checked, and a missing shared field fails the conversion. A runtime-shape recording from Paid_Eval passes through unchanged.
- **Harness parse:** adapted readings may hold `unknown`, which the runtime parser rejects. The harness therefore uses `parseReadingForEval`, a wrapper that accepts `unknown` and is defined in `reader-eval/`, not in `src`. Ditto post-processing runs as in the runtime, and legibility raising never touches `unknown`.

**Paid_Eval** (`--paid [--confirm-spend] [--update-recordings]`, Req 15): prints the planned calls (29 scan pages per scan model re-recorded, 3 read pages), Prompt_Versions and the estimate, then exits 0 without `--confirm-spend`. `--update-recordings` without `--confirm-spend` exits 1. With confirmation, it calls the runtime `scanPage` and `readPage` functions with a FileKv in `tests/results/tmp/`, so nothing touches the shared cache. It writes raw outputs to `tests/results/paid_eval/`, prints the actual cost and scores. Failures keep what was recorded and exit 1. Committed recordings are replaced only with both flags and no failures. Not part of the plan of record.

### 15. Test-time money guard

- **Vitest:** `app/tests/setup/noAnthropic.ts` (registered in `vitest.config.ts` `setupFiles`) wraps `globalThis.fetch`, `net.Socket.prototype.connect` and `tls.connect`. A request to `api.anthropic.com` throws before any byte is sent and is recorded with `expect.getState().currentTestName`. An `afterEach` fails that test, naming it (Req 16.2).
- **Pytest:** an autouse fixture in `tests/conftest.py` patches `socket.getaddrinfo` and `socket.create_connection` to raise for `api.anthropic.com` and fail the test.
- **Paid entry points** (`preread-showcase.ts`, `eval-reader.ts --paid`) are never imported by tests at module level. Their `main()` runs only when the file is the entry point, as in `refresh-geocode-cache.ts`.
- **`ANTHROPIC_API_KEY`:** every test builds its deps with a mock `ModelClient`, so suites behave the same whether or not the key is set (Req 16.1).

### 16. Logging (`log.ts`)

`ReaderLogger.event(e: LogEvent)`, where `LogEvent` is a closed type: `{ code: LogCode; lookup_id?: string; ed?: string; file?: string; count?: number; ms?: number; cost_micro?: number }`. No field can hold a person value, a house number or a street (Req 12.7). The default sink writes `JSON.stringify(e)` with `console.info`. Model text is never logged, and errors carry only codes.

### 17. Page header reading (`header.ts`, `handleHeaderCrop`)

Requirement 18 adds a premium record page: for each matched Page, the printed header block is read (date sheet started, sheet number, enumerator's name as signed) and a header crop is returned as evidence. It adds one small Haiku call per matched Page and changes no existing call.

**Crop box, verified on the cached sample pages.** The header block is at the **top right** of every sampled page. Its labels are printed (`f. DATE SHEET STARTED`, `g. ENUMERATOR'S SIGNATURE`, `h. CHECKED BY (Crew leader)`, a `SHEET NUMBER` box, and the line `Budget Bureau No. 41-4944` above it) and its entries are handwritten. I opened the pages with the image reader and cut them with PIL (scratch files in `tests/results/tmp/hdr/`, gitignored):

- Layout check: the top 30% of `Massachusetts-061177-0023.jpg` (4,082 × 4,691 px) at full width.
- Candidate box (x 68–100%, y 3–13%) on 8 pages: `Massachusetts-061177-0023`, `Massachusetts-176082-0002`, `New_York-009353-0003`, `New_York-163686-0013`, `Illinois-157517-0003`, `Michigan-099750-0005`, `Minnesota-072246-0012`, `District_of_Columbia-082620-0005`. The date, signature and sheet number were inside on all 8, but the "Checked by" row was cut off on at least 2 pages whose block sits lower, so y1 was raised.
- Candidate box (x 68–100%, y 3.5–14%) on every 5th file of the 116 cached pages (24 pages, from `District_of_Columbia-017884-0028` to `New_York-223368-0006`). On `Massachusetts-176548-0018` the handwritten date sits close to the top edge, so y0 was lowered to 3%.
- **Final box (x 68–100%, y 3–14%), checked on a different 23 pages** (files 3, 8, 13, … of the sorted list, 1 DC, 6 Illinois, 4 Massachusetts, 4 Michigan, 2 Minnesota and 6 New_York): the date, the signature and the sheet-number box were fully inside on all 23. Pages not looked at: the other 85 of the 116, and every page not in the cache.

Measured by eye on those crops, the block spans about x 70–94% and y 5–12% of the page. Scan offsets move the block by a couple of percent in each direction between pages, which is why the box is wider than the block. These bounds are read off the crops by eye, not measured by a program.

```ts
export const BOX_HEADER: Box = [68, 3, 32, 11];   // (x, y, w, h) in percent: fractional (0.68, 0.03, 1.00, 0.14)
```

`cropBox` gives, for example, 1,307 × 516 px (674,412 px) for a 4,082 × 4,691 page and 1,376 × 539 px (741,664 px) for 4,300 × 4,900. Both are under 2,576 px and 3,750,000 px, so there is no downscale. The estimated input is about 1,600 tokens.

Findings that shape the prompt:
- Some dates are written without the year or in numbers (`4-3-`, `4/6/50`, `Apr 4`), and some entries run over the printed label. The prompt asks for the text as written and never completes it.
- Sheet numbers are sometimes struck through and replaced (`20` → `21` on `New_York-012939-0022`, a struck-through number beside the correction on two Michigan pages). The prompt asks for the replacement, as the read prompt does for relationships.
- `District_of_Columbia-082656-0007` has a blank date entry. Blank entries must give `null`.
- A crew leader signature and a date fill the "Checked by" row of many pages. The prompt tells the model to ignore them, because that is a second person's name that this feature does not return.

**Prompt, schema and version** (`prompts.ts`; no whole-word `race`, `color` or `column 9` appears, even in comments):

```ts
export const HEADER_MODEL = "claude-haiku-5-5";
export const HEADER_PROMPT_VERSION = "header-2026-11-23a";
export const HEADER_MAX_TOKENS = 500;   // three short strings are about 60 tokens
export const HEADER_PROMPT = `This image shows the header block at the top right of a page of the handwritten 1950 United States census (Form P1).
Return three values, each exactly as written, or null if the entry is blank or cannot be read:
- date_started: the handwritten entry in "Date sheet started", for example "April 27" or "4/6/50". Copy it as written. Do not complete it, convert it or add a year.
- sheet_number: the handwritten entry in the "Sheet number" box, as text. If a number is crossed out and replaced, give the replacement.
- enumerator_name: the name handwritten in "Enumerator's signature", spelled exactly as the enumerator wrote it, even if unusual.
Ignore the "Checked by" entries and everything else on the page.
If a value cannot be read, return null for it. Never guess, complete or correct a value.`;
export const HEADER_SCHEMA = {
  type: "object",
  properties: {
    date_started: { anyOf: [{ type: "string" }, { type: "null" }] },
    sheet_number: { anyOf: [{ type: "string" }, { type: "null" }] },
    enumerator_name: { anyOf: [{ type: "string" }, { type: "null" }] },
  },
  required: ["date_started", "sheet_number", "enumerator_name"],
  additionalProperties: false,
} as const;
export const HEADER_REQUEST: ReaderRequestSpec;   // kind "header", effort "low", like SCAN_REQUEST
```

`prompts.lock.json` gains a `header` entry (`{version, sha256}`, hashed like the other two), and `ReaderCallKind` gains `"header"`. The `anyOf` form is used because it is the form structured outputs support most widely. No live call checks it in this plan, so the owner's smoke lookup (task 14) is its first real test.

**Parsing** (`header.ts`):

```ts
parseHeader(text: string | null, stopReason?: string | null): PageHeader | null
parseHeaderValue(value: unknown): PageHeader | null
isCanonicalHeader(value: unknown): PageHeader | null   // strict, for the cache (Req 10.9 style)
```

`parseHeader` returns `null` (a failed attempt) for a `max_tokens` stop, text that is not JSON, or a value that is not an object. Otherwise it rebuilds the header from exactly the three fields. Per field, a string that is empty or whitespace only becomes `null`, a missing field or a value that is neither string nor `null` becomes `null`, and every other string is kept **unchanged** (not trimmed). A header with three `null` fields is valid and is cached: it records that the page was read and the header was blank or illegible, so the call is not repeated. The cache check `isCanonicalHeader` requires `{kind: "header", v: 1, ...}` whose parse changes nothing (extra keys, wrong types or whitespace-only strings make it a miss).

**`readHeader(page, deps, deadline, imageMemo)`** follows `scanPage` and `readPage`:
1. `cache.getHeader(page)` hit → return it with no fetch and no call (Req 18.8).
2. Guards, in order: model present, `calls` cap, budget reservation through the same `CallGuard` (Req 18.10). A refusal returns `{ state: "unread", stop }`. Header calls reserve `calls` only, never `pages`.
3. Image bytes come from `imageMemo`, a per-request `Map<file, Promise<FetchPageResult>>` shared with `readPage`. The Page is fetched from S3 once per request even though two calls need it, and each call makes its own crop (BOX_TOP for the read, BOX_HEADER for the header). If the shared fetch failed, the header is unread.
4. `makeCrop(bytes, BOX_HEADER)`, then one call (30 s nominal, capped by the request deadline), parse, report usage to the guard.
5. A failed attempt (call error, timeout, `max_tokens`, structurally invalid output) is retried once if the request deadline allows. After the second failure, or when the deadline stops the retry, the result is `{ state: "failed" }`.
6. `await cache.putHeader(page, header)` before returning. Failures are never written (Req 18.9).

There is no `h:` attempt ledger. A header failure never changes a page state or an outcome, so nothing is derived from it, and a later read request or lookup simply tries again. Each try is bounded by the daily budget and the `calls` cap.

**Where it plugs in.** `handleRead` already calls `readPage` for up to 4 pages of the read plan in parallel. For each such page it starts `readPage` and `readHeader` together with `Promise.all`, with one `imageMemo` per request, under the same `t0` deadlines (Req 18.11). `assembleResult` attaches `header` from `cache.getHeader` to each segment of a page in the read plan, `null` to the others, and `header_crop_url` to every segment. A Page of a `not_read` match is not a Matched_Page (Req 18.2). A `failed` or `unread` header adds `header_failed` or the guard's notice to the response `notices` and changes nothing else. Because both `readPage` and `readHeader` write only to the cache, the result of the next `assembleResult` is the same whether it is computed in this request or a later one (decision D8).

**Header_Crop route** `GET /api/reader/header/:ed/:file` (Req 18.13–18.15), mirroring the line route:
1. 404 if the page is not in the Page_Index. No S3 request.
2. Fetch the image with an 8 s timeout and no retry. On failure, 502 `{error: "source_unavailable"}` with `Cache-Control: no-store`.
3. 200 `image/jpeg` with `Cache-Control: public, max-age=2592000, s-maxage=2592000, immutable`. The body is `makeCrop(bytes, BOX_HEADER).jpeg`, the same image the model saw (grayscale, q85), so it is byte-identical across requests with the pinned sharp version.

No model call is made. Step 1 also returns 404 when the Suppression_List holds a header entry for the (ed, file) (Req 18.19, owner decision; implemented by task 10). That check comes before any S3 request, so a suppressed header costs no fetch.

**Cost impact.** One header call per matched Page: about 1,600 tokens in and 80 out on Haiku, estimated at $0.0002 (200 micro-dollars). These token counts are estimates from the crop size and the measured Haiku scan prompt, not measurements; the owner's live smoke lookup gives the first real numbers. The worst-case reservation is `costMicro(haiku, ceil(1.25 · 1,587), 500)` ≈ 450 micro-dollars. A 43-page lookup with 2 matched pages adds about 400 micro-dollars to the 93,000 of section 7, and the 8-page maximum adds at most about 1,600. The ledger ceiling of 150,000 micro-dollars (Req 11.8, 18.17) is far from either, but the cost scenario test is extended and the owner re-checks the ceiling (task 8.3).

**Header suppression (owner decision).** The enumerator's name is a person's name shown with the page, so the owner can honour any removal request for it. A Suppression_List header entry `{ed, file, added}` (no `line` field) hides that Page's header (Req 18.18, 18.19). It is applied at response time only, as for persons (decision D5): `assembleResult` returns `header: null` on every segment of the Page, and the route returns 404 with no S3 request. A cached Header_Reading stays in the Reader_Cache and a header call may still be made for the Page. Only the response is filtered, which keeps `readHeader` free of any suppression input. The `header_crop_url` stays on the segment and returns 404, so the type of `SegmentOut` is unchanged. A person entry hides no header and a header entry hides no person. The runtime code is task 10; task 5.15 changed only this text.

## Data Models

```ts
// ---------- requests ----------
type CoveredCity = "manhattan" | "boston";               // from resolver types
interface LookupRequest { house_number: string; street: string; city: CoveredCity; eds: string[]; }
interface ScanRequest { lookup_id: string; pages: string[]; }      // file names, 1..16, current ED
interface ReadRequest { lookup_id: string; pages: string[]; }      // file names, 1..4, in read_plan

// ---------- scan ----------
interface ScanEntry { line: number; house_number: string; unit: string; street: string; confidence: "high" | "low"; }
interface PageScan { v: 1; entries: ScanEntry[]; }                 // sorted by line, lines 1..30 unique
type PageState = "scanned" | "fetch_failed" | "scan_failed" | "unscanned";
interface EffectiveLine { line: number; house: string; street: string; written: boolean; confidence: "high" | "low" | null; }

interface LineSegment { file: string; image_index: number; first_line: number; last_line: number; }
interface LineMatch {
  ed: string; match_strength: "exact" | "street_unconfirmed"; low_confidence: boolean;
  house_number: string; street_as_written: string;          // Effective_Address of the first line
  segments: LineSegment[];                                  // one per Page, image order
}

// ---------- read ----------
type Legibility = "clear" | "unclear" | "illegible";       // runtime; harness adds "unknown"
interface PersonRecord {
  line: number; surname: string; given_name: string; surname_from_ditto: boolean;
  relationship: string; sex: string; age_as_written: string; birthplace: string;
  occupation: string; industry: string; legibility: Legibility;
}                                                           // exactly these 11 fields
interface HouseholdReading { v: 1; persons: PersonRecord[]; }

// ---------- page header (section 17) ----------
// Exactly three fields, each the string as written on the page or null. No other header field exists.
interface PageHeader { v: 1; date_started: string | null; sheet_number: string | null; enumerator_name: string | null; }

// ---------- progress and results ----------
type LookupOutcome = "found" | "found_unconfirmed" | "budget_exhausted" | "incomplete" | "not_found";
type LineStatus = "read" | "no_persons" | "not_read" | "suppressed" | "read_failed" | "pending";
type Notice = "budget_exhausted" | "cap_pages" | "cap_calls" | "reader_unavailable" | "header_failed";

interface EdProgress { ed: string; page_total: number; scanned: number; complete: boolean;
  failed: { file: string; status: "fetch_failed" | "scan_failed" }[]; }
interface Progress { eds: EdProgress[]; matches_found: number; current_ed: string | null; finished: boolean; }

interface LookupStarted {
  lookup_id: string; eds: { ed: string; page_count: number; pages: string[] }[];
  next: { ed: string; pages: string[] } | null;
}
interface ScanResponse {
  lookup_id: string; progress: Progress; next: { ed: string; pages: string[] } | null;
  notices: Notice[]; read_plan?: string[];                  // present when finished with matches
  result?: LookupResult;                                    // present when finished
}
interface ReadResponse { lookup_id: string; remaining: string[]; notices: Notice[]; result: LookupResult; }

interface PersonOut { person: PersonRecord; evidence: Evidence; }
interface SegmentOut extends LineSegment {
  ed: string; status: LineStatus; persons: PersonOut[];
  suppressed_lines: number[];                               // line numbers only
  header: PageHeader | null;                                // per Page, repeated on each segment of the Page (section 17)
  header_crop_url: string;                                  // /api/reader/header/<ed>/<file>
}
interface MatchOut extends Omit<LineMatch, "segments"> {
  street_note?: "street not legible on the page"; segments: SegmentOut[];
}
interface LookupResult {
  outcome: LookupOutcome; message: string; candidate_eds: string[];
  matches: MatchOut[];
  unchecked_pages: { ed: string; file: string; status: "fetch_failed" | "scan_failed" | "unscanned" }[];
  report_link?: string;                                     // present whenever matches.length > 0
}

// ---------- store ----------
interface LookupRecord {
  v: 1; id: string; created_ms: number;
  request: LookupRequest; street_key: StreetKey;
  eds: { ed: string; pages: { file: string; image_index: number }[] }[];
}
```

No type, schema, prompt or cache value has a field for race. `PersonRecord` is the only person shape, and `parseReading` rebuilds it field by field.

**Committed data files**

| File | Shape | Writer |
|---|---|---|
| `data/ref/page_index.json` | section 3 | `build_page_index.py` |
| `data/ref/west_end_streets.json` | `{schema_version, streets: [{name, kind: "street"\|"other", source}]}` | hand-edited, reviewed |
| `data/ref/showcases.json` | section 12 | `select_showcases.py` |
| `data/ref/showcase_pages.json` | `{schema_version, pages: [{ed, file, note}]}` | coordinator |
| `data/ref/suppressions.json` | section 9 | owner |
| `tests/baselines/reader_baseline.json` | `{schema_version, key_hashes: {file: sha256}, measures: {name: {correct, scored}}}` | `eval-reader.ts --update-baseline` |
| `tests/baselines/reader_python_reference.json` | `{house: {...}, lookups: {...}, households: {...}}` per recording | `reader_reference.py` |
| `app/src/lib/reader/prompts.lock.json` | `{scan: {version, sha256}, read: {version, sha256}}` | developer, on prompt change |

`copy-data.mjs` gains `data/ref/aliases.json`, `page_index.json` and `suppressions.json` (all required). No reader cache file is copied or committed: Page_Scans and Household_Readings live only in Upstash. `next.config.ts` adds `outputFileTracingIncludes` for the five reader routes.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

TypeScript properties use fast-check (already in `app/devDependencies`). Python properties (Page_Index builder, Showcase_Selector) use hypothesis. Lookup-level properties run the real handlers against `MemoryKv`, a mock `ModelClient` returning generated scans and readings with token counts, a mock image fetcher returning small generated JPEGs, and a fake clock.

Reflection notes. The criteria about caching a result, reusing it and making zero calls on a repeat lookup (1.5, 4.4, 6.3, 7.2, 7.11, 10.3) are one property, Property 13. The failure-not-cached criteria (3.7, 4.5, 6.4, 7.9, 10.6) are one property, Property 14. The outcome criteria and their messages (3.8, 9.1–9.3) are one property, Property 17. The matcher's per-criterion rules (5.2–5.9) are one model-based property against a naive per-line reference, Property 9. Idempotence and soundness (5.10) stay separate in Property 10 because they need no reference implementation.

### Property 1: Lookup_Request validation is exact and side-effect free

*For any* generated request (house numbers of 0–8 characters with optional letters and fractions, streets of 0–120 characters, any city string, ED lists of 0–6 items with duplicates and unknown IDs), the request is accepted if and only if all four rules of Req 1.1 hold. A rejection's `invalid_fields` equals exactly the set of failing fields, and the mocks record zero S3, model and store calls. An acceptance returns the EDs in request order, each with the Page_Index's page count and file list from image index 1.

**Validates: Requirements 1.1, 1.2, 1.3**

### Property 2: Rejected scan and read requests change nothing

*For any* lookup state and any scan request with 0 or more than 16 pages, a page of an ED the scan has not reached (or pages of more than one ED), or an unknown lookup ID (and likewise any read request outside the read plan or over 4 pages), the response is `invalid_request`, and the store contents and mock call logs are identical before and after.

**Validates: Requirements 6.9**

### Property 3: Crop geometry matches lib.py and respects limits

*For any* page size (W, H) with 1,000 ≤ W, H ≤ 8,000, `cropBox` for BOX_STRIP and BOX_TOP returns the same (left, top, right, bottom, width, height) as `pipeline/lib.py crop()`, as recorded in the Python-written golden table `tests/fixtures/crop_geometry_golden.json` (2,000 seeded random sizes plus all corner sizes). The output satisfies max(width, height) ≤ 2,576 and width·height ≤ 3,750,000. A generated JPEG run through `makeCrop` yields a single-channel image of exactly that width and height.

**Validates: Requirements 3.6**

### Property 4: S3 retry classification

*For any* sequence of fetch results (2xx, 4xx, 5xx, timeout, connection error, undecodable body), `fetchPage` makes at most 2 attempts. It retries only after a timeout, a connection error or a 5xx. A final failure marks the page `fetch_failed` with zero model calls. Every requested URL starts with `https://nara-1950-census.s3.us-east-2.amazonaws.com/`.

**Validates: Requirements 3.1, 3.2, 3.3, 3.7**

### Property 5: Page_Scan parsing keeps valid entries unchanged and round-trips

*For any* JSON value shaped like a scan response, with extra fields, lines outside 1–30, non-integer lines and repeated lines mixed in, `parseScan` keeps exactly the first entry of each line in 1–30. Each kept entry has exactly the five Scan_Entry fields with values identical to the input. Parsing the serialized result yields an equal Page_Scan, and `adaptScan` of a prototype recording yields the same Page_Scan as `parseScan` of its entries.

**Validates: Requirements 4.2, 4.6, 12.3, 14.16**

### Property 6: Apartment rule

*For any* Scan_Entry, `applyApartmentRule` empties `house_number` and moves it into `unit` exactly when the trimmed `house_number` is 1 or 2 ASCII digits. Every other entry is returned unchanged.

**Validates: Requirements 5.1**

### Property 7: House-number equality

*For any* two house-number strings, `houseEqual` is reflexive and symmetric. It is true exactly when the digit-and-fraction parts (with `½` read as `1/2`, other characters removed) are equal and the trailing letter suffixes are equal case-insensitively, where a suffix on only one side makes them unequal. Inserting spaces or punctuation between digits does not change the result.

**Validates: Requirements 5.4**

### Property 8: Street matching is symmetric and follows the type and alias rules

*For any* two street names and alias table, `streetMatch` is symmetric. It holds when the canonicalized Street_Keys have equal direction and core, and equal type or a missing type on either side. It also holds when an alias entry relates the two keys. It does not hold when the cores differ and no alias relates them. Adding or removing a street type on one side never turns a match into a non-match.

**Validates: Requirements 5.4, 5.6**

### Property 9: Line matching equals the per-line reference

*For any* ED of 1–6 Pages (each a generated Page_Scan, a `fetch_failed`/`scan_failed` slot, or a non-consecutive image index), and any requested address drawn partly from the generated house numbers and streets, `findLineMatches(carryForward(...))` equals the output of a naive reference. The reference walks lines one by one, holds the last written house and street, resets after a failed slot or index gap, labels each line `exact`, `street_unconfirmed` or none, and groups maximal consecutive runs of equal labels into Line_Matches. The comparison covers segments, line ranges, order by image index then line, Match_Strength and `low_confidence`. An ED with no matching line yields zero Line_Matches.

**Validates: Requirements 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9**

### Property 10: Matching is sound and carry-forward is idempotent

*For any* sequence of Page_Scans and requested address, every line in every Line_Match has an Effective_Address whose house equals the requested house. Applying `carryForward` again to its own output, with every line treated as written, produces identical Line_Matches.

**Validates: Requirements 5.10**

### Property 11: Scheduling follows ED order and stops early

*For any* lookup of 1–4 EDs with 1–40 Pages each, and any assignment of which Pages hold the address and which fail, a simulated client loop has these properties:
- It scans Pages of ED *k+1* only after ED *k* is complete, where complete means every Page is scanned, `fetch_failed` or `scan_failed`.
- It makes no scan call for EDs after the first complete ED that has a Line_Match.
- It reports `finished` with no matches only after every ED is complete.
- In every response, `progress` counts, the failed lists and `matches_found` equal values recomputed from the store.

**Validates: Requirements 1.4, 6.5, 6.6, 6.7, 6.8**

### Property 12: Requests respect the time budget

*For any* scan or read request of up to 16 (or 4) Pages with generated fetch and model durations from 0 to 60 s on a fake clock, no fetch or model attempt starts after 35 s, every attempt ends by 50 s, and the response lists every Page that is neither finished nor failed as still unscanned (or unread).

**Validates: Requirements 6.1, 6.2**

### Property 13: Everything parsed is cached, and a repeat lookup is free

*For any* lookup that finishes with no cap or budget stop, every Page_Scan and Household_Reading produced, including zero-entry scans, is in the Reader_Cache under its key before the producing response returns. No Page is read successfully more than once. Running the same Lookup_Request again makes 0 S3 requests for scanned Pages, 0 model calls, adds 0 micro-dollars to the Spend_Ledger, and returns an equal `LookupResult`.

**Validates: Requirements 1.5, 4.4, 6.3, 7.2, 7.11, 10.2, 10.3**

### Property 14: Failures are never cached and are retried later

*For any* page whose fetch, scan or read fails in any way (timeout, error, cut-off output, unparseable output) on both attempts, the Reader_Cache holds nothing for that page. When a later lookup needs the page, it makes a new fetch or model call.

**Validates: Requirements 3.7, 4.5, 6.4, 7.9, 10.6**

### Property 15: Invalid cached values are misses and get replaced

*For any* stored value at a scan or reading key that fails strict validation (malformed JSON, wrong kind, missing or wrong-typed field, extra key, legibility `unknown`, line out of range or repeated), the cache returns a miss. A reading is never repaired on the way out of the cache. After the next successful model result for that key, the cache returns that result.

**Validates: Requirements 7.13, 10.9**

### Property 16: Cache keys separate every component

*For any* two (ED, file, model, Prompt_Version) tuples, including file names containing `:`, `/` and `%`, the scan keys are equal only if the tuples are equal. The same holds for reading keys. No reader key starts with `geo:`.

**Validates: Requirements 10.1, 10.4**

### Property 17: Outcome selection and honest messages

*For any* progress state (Page states, Line_Match strengths, budget and cap stop flags), `outcome` returns the first applicable rule of Req 9.1. The message states that the address was not found on the census pages only for `not_found`. Results for `not_found`, `incomplete` and `budget_exhausted` hold no Person_Record. `incomplete` and `budget_exhausted` list every failed or unscanned Page.

**Validates: Requirements 3.8, 9.1, 9.2, 9.3**

### Property 18: Household_Reading parsing strips extras and round-trips

*For any* JSON value shaped like a read response, with extra fields (including arbitrary extra keys on persons), out-of-range lines and wrong-typed or missing person fields mixed in:
- `parseReading` returns `null` exactly when the value is structurally invalid (not an object, `persons` missing or not an array, an entry that is not an object, an entry whose `line` is not an integer, a `max_tokens` stop) or any entry has legibility `unknown`.
- Otherwise it returns persons with exactly the 11 Person_Record fields and runtime legibility values. A person whose field failed is kept with that field set to its uncertain value and legibility at least as high as `unclear`. Every field of every other person, and every passing field, is identical to the input.
- Serializing then parsing a returned reading yields an equal reading.

**Validates: Requirements 7.2, 7.9, 7.10, 7.13, 7.14, 12.2**

### Property 19: Ditto surnames come from the nearest earlier written surname

*For any* list of persons on a page, after `postProcess` every person with `surname_from_ditto` true has the surname of the nearest earlier person with `surname_from_ditto` false and a non-empty surname. When no such person exists, the surname is empty and legibility is at least `unclear`. Non-ditto surnames are unchanged.

**Validates: Requirements 7.4**

### Property 20: Legibility only rises and values are never altered

*For any* parsed reading, `postProcess` changes no field other than ditto surnames and `legibility`. Legibility never decreases in the order clear < unclear < illegible. A person with an empty given name, or an empty non-ditto surname, ends `illegible`. `postProcess` is idempotent.

**Validates: Requirements 7.5, 7.6, 9.5**

### Property 21: Only persons inside the matched lines are returned

*For any* reading and Line_Match segment, `selectPersons` returns exactly the persons whose line is within [first_line, last_line], in ascending line order. When there are none, the segment's status is `no_persons` and it keeps its Evidence.

**Validates: Requirements 7.7, 7.8**

### Property 22: At most 8 Pages are read per lookup

*For any* set of Line_Matches across EDs, the read plan is the first 8 distinct Pages in candidate-ED order, then image order. Cached Pages count toward the 8. Every segment on a later Page has status `not_read`, keeps its Evidence and has no persons.

**Validates: Requirements 7.12**

### Property 23: Evidence always points at the source line

*For any* returned person, its Evidence has a non-empty ED, file, image URL and crop URL, an image index ≥ 1 and a line 1–30. The ED, file and line equal those of the Page and Person_Record it was read from, and both URLs encode that same Page and line. A person whose Evidence fails these checks is absent from the response while the others remain.

**Validates: Requirements 8.1, 8.2**

### Property 24: Line_Crop geometry is fixed by the line number

*For any* page size and line 1–30, the crop spans x from trunc(5%·W) to trunc(93%·W). It contains the line's band [c(n) − p/2, c(n) + p/2] with at least p/2 of margin above and below, clipped to the page. Line centres are evenly spaced at pitch p. Two renders of the same image and line are byte-identical. *For any* line outside 1–30 or non-integer, or any ED or file not in the Page_Index, the route returns 404 with zero S3 requests.

**Validates: Requirements 8.4, 8.5**

### Property 25: Suppressed people never appear

*For any* Suppression_List and lookup result, including results built entirely from cached readings, no returned person matches a suppressed (ED, file, line). Each suppressed line appears only as a line number in `suppressed_lines`. The Line_Crop route returns 404 for every suppressed triple without an S3 request. A header entry for an (ED, file) makes every segment of that Page carry `header: null` (cached headers included), makes the Header_Crop route return 404 without an S3 request, and changes no person; a person entry changes no header.

**Validates: Requirements 8.7, 9.6, 9.7, 18.18, 18.19**

### Property 26: Results carry strength, uncertainty and the report link

*For any* assembled result with at least one Line_Match, every match carries its `match_strength` and `low_confidence`, and every `street_unconfirmed` match carries `street_note`. `report_link` is present even when every segment is `suppressed`, `no_persons` or `read_failed`. A result with no Line_Match has no `report_link`.

**Validates: Requirements 9.4, 9.5, 9.8**

### Property 27: Spend accounting never exceeds the Daily_Budget

*For any* daily budget and any interleaving of concurrent model calls (with generated token usage, or none for timeouts), the following hold:
- Every completed call adds `costMicro(in, out)` to the day's ledger, or its worst case when usage is missing.
- No call starts unless the ledger total plus its worst case is ≤ the budget.
- The final ledger total never exceeds the budget.
- After a refusal, the lookup serves cached pages and returns the `budget_exhausted` notice.

**Validates: Requirements 4.3, 11.1, 11.2, 11.3, 11.4**

### Property 28: Lookup_Caps bound every lookup

*For any* caps (pages, calls) and lookup size, the number of Pages given a model scan never exceeds the page cap. Model calls, retries and reads included, never exceed the call cap. When a cap stops a lookup with no Line_Match, the outcome is `incomplete` with the notice naming that cap.

**Validates: Requirements 11.6**

### Property 29: Environment limits parse safely

*For any* string or absent value of `READER_DAILY_BUDGET_USD`, model calls are enabled only when it parses as a finite number > 0. *For any* value of `READER_MAX_PAGES` or `READER_MAX_CALLS`, the cap used is the value when it is a whole number > 0, and the default (100 or 120) otherwise.

**Validates: Requirements 11.5, 11.7**

### Property 30: Logs never hold person data or the address

*For any* lookup with generated names, occupations, birthplaces, house numbers and streets (made distinctive so that a substring check is meaningful), no captured log line contains any of those values, and every log line parses as a `LogEvent` with only whitelisted fields.

**Validates: Requirements 12.7**

### Property 31: Page_Index preserves metadata order and is deterministic

*For any* synthetic NARA metadata with 1–20 EDs per city, including EDs split across several records, the builder writes one entry per distinct ED. Expanding its runs reproduces every record's file list in metadata order, each with its own folder, so image index equals position. Two runs produce byte-identical files. (hypothesis)

**Validates: Requirements 2.1, 2.2, 2.3**

### Property 32: Ward 3 is matched exactly

*For any* district name and description containing "Ward" with optional "No." or "#" and a number from 0 to 99, embedded in random text, the selector's ward equals the first such number. The ED counts as ward 3 only when that number is 3. A ward metadata field, when present, takes precedence. (hypothesis)

**Validates: Requirements 17.3**

### Property 33: Showcase selection requires every boundary to be allowed

*For any* synthetic ED whose Bounded-by clause lists 1–6 boundaries drawn from the allowed list and from other street names, the ED is selected if and only if every boundary is allowed (and, for Boston, its ward is 3). EDs with no Bounded-by clause or an `N/A` description are reported and never selected. (hypothesis)

**Validates: Requirements 17.4, 17.5, 17.6**

### Property 34: Showcase output is ordered, unique and deterministic

*For any* synthetic metadata, `showcases.json` lists each selected ED once, sorted by (city, ed), with the description byte-identical to the metadata. Two runs produce byte-identical files. (hypothesis)

**Validates: Requirements 17.7, 17.8**

### Property 35: Pre-read selects exactly the missing pages

*For any* Showcase_EDs, Showcase_Pages and pre-populated cache, the scan stage selects exactly the Pages of Showcase_EDs with no cached scan. The read stage selects exactly the listed Pages with no cached reading and a cached scan, and reports the listed Pages with no cached scan as "scan missing".

**Validates: Requirements 13.4, 13.7, 13.8**

### Property 36: Pre-read estimate formula

*For any* selection size, the printed estimate equals the page count × (measured input tokens × batch input price + measured output tokens × batch output price) for that stage's model.

**Validates: Requirements 13.9**

### Property 37: Failed batch results are never written

*For any* mix of batch results (succeeded with valid output, succeeded with unparseable output, errored, canceled, expired), the cache gains entries exactly for the valid successes under the runtime keys. The report lists every other page with its failure type, and the exit status is non-zero exactly when that list is non-empty.

**Validates: Requirements 13.11, 13.12, 13.13**

### Property 38: Harness gates compare unrounded ratios

*For any* measured counts, floors and baseline counts, a measure passes exactly when correct/scored ≥ the floor and ≥ the baseline ratio, compared as exact fractions with cross-multiplication. The run exits 0 only when every gated measure passes. Without `--update-baseline`, or with any floor failing, the baseline file is byte-identical afterwards.

**Validates: Requirements 14.5, 14.6, 14.7, 14.9**

### Property 39: Recording_Adapter defaults and round trip

*For any* prototype household recording with integer, null or absent ages, adapting sets legibility `unknown` and `surname_from_ditto` false where absent, sets `age_as_written` to the decimal string (or `""`), and copies shared fields unchanged. Removing the defaulted fields and converting `age_as_written` back yields the original recorded fields and values.

**Validates: Requirements 14.15, 14.18**

### Property 40: Header fields are as written or null, one call per matched page, cached repeat is free

*For any* lookup with 1–8 matched Pages (plus unmatched Pages and a 9th `not_read` match), any generated Header_Model outputs (valid strings and `null`, whitespace-only strings, wrong-typed or missing fields, extra keys, unparseable text, `max_tokens` stops, call errors) and any cache state:
- The number of Header_Model calls equals the number of matched read-plan Pages with no cached header (plus one retry per failed attempt). There is no call for an unmatched or `not_read` Page and none in a scan request.
- Every returned header has exactly the three fields. Each equals the model's string unchanged, or `null` when the model gave `null`, a missing field, a non-string or a whitespace-only string. No field ever holds a string that the model did not return.
- The image sent has the BOX_HEADER output size.
- A header that fails on both attempts is `null` with the notice `header_failed` and is absent from the cache. The persons, matches and outcome equal those of the same lookup with header reading disabled.
- A valid header, including one with three `null` fields, is in the cache before the response returns. Repeating the lookup makes 0 header calls, adds $0 to the Spend_Ledger and returns equal headers.

**Validates: Requirements 18.1, 18.2, 18.3, 18.5, 18.6, 18.7, 18.8, 18.9, 18.16**

## Error Handling

| Condition | Where | Behaviour | Requirement |
|---|---|---|---|
| Invalid lookup, scan or read body | validate.ts | 400 `invalid_request` + `invalid_fields`; no store, S3 or model access | 1.2, 6.9 |
| Page_Index missing or unparseable | pageIndex loader | 503 `reader_unavailable`; load retried on next request | 2.4 |
| Upstash credentials missing or malformed | route files | 503 `reader_unavailable` for lookup, scan and read; message names no value | 12.6 |
| Anthropic key missing | route files | `model = null`; cached pages served; uncached pages return `notice: "reader_unavailable"` | 12.6 |
| S3 timeout, connection error or 5xx | images.ts | One retry; then `fetch_failed` (not cached) | 3.2, 3.7 |
| S3 4xx or undecodable image | images.ts | `fetch_failed` immediately | 3.2, 3.7 |
| Model error, timeout, `max_tokens` stop, structurally invalid output (scan: schema failure; read: see section 8, including a `unknown` legibility) | scan.ts / read.ts | One retry (same or next request); then `scan_failed` / `read_failed`; nothing cached; cost booked | 4.5, 7.9, 11.1, 11.2 |
| Request deadline reached | scan.ts / read.ts | Attempt counted; page returned unscanned; client re-sends it | 6.2 |
| Daily_Budget refused or unset | cost.ts | Cache-only; `notice: "budget_exhausted"`; `budget_stop` set | 11.4, 11.5 |
| Spend_Ledger read or write error | cost.ts | Refuse calls (fail closed); cache-only | 11.9 |
| Lookup cap reached | cost.ts | No more calls; outcome `incomplete` unless matched; notice names cap | 11.6 |
| Cache read error or invalid value | kv/upstash.ts, cache.ts | Miss; continue; invalid value overwritten by next good result | 10.7, 10.9 |
| Cache write error | kv/upstash.ts | Log `cache_write_failed` with key only; return the result | 10.8 |
| One bad field on one person in a structurally valid reading | read.ts | Person kept; that field becomes its uncertain value (`""`, `false`, `unclear`); legibility raised to at least `unclear`; nothing guessed | 7.14 |
| Header call fails twice, times out, or its output is structurally invalid | header.ts | `header: null` for that Page, notice `header_failed`; nothing cached; persons, matches and outcome unchanged; a later request retries | 18.9 |
| Header call refused by the guard (budget, cap, no key, ledger error) | header.ts, cost.ts | `header: null` with the guard's notice; persons unchanged | 18.10 |
| Header_Crop: unknown page | header route | 404, no S3 request | 18.14 |
| Header_Crop: S3 fails or > 8 s | header route | 502 `source_unavailable`, `no-store` | 18.15 |
| Header suppressed (header entry on the Suppression_List) | assembleResult, header route | `header: null` on every segment of the Page; Header_Crop route 404 with no S3 request. Persons unchanged | 18.18, 18.19 |
| Person Evidence invalid | evidence.ts | Drop that person; log `evidence_invalid` | 8.2 |
| Line_Crop: unknown page, bad line, suppressed | line route | 404, no S3 request | 8.5, 8.7 |
| Line_Crop: S3 fails or > 8 s | line route | 502 `source_unavailable`, `no-store` | 8.6 |
| Builder / selector input errors | Python tools | Exit 1 naming the cause and IDs; existing output untouched (temp file + rename) | 2.5, 2.6, 17.10 |
| Pre-read validation, rejected batch, missing key or Upstash pair | preread script | Exit 1, nothing written, key and credentials never printed | 13.2, 13.6, 13.18 |
| Pre-read per-page batch failure | preread script | Page not written, listed in report, exit 1 after keeping successes | 13.12, 13.13 |
| Harness network attempt, key hash change, missing recording | eval-reader.ts | Exit 1 naming host / key / page; baseline untouched | 14.2, 14.10, 14.12 |

Unexpected exceptions in a handler return 500 `{error: "internal"}`, with the stack logged as a code only.

## Testing Strategy

Every component has a free offline test. No test calls the Claude API (section 15 guard). The two commands that gate changes are `.venv/bin/pytest -q` and `npm --prefix app test -- --run`.

**Property-based tests.** Each correctness property is implemented by a single property test with at least 100 iterations (`fc.assert(..., { numRuns: 100 })`; hypothesis `@settings(max_examples=100)`). Each test carries the tag comment `// Feature: page-reader, Property <n>: <property title>` (or `#` in Python). fast-check covers Properties 1–30 and 35–39, and hypothesis covers 31–34. Generators include the edge cases the prework marked: zero-entry scans, failed slots between pages, callback pages at the end of an ED, empty streets, `½` fractions, letter suffixes, `N/A` descriptions, Ward 13 and Ward 30.

**Example and integration tests** (vitest unless noted):

| Area | Tests |
|---|---|
| Prompts | Snapshot of the scan and read requests (model, `max_tokens`, effort, schema, prompt text); scan prompt equals `run_pages.py` PROMPT text; prompt-lock hash check (4.1, 7.1, 7.3) |
| Privacy | pytest `tests/test_reader_privacy.py`: whole-word `race` / `color` and `column 9` absent from `prompts.ts`, `types.ts`, `cache.ts`, schemas and the response types (12.1, 12.4) |
| Secrets | Static check: only the route files (the resolver's and the five reader routes) read `process.env` (extends the resolver test); responses and logs from a run with fake secret values contain none of them (12.5, 12.6) |
| Crop parity | pytest asserts `crop_geometry_golden.json` equals fresh `lib.py` output; vitest Property 3 reads it (3.6) |
| Crops sent | Mock model records image dimensions: scan images equal BOX_STRIP output size, read images equal BOX_TOP size (3.4, 3.5) |
| Scorer parity | pytest `test_reader_reference.py` checks the committed Python reference; vitest checks that the TS scorer with the apartment rule off equals it; recordings give lookup pairs ≥ `lookups()` (5.11, 14.3, 14.4) |
| Harness CLI | Temp repo copies: network attempt, key hash change, missing recording, `--update-baseline` pass and fail, inputs unchanged, summary format, under 30 s (14.1–14.14); pytest wrapper runs the real CLI |
| Adapter isolation | No file under `app/src` imports `scripts/reader-eval` (14.17) |
| Cost scenario | 2 EDs, 43 uncached pages, 2 matched pages, measured tokens → ledger ≤ 150,000 micro-dollars (11.8); ledger store failure → no calls (11.9) |
| Stores | Upstash binding with mocked `fetch`: prefix, MGET, INCRBY, error-as-miss, write-failure log without value (10.4, 10.7, 10.8); routes and the Showcase_Preread bind Upstash under the same `rd:v1:` key functions; tests bind memory; harness and Paid_Eval bind memory or file under `tests/results/`; no git-tracked file under `data/` or `app/data/` holds an `rd:v1:` key (10.5) |
| Line_Crop route | 200 JPEG + cache headers; S3 failure → 502 `no-store`; no model client in deps (8.3, 8.6, 8.8) |
| Header reading | `header.test.ts`, mocks only: one call per matched Page, none for unmatched or `not_read` Pages, cached repeat makes 0 calls, an illegible header is all-`null` and cached, a failing model gives `header: null` with `header_failed` and is not cached and does not fail the lookup, the image sent has the BOX_HEADER size, the Header_Crop route statuses, and the e2e flow includes the header (18.1–18.16) |
| Start timing | `handleLookup` with in-memory deps returns in < 2 s with zero S3 or model calls (1.3) |
| Pre-read CLI | Mock batch client and `MemoryKv` bound in place of Upstash: validation failures, counts and warnings, no-confirm exit, zero-selection exit, missing key, missing Upstash pair, rejected submission; scan and read estimates for 1,199 and 60 pages ≤ $0.80 / $1.50; after a mocked run, a runtime lookup sharing the same `MemoryKv` on a pre-read page makes 0 calls, proving the pre-read writes runtime keys (13.1–13.3, 13.5, 13.6, 13.10, 13.11, 13.13–13.19) |
| Paid_Eval CLI | Mock client: plan printout, flag combinations, missing key, failure handling, recordings replaced only with both flags (15.1–15.8) |
| Money guard | A test that deliberately fetches `https://api.anthropic.com` is marked failed by the setup file and named in the output (meta-test via `vitest` API); hook files and `package.json` test scripts never reference `--paid` or `preread` (15.9, 16.1, 16.2, 16.4) |
| Python tools | pytest on synthetic metadata: builder errors and outline coverage (2.5, 2.6); selector prints criteria, reads no network, count warnings, error exits, synthetic IDs only (17.1, 17.2, 17.9–17.11) |

**Manual, free checks before the demo**: render Line_Crops for the 3 household-key pages from the local page cache and confirm every line is visible (calibrates the evenly spaced rows against real scans). No paid run is part of this plan. Stage 1 and Stage 2 pre-reads run once each, by the owner, after the coordinator reviews the showcase files.

## Decisions and trade-offs

| # | Decision | Alternatives | Why |
|---|---|---|---|
| D1 | Runtime, harness, pre-read and paid eval share one TS implementation; Python keeps the data builders | Python harness extending `score.py` | The scored post-processing must be the runtime one (Req 14.1). Python-to-TS scorer parity is proven by a committed reference file instead of duplicating the post-processing |
| D2 | Lookup state in Upstash (record + `HINCRBY` counters), everything else derived | Signed stateless token | Caps and attempt counts must not be client-controlled; Upstash is already required; derivation makes every request idempotent and retryable |
| D3 | `canonicalStreet` strips ordinal suffixes (`61st` → `61`) before the Street_Normalizer, for both sides | Use the normalizer unchanged | Handwritten "W 61 St" and typed "W 61st St" must match. **Accepted by the owner.** The ordinal suffix (`st`, `nd`, `rd`, `th`, case-insensitive) is removed on both sides before normalizing, as the glossary's Street_Match now states |
| D4 | A Line_Match is a maximal run of consecutive matching lines, so adjacent dwellings at the same address merge | One Line_Match per Dwelling_Range | One building's apartments are one list for the user, and the rule makes carry-forward idempotent (Req 5.10). Separate runs (original vs callback sheet) stay separate |
| D5 | The Showcase_Preread writes to the same Upstash store and `rd:v1:` key prefix as the route handlers. **Resolved by the owner** | A committed pre-read cache file layered under Upstash | Req 10.5 requires it. One cache path for runtime and pre-read, and no person data in git. Trade-off: about 1,260 Upstash writes per full pre-read, plus reads during selection, counted against the free-tier command allowance; removals are honoured by the suppression list at response time as for any cached page |
| D6 | Read `max_tokens` 8,000 (prototype 20,000) | Keep 20,000 | Lowers the worst-case reservation from $0.21 to $0.096 per read; 30 people need about 3,600 tokens; a cut-off output is retried |
| D7 | Retries can span requests (attempt ledger) | Retry only inside one request | A 30 s scan or 45 s read plus its retry does not fit the 50 s request budget |
| D8 | Read requests of ≤ 4 pages, result reassembled from the cache on every response | A separate `/result` route | One route fewer; the client always holds the latest full result; no model call is needed to rebuild it |
| D9 | Line crops served by a CDN-cached route at width 1,600 px | Pre-render crops into storage | No storage needed; the first view costs one S3 fetch; a redeploy (needed for any removal) clears the CDN cache |
| D11 | One Haiku header call per matched Page, from one small crop at BOX_HEADER (68, 3, 32, 11); the header crop returned as evidence is that same image. **Owner-approved** | Read the header inside the Sonnet household call; read it for every scanned Page | A separate small Haiku call costs about $0.0002 and cannot change the measured household accuracy or the read prompt version. Reading it only for matched Pages keeps cost proportional to what the user sees |
| D10 | A bad field on one person keeps the person: the field becomes `""` (string fields), `false` (`surname_from_ditto`) or `unclear` (legibility), and legibility rises to at least `unclear`. Only structural failure or legibility `unknown` rejects the whole reading. **Owner decision** | Reject the reading on any bad field (the old rule); a `null` field with widened types | The old rule lost good people for one bad field. `""` is already the spec's "cannot be read" form, so the types, schema and UI stay unchanged. `false` for the ditto flag never fills a surname. `unknown` stays a hard reject because the Recording_Adapter defaults old recordings to it, and those must never reach users |
