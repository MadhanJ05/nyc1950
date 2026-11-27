// census-mcp task 7.1: the Kiro workspace registration of the MCP server. Offline file reads only.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const mcpJson = JSON.parse(readFileSync(resolve(repoRoot, ".kiro/settings/mcp.json"), "utf8"));
const pkg = JSON.parse(readFileSync(resolve(repoRoot, "app/package.json"), "utf8"));
const servers = mcpJson.mcpServers as Record<string, { command: string; args: string[]; env?: Record<string, string>; disabled?: boolean; autoApprove?: string[] }>;
const READ_ONLY_TOOLS = ["resolve_address", "list_district_pages", "read_page_region", "get_cached_reading", "get_year_built"];

describe("Kiro MCP registration", () => {
  for (const name of ["census-mcp", "census-mcp-fixtures"]) {
    it(`${name} runs npm --prefix app run mcp, enabled, with exactly the read-only tools auto-approved`, () => {
      const s = servers[name];
      expect(s).toBeDefined();
      expect([s.command, ...s.args]).toEqual(["npm", "--prefix", "app", "run", "mcp"]);
      expect(s.disabled).toBe(false);
      expect([...(s.autoApprove ?? [])].sort()).toEqual([...READ_ONLY_TOOLS].sort());
    });
  }

  it("only the fixtures registration sets READER_FIXTURES=1", () => {
    expect(servers["census-mcp-fixtures"].env?.READER_FIXTURES).toBe("1");
    expect(servers["census-mcp"].env?.READER_FIXTURES).toBeUndefined();
  });

  it("the npm mcp script is tsx mcp/server.ts", () => {
    expect(pkg.scripts.mcp).toBe("tsx mcp/server.ts");
  });
});
