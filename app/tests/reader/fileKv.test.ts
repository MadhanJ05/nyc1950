// FileKv: the local-file KvStore of the offline tools (design section 11). Scratch files only, under tests/results/tmp/.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createReaderCache } from "../../src/lib/reader/cache";
import { FileKv } from "../../src/lib/reader/kv/file";
import { testPage } from "./helpers/mocks";

const TMP = path.resolve(__dirname, "../../../tests/results/tmp", `filekv-test-${process.pid}`);
const file = path.join(TMP, "kv.json");

beforeEach(() => {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP, { recursive: true });
});
afterEach(() => {
  rmSync(TMP, { recursive: true, force: true });
});

describe("FileKv", () => {
  it("keeps strings, counters and hashes, and a new instance on the same file sees them", async () => {
    const kv = new FileKv(file);
    expect(await kv.get("a")).toBeNull();
    await kv.set("b", "two");
    await kv.set("a", "one", 60);
    expect(await kv.incrBy("n", 2)).toBe(2);
    expect(await kv.incrBy("n", 3)).toBe(5);
    expect(await kv.hincrBy("h", "f", 1)).toBe(1);
    expect(await kv.hincrBy("h", "f", 1)).toBe(2);
    expect(await kv.mget(["a", "zz", "b", "h"])).toEqual(["one", null, "two", null]);

    const again = new FileKv(file);
    expect(await again.get("a")).toBe("one");
    expect(await again.get("n")).toBe("5");
    expect(await again.hgetall("h")).toEqual({ f: "2" });
    expect(await again.hgetall("missing")).toEqual({});
  });

  it("writes the documented layout with sorted keys, through a temp file that is renamed away", async () => {
    const kv = new FileKv(file);
    await Promise.all([kv.set("z", "1"), kv.set("a", "2"), kv.set("m", "3")]);
    const doc = JSON.parse(readFileSync(file, "utf8"));
    expect(doc.schema_version).toBe(1);
    expect(Object.keys(doc.entries)).toEqual(["a", "m", "z"]);
    expect(readdirSync(TMP)).toEqual(["kv.json"]);
  });

  it("rejects a wrong type and a non-integer like the other stores", async () => {
    const kv = new FileKv(file);
    await kv.set("s", "text");
    await kv.hincrBy("h", "f", 1);
    await expect(kv.incrBy("s", 1)).rejects.toThrow();
    await expect(kv.hgetall("s")).rejects.toThrow("WRONGTYPE");
    await expect(kv.get("h")).rejects.toThrow("WRONGTYPE");
    await expect(kv.incrBy("n", 1.5)).rejects.toThrow();
  });

  it("does not replace a damaged file: the first command throws and the file is unchanged", async () => {
    writeFileSync(file, "{not json");
    const kv = new FileKv(file);
    await expect(kv.get("a")).rejects.toThrow();
    await expect(kv.set("a", "1")).rejects.toThrow();
    expect(readFileSync(file, "utf8")).toBe("{not json");
  });

  it("works as the store of a ReaderCache", async () => {
    const cache = createReaderCache(new FileKv(file));
    const page = testPage(3);
    expect(await cache.getScan(page)).toBeNull();
    await cache.putScan(page, { v: 1, entries: [{ line: 1, house_number: "12", unit: "", street: "Main St", confidence: "high" }] });
    const reread = createReaderCache(new FileKv(file));
    expect((await reread.getScan(page))?.entries[0].house_number).toBe("12");
  });
});
