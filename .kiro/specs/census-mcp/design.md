# Design Document

## Overview

Census_MCP is a thin stdio MCP server, `app/mcp/server.ts`, exposing four read-only tools over the project's existing resolver, page-reader and image code. It adds no business logic of its own except: input validation, Region-to-crop dispatch, suppression/withheld gating of what leaves the process, and output allowlisting. Everything else (resolving, cropping, masking, caching) is a direct call into `app/src/lib/**`.

### Findings from reading the codebase (resolve the requirements author's open questions)

- **(a) Suppression_List and masks.** `loadSuppressions()` (`src/lib/reader/evidence.ts:93-117`) reads `data/suppressions.json` once per loader instance and returns a `SuppressionSet` of `"ed|file|line"` and `"ed|file|header"` keys. The web routes (`src/app/api/reader/{strip,page,header,line}/...`, via `src/lib/reader/handlers.ts`) all load it fresh per request and apply it the same way: `withheld()` (`src/lib/images/pageImage.ts:38-42`) decides Withheld_Page from a suppressed-line count plus `Geometry_Source !== "detected"`; `maskRects()`/`renderPage`/`renderStrip` paint `MASK_RGB` over suppressed `detected` lines and the suppressed header box; the Line_Crop route (`handleLineCrop`) instead 404s per-line. Census_MCP reuses `loadSuppressions`, `withheld`, `maskRects` and `headerSuppressed`/`suppressedLinesOf` directly — no new suppression logic.
- **(b) File-backed KV.** `FileKv` (`src/lib/reader/kv/file.ts`) is the one file-backed `KvStore`. It is used only by offline tools (`scripts/paid-eval-reader.ts`, `scripts/preread-showcase.ts` uses Upstash/Memory, test files `tests/reader/fileKv.test.ts`, `tests/reader/bindings.test.ts`), always pointed at `tests/results/tmp/*.kv.json` — never at a committed path. The runtime Reader_Cache (`createReaderCache`, `src/lib/reader/cache.ts:241`) wraps whatever `KvStore` it is given; routes bind Upstash or `MemoryKv`. Census_MCP is a long-lived local process like `next dev`, so it binds the same way the routes do: Upstash when `UPSTASH_REDIS_REST_*`/`KV_REST_API_*` are set, otherwise one process-local `MemoryKv` (reusing `sharedMemoryKv()` from `src/lib/reader/bind.ts` would pull in the whole reader bind module including the Anthropic model import — instead Census_MCP constructs its own `MemoryKv`/`UpstashKv` directly, which keeps the Anthropic-free module graph, see (e)). `FileKv` is not used by the server; it stays an offline-tool concern.
- **(c) Line geometry.** `computeGeometry(img: GrayImage)` (`src/lib/reader/lineGeometry.ts:447`) returns `{ geometry: PageGeometry, rules }` with `geometry.source` either `"detected"` or `"calibrated"` (`calibratedGeometry()`, line 256, is the fallback with no image evidence). `bandPixelBox`/`lineCropPixelBox` turn one `LineBand` into pixel coordinates, clamped to the Name_Side_Limit for crops. `read_page_region` uses the cached `PageGeometry` (`cache.getGeometry`) when present, else computes it from the fetched image — matching Requirement 5.2 exactly, and matching what `handleLineCrop` does for crops (always computed fresh) vs. what `handlePageImage`/`handleStrip` do (cached geometry drives the mask rectangles only, not the crop box, since those routes don't crop a single line).
- **(d) Fixtures, suppression test utilities, and runner.** `app/tests/fixtures/ui/pages/` holds exactly two real page JPEGs (`43290879-New_York-009353-0008.jpg`, 1.16 MB; `43290879-Massachusetts-170358-0011.jpg`, 1.39 MB), the same two used by `src/lib/fixtures/fetch.ts` (`fixturePageBytes`/`createFixtureFetch`) and by `src/lib/fixtures/bind.ts` for the UI's own Fixture_Mode. Census_MCP tests reuse `createFixtureFetch` (503 for any URL that isn't one of the two fixture pages) rather than inventing a new Fetch_Spy. The runner is Vitest (`app/vitest.config.ts`, `include: ["tests/**/*.test.ts", ...]`, setup file `tests/setup/noAnthropic.ts`). `scripts/regression-check.sh` runs five steps (pytest, `vitest --run`, typecheck, eval-resolver, eval-reader) and, measured just now on this machine, finishes in **34 s total** (pytest 9 s, vitest 24 s, typecheck/eval-resolver/eval-reader ~1 s combined) — comfortably inside the 50 s ceiling (Req 9.7), leaving roughly 16 s of headroom for the new MCP test files, since they land under `app/tests/**` and run inside the existing `vitest` step rather than as a new script step.
- **(e) Module-graph guard.** No MCP-specific guard exists yet, but the pattern to copy is `tests/resolver/static.test.ts:40-54`, which reads resolver source files and asserts none mentions `@anthropic-ai/sdk` or an `anthropic` import, plus checks the SDK version string has no range prefix. Tracing the module graph by hand from `src/lib/resolver/resolve.ts` and from `src/lib/reader/{pageIndex,evidence,images,cache,kv/file,lineGeometry}.ts` confirms none of those files import `./model` (the only file with `@anthropic-ai/sdk`, loaded lazily inside `anthropicClient`); `./model` is reached only through `bind.ts`, `cost.ts`, `handlers.ts`, `header.ts`, `pageOps.ts`, `read.ts`, `scan.ts`, `cache.ts`, `evidence.ts`, `geometryOps.ts` — i.e. the whole reader request-handling stack, which Census_MCP must therefore **not** import. **Correction found while implementing task 1.1:** the hand trace above was wrong. `cache.ts` imported `isCanonicalHeader` (from `header.ts`), `parseCachedReadingValue` (from `read.ts`) and `parseScan` (from `scan.ts`), and `evidence.ts` imported `decodeGray` from `geometryOps.ts` (which imports `pageOps.ts`), so `createReaderCache`, `loadSuppressions` and `pageImage.ts` all reached `model.ts`. The pure parsers now live in the model-free `src/lib/reader/parse.ts` and `decodeGray` in `src/lib/reader/decodeGray.ts`; `header.ts`, `read.ts`, `scan.ts` and `geometryOps.ts` re-export them unchanged, and `cache.ts` and `evidence.ts` import the new modules. The fixture file constants moved from `src/lib/fixtures/bind.ts` to the model-free `src/lib/fixtures/paths.ts` (re-exported by `bind.ts`). No behavior changed. Census_MCP calls `createPageIndexLoader`, `createSuppressionLoader`, `computeGeometry`, `createReaderCache`, `MemoryKv`/`UpstashKv`, `pageImage.ts` and `images.ts` directly and never imports `handlers.ts`, `bind.ts`, `header.ts`, `read.ts`, `scan.ts`, `pageOps.ts`, `cost.ts` or `model.ts`. A new test, `app/tests/mcp/moduleGraph.test.ts`, walks the static import graph from `app/mcp/server.ts` (same regex-based approach as `static.test.ts`, no bundler) and fails if `@anthropic-ai/sdk` or `model.ts` appears anywhere in it.
- **(f) Dependencies.** `tsx` is already a devDependency (`4.23.15`) and already used by every `scripts/*.ts` entry (`npm --prefix app run eval:resolver` etc.), so `"mcp": "tsx mcp/server.ts"` (npm runs it with `app/` as the working directory) needs no new tool. `@modelcontextprotocol/sdk` is not installed; `npm view` reports the current published version is **1.32.2**, which depends on `zod` (`^3.25 || ^4.0`) as a peer dependency. `zod` itself is only a *transitive* dependency today (pulled in by something else, resolved to `4.6.7` in `package-lock.json`) — it is not in `app/package.json` directly, so it must be added explicitly, pinned exact, alongside the SDK. Added to `app/package.json`:
  ```jsonc
  "dependencies": { "@modelcontextprotocol/sdk": "1.32.2", "zod": "4.6.7", /* existing deps unchanged */ },
  "scripts": { "mcp": "tsx mcp/server.ts", /* existing scripts unchanged */ }
  ```
  (`tsx` stays a devDependency; it only runs the server process, it isn't imported by runtime code.)
- **(g) `.kiro/settings/mcp.json`.** The file does not exist yet (only `.kiro/settings/cli.json` and its lock file are present). Requirement 9.1 is therefore satisfied by *creating* it, not editing it; no existing registrations are at risk. Content is set out under Registration below.

## Architecture

Two files, matching "single file or two" and "no new abstraction":

- `app/mcp/paths.ts` — every data path, derived from the file's own location (`APP_DIR`, `REPO_ROOT`, `app/data`, `<repo>/data/cache/pages`, Fixture_Pages), never from `process.cwd()`, so the server works from the repository root or from `app/`. `app/mcp/fixtureSeed.ts` — `seedFixtureMode(cache, io?)`, the Fixture_Mode seeding (see below).
- `app/mcp/server.ts` — process entry. Builds the shared deps (page index loader, suppression loader, geometry/image functions, a `ReaderCache` bound to Upstash-or-memory the same way `bindReader` chooses, a `fetch` for S3), constructs an `McpServer`, registers the four tools from `tools.ts`, connects a `StdioServerTransport`. Writes nothing to stdout itself (Req 1.6); all diagnostics go to `console.error`.
- `app/mcp/tools.ts` — the four tool handlers plus the shared validation and output-shaping helpers. Exported as plain functions `(deps, input) => ToolResult` so both `server.ts` and the protocol smoke test can call them directly without a transport.

```mermaid
flowchart LR
  Client["MCP Client (Kiro / Claude Code)"] -- stdio --> Transport[StdioServerTransport]
  Transport --> Srv[McpServer in server.ts]
  Srv --> Tools[tools.ts: 4 handlers]
  Tools --> Resolve["resolve() (resolver/resolve.ts)"]
  Tools --> PageIdx[loadPageIndex]
  Tools --> Supp[loadSuppressions]
  Tools --> Geo["computeGeometry / cache.getGeometry"]
  Tools --> Img["pageImage.ts renderPage/renderStrip-style crop, images.ts fetchPage"]
  Tools --> Cache["ReaderCache (Upstash or MemoryKv)"]
```

No module here imports `src/lib/reader/{model,bind,handlers,header,read,scan,pageOps,cost}.ts` (see finding (e)).

## Components and Interfaces

```ts
// app/mcp/tools.ts
export interface McpDeps {
  pageIndex: () => Promise<PageIndex>;
  suppressions: () => Promise<SuppressionSet>;
  cache: ReaderCache;              // createReaderCache(store, log)
  fetch: FetchLike;                // S3, or createFixtureFetch() in tests
  now: () => number;
  fixtureMode: boolean;            // READER_FIXTURES=1
  dirs: { pageCache: string; fixturePages: string; data: string };
}

export type ToolResult =
  | { content: [{ type: "text"; text: string }] }
  | { content: [{ type: "text"; text: string }, { type: "image"; data: string; mimeType: "image/jpeg" }] }
  | { content: [{ type: "text"; text: string }]; isError: true };

export function resolveAddress(deps: McpDeps, input: unknown): Promise<ToolResult>;
export function listDistrictPages(deps: McpDeps, input: unknown): Promise<ToolResult>;
export function readPageRegion(deps: McpDeps, input: unknown): Promise<ToolResult>;
export function getCachedReading(deps: McpDeps, input: unknown): Promise<ToolResult>;
```

Each handler: (1) parses/validates `input` against its Zod shape — this *is* the "validate before any file/network access" step (Req 2.1), since the SDK calls the handler only after schema validation fails or passes, and the handler does its own semantic checks (known `ed`, `file` in index, Region shape, line/box ranges, Name_Side_Limit) before touching `deps`; (2) on failure returns `{ isError: true, content: [{ type: "text", text: "<field>: <reason>" }] }`; (3) on an unexpected `catch`, logs the real error to `console.error` and returns the fixed generic `Tool_Error` text, never the caught error's message or stack (Req 2.5).

## Data Models

Zod input shapes (`ZodRawShape`, passed to `server.registerTool`):

```ts
const City = z.enum(["manhattan", "boston"]);
const Region = z.union([
  z.object({ line: z.number() }),
  z.object({ header: z.literal(true) }),
  z.object({ box: z.object({ x0: z.number(), y0: z.number(), x1: z.number(), y1: z.number() }) }),
  z.object({ page: z.literal(true) }),
]);

resolve_address:      { address: z.string(), city: City.optional(), offline: z.boolean().optional() }
list_district_pages:  { city: City, ed: z.string() }
read_page_region:      { city: City, ed: z.string(), file: z.string(), region: Region }
get_cached_reading:   { city: City, ed: z.string(), file: z.string() }
```

Outputs (text block is always JSON-stringified; image block only for `read_page_region` on a non-withheld result):

- `resolve_address` → the `ResolveResponse` as-is (`status`, `city`, `candidates[]` with `ed`, `confidence`, `sides` as the boundary description, `basis`, `distance_m`; `district-resolver` design owns this shape).
- `list_district_pages` → `{ pages: [{ file, image_index, sheet_number: string | null, cached: boolean, geometry_source: "detected" | "calibrated" | null }] }`. `sheet_number` from `cache.getHeader(page)`; `cached` from `existsSync(data/cache/pages/<file>)`; `geometry_source` from `cache.getGeometry(page)`.
- `read_page_region` → text `{ ed, file, region, pixel_size: { width, height }, line?: { n, band, geometry_source } }` plus an image block, unless withheld/suppressed (text only, containing the Withheld_Note).
- `get_cached_reading` → `{ persons: PersonRecord[], header: PageHeader | null }` or `{ message: "no reading is cached for this page" }`. `PersonRecord`/`PageHeader` fields are exactly those in `src/lib/reader/types.ts:104-132`; no `race` key exists there or anywhere in Census_MCP's output path.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

PBT applies only to Census_MCP's own new, pure logic (validation, suppression/withheld gating, output allowlisting). Crop pixel math, the resolver, and page fetching are already property-tested in `page-reader` and `district-resolver` and are not re-tested here. The module-graph and "no Anthropic call" facts are single, non-varying static assertions (one module graph exists, not many), so they are checked by one dedicated test (see Testing Strategy), not a property.

### Property 1: Malformed input is always rejected, never acted on

*For any* tool input missing a required field, with a field of the wrong type, with an unknown `city`/`ed`, with a `file` absent from that ED's Page_Index, with a `line` that is not an integer 1-30, with a `box` that violates `0 ≤ x0 < x1 ≤ 100` / `0 ≤ y0 < y1 ≤ 100`, or with a `region` that is not exactly one of the four Region forms, validating the input returns a Tool_Error naming an invalid field and the handler makes no call into `deps` (no file read, no fetch).

**Validates: Requirements 2.1, 2.2, 2.3**

### Property 2: A box past the Name_Side_Limit is always named in the error

*For any* `box` Region with `x1 > 52.5`, validation returns a Tool_Error whose message contains the text "Name_Side_Limit".

**Validates: Requirements 2.4**

### Property 3: An unexpected exception never reaches the client

*For any* error thrown by a tool's dependencies (any message, any `Error` subtype), the handler's result is the fixed generic Tool_Error text — never the thrown message or a stack frame — while the real error is written to `console.error` and never to stdout.

**Validates: Requirements 2.5, 1.6**

### Property 4: Withheld or suppressed targets never produce image bytes

*For any* Region, any `SuppressionSet`, and any `Geometry_Source`, if the page is a Withheld_Page (some suppressed line and a non-`detected` geometry) for any Region form, or the Region is `{ line: N }` for a suppressed `N`, or the Region is `{ header: true }` and the header is suppressed, then `read_page_region`'s result contains the Withheld_Note text and no image content block.

**Validates: Requirements 6.1, 6.2, 6.3, 6.4**

### Property 5: Cached readings are allowlisted, suppression-filtered and unmodified

*For any* stored JSON value for a page's reading/header — including extra keys such as `"race"` or other unknown fields — and *for any* `SuppressionSet`, `get_cached_reading`'s output contains only the defined `PersonRecord` fields and the three header fields, omits any `PersonRecord` whose line is suppressed and omits the header entirely when the header is suppressed, and every surviving field value equals the stored value exactly (no trimming, casing or spelling change).

**Validates: Requirements 7.3, 7.4, 7.5**

## Error Handling

All four handlers share one `try`/`catch` shell in `tools.ts`. Errors fall into three cases, lowest layer first:

1. **Validation failure** (Zod parse error or a semantic check above) → `{ isError: true, content: [{ type: "text", text: \`${field}: ${reason}\` }] }`. No lookup, fetch or cache read has happened yet.
2. **Expected domain failure** — unknown `ed`, Suppression_List unreadable, image undecodable/unfetchable — each maps to a specific short message (Req 2.2, 5.5, 6.5), still via `isError: true`, still with no stack trace or path.
3. **Anything else** (`catch (err)`) → `console.error("census-mcp:", err)` (stderr only, per Req 2.5/1.6) and the fixed text `"Internal error. See server stderr for detail."` No secret (`ANTHROPIC_API_KEY`, Upstash token) is ever interpolated into a response, an error, or a log line (Req 8.4) — the server never reads `ANTHROPIC_API_KEY` at all, and the Upstash pair is read once at startup and only used to construct the client, never echoed.

## Testing Strategy

**Unit/example tests** (`app/tests/mcp/tools.test.ts`): one example per branch that a property doesn't already cover — `resolve_address` offline vs. online (Fetch_Spy asserts the Census geocoder URL is/isn't called), `list_district_pages` unknown ED, `get_cached_reading` hit vs. miss, Suppression_List load failure, header-suppressed-only page. Fetch is `createFixtureFetch()` (reused from `src/lib/fixtures/fetch.ts`) backed by the two `tests/fixtures/ui/pages/*.jpg` files; the Reader_Cache is a plain `MemoryKv` seeded by hand per test, not `FileKv` (finding (b)) and not `tests/baselines/*` (never edited).

