// Census_MCP: a local stdio MCP server over the project's read-only page tools (census-mcp spec).
// Start it with `npm --prefix app run mcp`. It makes no Anthropic call and its module graph never reaches the model
// client (a test walks it). Only MCP protocol messages go to stdout; every diagnostic goes to stderr.
//
// Data paths come from `./paths` (derived from this file's location), so the server works from any working directory.
//
// Bindings (decision 4): the Reader_Cache uses Upstash when UPSTASH_REDIS_REST_* or KV_REST_API_* are set, otherwise one
// process-local MemoryKv. They are built here, not through `src/lib/reader/bind.ts` (which imports the model client).
// Fixture_Mode (READER_FIXTURES=1): MemoryKv seeded with the fixture reading, header and geometry; no network; no writes.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { upstashCredentials } from "../src/lib/resolver/cache/upstash";
import { fixtureMode } from "../src/lib/fixtures/mode";
import { createReaderCache, type KvStore } from "../src/lib/reader/cache";
import { createSuppressionLoader } from "../src/lib/reader/evidence";
import { MemoryKv } from "../src/lib/reader/kv/memory";
import { UpstashKv } from "../src/lib/reader/kv/upstash";
import { createPageIndexLoader } from "../src/lib/reader/pageIndex";
import type { FetchLike } from "../src/lib/reader/images";
import { seedFixtureMode } from "./fixtureSeed";
import { DATA_DIR, FIXTURE_PAGES_DIR, PAGE_CACHE_DIR } from "./paths";
import {
  getCachedReading,
  getCachedReadingShape,
  getYearBuilt,
  getYearBuiltShape,
  listDistrictPages,
  listDistrictPagesShape,
  readPageRegion,
  readPageRegionShape,
  resolveAddress,
  resolveAddressShape,
  type McpDeps,
  type ToolResult,
} from "./tools";

type Env = Readonly<Record<string, string | undefined>>;

const NO_NETWORK: FetchLike = () => Promise.reject(new Error("no network in Fixture_Mode"));

/** Builds the dependencies of the tools. Throws when Fixture_Mode is refused (VERCEL_ENV=production) or seeding fails. */
export async function buildDeps(env: Env = process.env): Promise<McpDeps> {
  const mode = fixtureMode(env);
  if (mode === "refused") throw new Error("READER_FIXTURES=1 is refused when VERCEL_ENV=production");
  const fixtures = mode === "on";

  let store: KvStore = new MemoryKv();
  if (!fixtures) {
    const creds = upstashCredentials(env);
    if (creds !== null) store = new UpstashKv(creds.url, creds.token);
  }
  const cache = createReaderCache(store);
  if (fixtures) await seedFixtureMode(cache);

  return {
    pageIndex: createPageIndexLoader({ path: path.join(DATA_DIR, "page_index.json") }),
    suppressions: createSuppressionLoader({ path: path.join(DATA_DIR, "suppressions.json") }),
    cache,
    fetch: fixtures ? NO_NETWORK : (url, init) => fetch(url, init),
    now: Date.now,
    fixtureMode: fixtures,
    dirs: { pageCache: PAGE_CACHE_DIR, fixturePages: FIXTURE_PAGES_DIR, data: DATA_DIR },
  };
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true } as const;

/** Registers the four Tools. Handlers validate their own input again, so they are safe to call without the SDK. */
export function createServer(deps: McpDeps): McpServer {
  const server = new McpServer({ name: "census-mcp", version: "0.1.0" });
  const wrap = (run: (deps: McpDeps, input: unknown) => Promise<ToolResult>) => (args: unknown): Promise<CallToolResult> =>
    run(deps, args) as Promise<CallToolResult>;

  server.registerTool(
    "resolve_address",
    {
      description:
        "Resolve a Manhattan or Boston address to its candidate 1950 enumeration districts (status, ED IDs, confidence, boundary description). Uses only the free Census geocoder; offline=true uses the geocode cache only. No Claude call.",
      inputSchema: resolveAddressShape,
      annotations: READ_ONLY,
    },
    wrap(resolveAddress),
  );
  server.registerTool(
    "list_district_pages",
    {
      description:
        "List the census pages of one enumeration district in index order: file, image index, sheet number (when a header reading is cached), whether the image is in the local page cache, and the line-geometry source when cached. No network.",
      inputSchema: listDistrictPagesShape,
      annotations: READ_ONLY,
    },
    wrap(listDistrictPages),
  );
  server.registerTool(
    "read_page_region",
    {
      description:
        "Return a JPEG of one region of a census page: { line: 1-30 }, { header: true }, { box } in percent of the page (right edge at most 52.5, the name side), or { page: true } for the whole page. Pages with a removal request return a withheld note instead of an image.",
      inputSchema: readPageRegionShape,
      annotations: READ_ONLY,
    },
    wrap(readPageRegion),
  );
  server.registerTool(
    "get_cached_reading",
    {
      description:
        "Return the cached household reading and header reading of a page, exactly as stored (names as the enumerator wrote them). Makes no new reading and no network request; people on suppressed lines are left out.",
      inputSchema: getCachedReadingShape,
      annotations: READ_ONLY,
    },
    wrap(getCachedReading),
  );
  server.registerTool(
    "get_year_built",
    {
      description:
        "Return the year the building on a Manhattan lot was built, from the committed NYC PLUTO Lot_Index: { bbl, year, approximate, conflict }, or a text answer that no lot matches. Reads committed files only: no network, no file write, no Claude call.",
      inputSchema: getYearBuiltShape,
      annotations: READ_ONLY,
    },
    wrap(getYearBuilt),
  );
  return server;
}

/** Routes console output that would reach stdout to stderr: stdout carries protocol messages only. */
function silenceStdout(): void {
  console.log = console.error;
  console.info = console.error;
  console.debug = console.error;
}

async function main(): Promise<void> {
  silenceStdout();
  const server = createServer(await buildDeps());
  await server.connect(new StdioServerTransport());
}

// Start only when run as the entry (`tsx mcp/server.ts`); importing this module (tests) starts nothing.
const entry = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (entry === fileURLToPath(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error("census-mcp: failed to start:", err instanceof Error ? err.message : "unknown error");
    process.exit(1);
  });
}
