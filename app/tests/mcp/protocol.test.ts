// census-mcp task 6.2: the MCP protocol surface (Requirements 1.3, 9.5).
// (a) a real Client talks to the real McpServer over a linked in-memory pair; (b) the real entry is spawned once over stdio.
// No Anthropic call, no network (Fixture_Mode), page-cache writes go to a scratch directory.
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REPO_ROOT } from "../../mcp/paths";
import { buildDeps, createServer } from "../../mcp/server";

const ED = "31-533";
const FILE = "43290879-New_York-009353-0008.jpg";
// nyc-map task 18.1 adds get_year_built, the fifth tool.
const TOOLS = ["get_cached_reading", "get_year_built", "list_district_pages", "read_page_region", "resolve_address"];
const TMP = path.join(REPO_ROOT, "tests", "results", "tmp", "protocol");

const names = (r: { tools: { name: string }[] }) => r.tools.map((t) => t.name).sort();

describe("Census_MCP over an in-memory transport", () => {
  let client: Client;

  beforeAll(async () => {
    rmSync(TMP, { recursive: true, force: true });
    mkdirSync(TMP, { recursive: true });
    const deps = await buildDeps({ READER_FIXTURES: "1" });
    deps.dirs = { ...deps.dirs, pageCache: TMP };
    const server = createServer(deps);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "protocol-test", version: "0.0.0" });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  });

  afterAll(async () => {
    await client?.close();
    rmSync(TMP, { recursive: true, force: true });
  });

  it("lists exactly the five tools", async () => {
    expect(names(await client.listTools())).toEqual(TOOLS);
  });

  it("resolve_address returns a non-error result for a cached address, offline", async () => {
    const r = await client.callTool({ name: "resolve_address", arguments: { address: "1 Arden St", city: "manhattan", offline: true } });
    expect(r.isError).toBeFalsy();
    const first = (r.content as { type: string; text: string }[])[0];
    expect(first.type).toBe("text");
    expect(JSON.parse(first.text).candidates.length).toBeGreaterThan(0);
  });

  it("list_district_pages returns a non-error result", async () => {
    const r = await client.callTool({ name: "list_district_pages", arguments: { city: "manhattan", ed: ED } });
    expect(r.isError).toBeFalsy();
  });

  it("read_page_region returns a non-error result with an image", async () => {
    const r = await client.callTool({ name: "read_page_region", arguments: { city: "manhattan", ed: ED, file: FILE, region: { header: true } } });
    expect(r.isError).toBeFalsy();
    expect((r.content as { type: string }[]).some((c) => c.type === "image")).toBe(true);
  });

  it("get_cached_reading returns a non-error result", async () => {
    const r = await client.callTool({ name: "get_cached_reading", arguments: { city: "manhattan", ed: ED, file: FILE } });
    expect(r.isError).toBeFalsy();
  });
});

describe("Census_MCP entry over stdio", () => {
  let transport: StdioClientTransport | undefined;

  // The child is always closed here, also when an assertion or the connect fails.
  afterAll(async () => {
    await transport?.close();
  });

  it("starts with `npm --prefix app run mcp` and lists the five tools", async () => {
    transport = new StdioClientTransport({
      command: "npm",
      args: ["--prefix", "app", "run", "mcp", "--silent"],
      cwd: REPO_ROOT,
      env: { ...(process.env as Record<string, string>), READER_FIXTURES: "1" },
      stderr: "ignore",
    });
    const client = new Client({ name: "protocol-test-stdio", version: "0.0.0" });
    await client.connect(transport);
    expect(names(await client.listTools())).toEqual(TOOLS);
    await client.close();
  }, 20_000);
});