**Property tests** (`app/tests/mcp/tools.property.test.ts`, `fast-check`, already a devDependency, ≥100 runs each): one test per Property above, generating request shapes, suppression keys and stored JSON by hand (plain objects/arrays — no image decode, no network, so each run is sub-millisecond). Tagged:
`// Feature: census-mcp, Property N: <property text>`

**Module-graph guard** (`app/tests/mcp/moduleGraph.test.ts`, INTEGRATION/static — reuses the `tests/resolver/static.test.ts` pattern): parses `app/mcp/server.ts` and `tools.ts` with a regex-based static import walk (no bundler) and asserts `@anthropic-ai/sdk` and `src/lib/reader/model.ts` never appear in the transitive import set; also asserts `app/package.json`'s `@modelcontextprotocol/sdk` version string has no `^`/`~`/range character (same assertion style as `static.test.ts:50-54`).

**Protocol smoke test** (`app/tests/mcp/protocol.test.ts`): `InMemoryTransport.createLinkedPair()` connects a `Client` to the real `McpServer` built with fixture `McpDeps`; `client.listTools()` asserts exactly the four names; one `client.callTool()` per tool with a minimal valid input asserts a non-error result. This is the one place a transport is exercised end to end; everything else calls the exported handler functions directly.

**Time budget**: these files run inside the existing `npm --prefix app run test -- --run` step of `scripts/regression-check.sh`. Measured current total is 34 s (finding (d)); the new files are pure in-memory/no-decode work, expected to add low single-digit seconds, keeping the script under the 50 s ceiling (Req 9.7) with room to spare.

