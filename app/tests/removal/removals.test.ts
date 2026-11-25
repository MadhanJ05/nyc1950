// Removal_List_Script (experience Req 22.1-22.4), against a MemoryKv. No network.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import { dayKey, requestKey, utcDay, type RemovalRequest } from "../../src/lib/removal/store";
import { runRemovals } from "../../scripts/removals";

const NOW = Date.parse("2026-11-20T12:00:00Z");
const DAY = 86_400_000;

function req(id: string, createdMs: number, over: Partial<RemovalRequest> = {}): RemovalRequest {
  return {
    v: 1,
    id,
    created: new Date(createdMs).toISOString(),
    type: "remove_person",
    url: `https://example.test/r/${id}`,
    ed: "31-1066",
    file: "page-0001.jpg",
    line: 7,
    message: `message ${id}`,
    contact: "who@example.test",
    ...over,
  } as RemovalRequest;
}

/** Stores requests the way saveRemoval does. `ageDays` is the age of each at NOW, listed in storage order. */
async function seed(kv: MemoryKv, items: { id: string; ageDays: number; over?: Partial<RemovalRequest> }[]) {
  const counts = new Map<string, number>();
  for (const it of items) {
    const ms = NOW - it.ageDays * DAY;
    const day = utcDay(ms);
    const n = (counts.get(day) ?? 0) + 1;
    counts.set(day, n);
    await kv.set(dayKey(day), String(n));
    await kv.set(requestKey(day, n), JSON.stringify(req(it.id, ms, it.over)));
  }
}

async function run(kv: MemoryKv, argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runRemovals(kv, argv, { out: (l) => out.push(l), err: (l) => err.push(l) }, NOW);
  return { code, out, err };
}

describe("Removal_List_Script", () => {
  it("lists the last 91 days oldest first, with every field, and skips older requests", async () => {
    const kv = new MemoryKv(() => NOW);
    await seed(kv, [
      { id: "new", ageDays: 0 },
      { id: "old", ageDays: 90 },
      { id: "mid-a", ageDays: 10 },
      { id: "mid-b", ageDays: 10 },
      { id: "too-old", ageDays: 91 },
    ]);
    const { code, out } = await run(kv, []);
    expect(code).toBe(0);
    const rows = out.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(rows.map((r) => r.id)).toEqual(["old", "mid-a", "mid-b", "new"]);
    expect(Object.keys(rows[0]).sort()).toEqual(["contact", "created", "ed", "file", "id", "line", "message", "type", "url"]);
    expect(rows[0].contact).toBe("who@example.test");
  });

  it("--approve prints only the ED, file and line, and no contact", async () => {
    const kv = new MemoryKv(() => NOW);
    await seed(kv, [{ id: "a1", ageDays: 3 }]);
    const { code, out, err } = await run(kv, ["--approve", "a1"]);
    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(out).toEqual(['{"ed":"31-1066","file":"page-0001.jpg","line":7}']);
    expect(out.join("")).not.toContain("example.test");
  });

  it("--approve of a request without a line prints nothing and fails", async () => {
    const kv = new MemoryKv(() => NOW);
    await seed(kv, [{ id: "n1", ageDays: 1, over: { ed: null, file: null, line: null } }]);
    const { code, out } = await run(kv, ["--approve", "n1"]);
    expect(code).toBe(1);
    expect(out).toEqual([]);
  });

  it("--delete expires the key at once and the request disappears from the list", async () => {
    let t = NOW;
    const kv = new MemoryKv(() => t);
    await seed(kv, [
      { id: "d1", ageDays: 2 },
      { id: "d2", ageDays: 2 },
    ]);
    const { code } = await run(kv, ["--delete", "d1"]);
    expect(code).toBe(0);
    t += 1500; // the one-second expiry has passed
    expect(await kv.get(requestKey(utcDay(NOW - 2 * DAY), 1))).toBeNull();
    const rows = (await run(kv, [])).out.map((l) => JSON.parse(l) as { id: string });
    expect(rows.map((r) => r.id)).toEqual(["d2"]);
  });

  it("an unknown id is an error for --approve and --delete, and a bad argument list is a usage error", async () => {
    const kv = new MemoryKv(() => NOW);
    await seed(kv, [{ id: "x", ageDays: 1 }]);
    for (const flag of ["--approve", "--delete"]) {
      const r = await run(kv, [flag, "nope"]);
      expect(r.code).toBe(1);
      expect(r.out).toEqual([]);
      expect(r.err[0]).toContain("nope");
    }
    expect((await run(kv, ["--approve"])).code).toBe(2);
    expect((await run(kv, ["--bogus"])).code).toBe(2);
  });

  it("imports no Anthropic SDK and no model or reader code beyond the KV stores", () => {
    const src = readFileSync(new URL("../../scripts/removals.ts", import.meta.url), "utf8");
    const specs = [...src.matchAll(/^import[^;]*?from\s+"([^"]+)"/gms)].map((m) => m[1]);
    expect(specs.length).toBeGreaterThan(0);
    expect(specs.filter((s) => /anthropic/i.test(s))).toEqual([]);
    const reader = specs.filter((s) => /lib\/reader\//.test(s)).sort();
    expect(reader).toEqual(["../src/lib/reader/cache", "../src/lib/reader/kv/upstash"]);
    expect(src).not.toMatch(/ANTHROPIC|Anthropic/);
  });
});