## Fixture_Mode

`buildDeps(env)` in `server.ts` calls `fixtureMode(env)` from `src/lib/fixtures/mode.ts`. `refused` throws (the server exits with a message on stderr). `on` uses a `MemoryKv` (never Upstash), calls `seedFixtureMode`, and sets `deps.fetch` to a function that rejects every call, so no network is possible. `seedFixtureMode` reads `HOUSEHOLD_FILE` and `HEADER_FILE` (ED 31-533 sheet 7, page `43290879-New_York-009353-0008`) as JSON, parses them with `parseCachedReadingValue` and `parseHeaderValue`, and stores the Page_Geometry from `computeGeometry(decodeGray(fixture page))`, which is what the app's Fixture_Mode does for world `main`. Page images then come only from `app/tests/fixtures/ui/pages/` and `data/cache/pages`; nothing is written. World `calibrated` and `withheld` are not supported.

## Registration (`.kiro/settings/mcp.json`, new file)

```json
{
  "mcpServers": {
    "census-mcp": {
      "command": "npm",
      "args": ["--prefix", "app", "run", "mcp"],
      "disabled": false,
      "autoApprove": ["resolve_address", "list_district_pages", "read_page_region", "get_cached_reading"]
    },
    "census-mcp-fixtures": {
      "command": "npm",
      "args": ["--prefix", "app", "run", "mcp"],
      "env": { "READER_FIXTURES": "1" },
      "disabled": false,
      "autoApprove": ["resolve_address", "list_district_pages", "read_page_region", "get_cached_reading"]
    }
  }
}
```

## README.md section outline (new "## MCP server" section, after "## Setup")

1. One line: what it is and that it makes no Anthropic call, costs nothing to run.
2. Kiro: already registered via `.kiro/settings/mcp.json`; nothing to do.
3. Claude Code: `claude mcp add census-mcp -- npm --prefix app run mcp` (stdio), with the same four tools auto-approved or not per the user's own trust settings.
4. The four tools in one line each (name, one-sentence purpose).
5. Note: reads `data/cache/pages/` and S3 for `read_page_region`; everything else is local/cache-only.
6. The two registrations: `census-mcp` (live) and `census-mcp-fixtures` (`READER_FIXTURES=1`, offline, ED 31-533 sheet 7 only).

## Open questions and recommended defaults

- **Reader_Cache binding for the long-lived MCP process (decided).** Same choice as `bindReader` (Upstash pair when configured, else one process-local `MemoryKv`), built directly in `server.ts` rather than through `bind.ts`, to keep the Anthropic-free module graph (finding (e)). Decided by the coordinator.
- **`zod` version (decided).** Pinned exactly to `4.6.7`, the version already resolved transitively in `package-lock.json`, to avoid installing a second zod.
- **`list_district_pages` "cached" check.** Recommended: `existsSync` against `data/cache/pages/<file>` (same directory the reader fetch-and-cache path writes). Flag if a different Local_Page_Cache path was intended.
- **Crop_Audit (Requirement 10) scheduling.** Not part of this design; it is a manual Kiro-driven procedure to run once the server is implemented and registered, writing to `docs/reader-findings.md`, through `census-mcp-fixtures` (ED 31-533 sheet 7; fewer than 10 people is expected and the count is stated). It can be re-run on `census-mcp` once showcase pages are cached. No code change needed for it.
