import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  EFFORT,
  HEADER_MAX_TOKENS,
  HEADER_MODEL,
  HEADER_PROMPT,
  HEADER_PROMPT_VERSION,
  HEADER_REQUEST,
  HEADER_SCHEMA,
  READ_MAX_TOKENS,
  READ_MODEL,
  READ_PROMPT,
  READ_PROMPT_VERSION,
  READ_REQUEST,
  READ_SCHEMA,
  SCAN_MAX_TOKENS,
  SCAN_MODEL,
  SCAN_PROMPT,
  SCAN_PROMPT_BASE,
  SCAN_PROMPT_HEAD,
  SCAN_PROMPT_TAIL,
  SCAN_PROMPT_VERSION,
  SCAN_REQUEST,
  SCAN_SCHEMA,
  lockInput,
  type ReaderRequestSpec,
} from "../../src/lib/reader/prompts";

const REPO = path.resolve(__dirname, "../../..");
const LOCK_PATH = path.resolve(__dirname, "../../src/lib/reader/prompts.lock.json");

type LockEntry = { version: string; sha256: string };
type Lock = { scan: LockEntry; read: LockEntry; header: LockEntry };

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** Returns null when the lock is consistent, else the reason the build must fail. */
function checkLock(entry: LockEntry, version: string, hash: string): string | null {
  if (entry.sha256 !== hash && entry.version === version) {
    return "prompt, schema, model or max_tokens changed but the Prompt_Version did not: bump it";
  }
  if (entry.sha256 !== hash || entry.version !== version) {
    return "prompts.lock.json is stale: update it to the new version and hash";
  }
  return null;
}

function pythonSource(): string {
  return readFileSync(path.join(REPO, "pipeline/run_pages.py"), "utf8");
}

describe("request shapes", () => {
  it("snapshots the scan request", () => {
    expect(SCAN_REQUEST).toMatchSnapshot();
  });

  it("snapshots the read request", () => {
    expect(READ_REQUEST).toMatchSnapshot();
  });

  it("snapshots the header request", () => {
    expect(HEADER_REQUEST).toMatchSnapshot();
  });

  it("uses the agreed models, limits and effort", () => {
    expect(SCAN_MODEL).toBe("claude-haiku-5-5");
    expect(READ_MODEL).toBe("claude-sonnet-5-5");
    expect(SCAN_MAX_TOKENS).toBe(16000);
    expect(READ_MAX_TOKENS).toBe(8000);
    expect(EFFORT).toBe("low");
    expect(HEADER_MODEL).toBe("claude-haiku-5-5");
    expect(HEADER_MAX_TOKENS).toBe(500);
    expect(HEADER_REQUEST.kind).toBe("header");
    expect(HEADER_REQUEST.effort).toBe("low");
  });
});

describe("scan prompt and schema are verbatim from pipeline/run_pages.py", () => {
  it("prompt text is identical", () => {
    const m = /^PROMPT = """([\s\S]*?)"""/m.exec(pythonSource());
    expect(m).not.toBeNull();
    expect(SCAN_PROMPT_BASE).toBe(m![1]);
  });

  it("schema is identical", () => {
    const m = /^SCHEMA = (\{[\s\S]*?\})\n\n\n/m.exec(pythonSource());
    expect(m).not.toBeNull();
    const asJson = m![1].replace(/\bFalse\b/g, "false").replace(/\bTrue\b/g, "true");
    expect(SCAN_SCHEMA).toEqual(JSON.parse(asJson));
  });

  it("max_tokens equals the one in run_pages.py", () => {
    const m = /max_tokens=(\d+)/.exec(pythonSource());
    expect(Number(m![1])).toBe(SCAN_MAX_TOKENS);
  });
});

describe("scan prompt for the Manhattan and Boston layout (Requirements 4.7 to 4.9)", () => {
  it("is head, verbatim base and tail, joined by blank lines", () => {
    expect(SCAN_PROMPT).toBe([SCAN_PROMPT_HEAD, SCAN_PROMPT_BASE, SCAN_PROMPT_TAIL].join("\n\n"));
  });

  it("says a number above an apartment or floor designation in the same cell is the house number, with the three examples", () => {
    expect(SCAN_PROMPT_TAIL).toMatch(/number written above an apartment or floor designation in the same column-2 cell is the house number/);
    expect(SCAN_PROMPT_TAIL).toContain('"74" over "1F" gives house_number "74" and unit "1F"');
    expect(SCAN_PROMPT_TAIL).toContain('"1393" over "1st" gives house_number "1393" and unit "1st"');
    expect(SCAN_PROMPT_TAIL).toContain('"1417" over "Apt 101" gives house_number "1417" and unit "Apt 101"');
  });

  it("names image 2 as the rotated street column, line 1 at the right end, and asks for the name on every line it spans", () => {
    expect(SCAN_PROMPT_HEAD).toMatch(/Image 2 shows column 1, the street names/);
    expect(SCAN_PROMPT_HEAD).toMatch(/rotated 90 degrees clockwise/);
    expect(SCAN_PROMPT_HEAD).toMatch(/Line 1 is at the right end and line 30 is at the left end/);
    expect(SCAN_PROMPT_TAIL).toMatch(/read each street name from image 2 and apply it to every line that it spans/);
    expect(SCAN_PROMPT_HEAD).toMatch(/Image 1 shows the address columns/);
  });

  it("has a new scan Prompt_Version, and the read and header versions are unchanged", () => {
    expect(SCAN_PROMPT_VERSION).toBe("scan-2026-11-24a");
    expect(SCAN_PROMPT_VERSION).not.toBe("scan-2026-11-22a");
    expect(READ_PROMPT_VERSION).toBe("read-2026-11-22a");
    expect(HEADER_PROMPT_VERSION).toBe("header-2026-11-23a");
  });
});

describe("read prompt and schema", () => {
  it("schema items hold exactly the 11 Person_Record fields, all required, nothing extra", () => {
    const items = READ_SCHEMA.properties.persons.items;
    const fields = [
      "line",
      "surname",
      "given_name",
      "surname_from_ditto",
      "relationship",
      "sex",
      "age_as_written",
      "birthplace",
      "occupation",
      "industry",
      "legibility",
    ];
    expect(Object.keys(items.properties).sort()).toEqual([...fields].sort());
    expect([...items.required].sort()).toEqual([...fields].sort());
    expect(items.additionalProperties).toBe(false);
    expect(READ_SCHEMA.additionalProperties).toBe(false);
    expect(items.properties.legibility.enum).toEqual(["clear", "unclear", "illegible"]);
  });

  it("asks for age as written, ditto and legibility", () => {
    expect(READ_PROMPT).toContain("age_as_written");
    expect(READ_PROMPT).toContain("surname_from_ditto");
    expect(READ_PROMPT).toContain("legibility");
    expect(READ_PROMPT).toContain("Never guess or correct a value.");
  });
});

describe("header prompt and schema (Req 18.4)", () => {
  it("the schema object holds exactly the 3 header fields, all required, each string or null, nothing extra", () => {
    const fields = ["date_started", "sheet_number", "enumerator_name"];
    expect(Object.keys(HEADER_SCHEMA.properties).sort()).toEqual([...fields].sort());
    expect([...HEADER_SCHEMA.required].sort()).toEqual([...fields].sort());
    expect(HEADER_SCHEMA.additionalProperties).toBe(false);
    for (const f of fields) {
      expect(HEADER_SCHEMA.properties[f as keyof typeof HEADER_SCHEMA.properties]).toEqual({
        anyOf: [{ type: "string" }, { type: "null" }],
      });
    }
  });

  it("asks for the three entries as written and tells the model to ignore the Checked by entries", () => {
    for (const f of ["date_started", "sheet_number", "enumerator_name"]) expect(HEADER_PROMPT).toContain(f);
    expect(HEADER_PROMPT).toContain('"Date sheet started"');
    expect(HEADER_PROMPT).toContain('"Sheet number"');
    expect(HEADER_PROMPT).toContain(`"Enumerator's signature"`);
    expect(HEADER_PROMPT).toContain('Ignore the "Checked by" entries');
    expect(HEADER_PROMPT).toContain("Never guess, complete or correct a value.");
  });
});

describe("privacy", () => {
  const forbidden = /\b(race|color|colour)\b|column\s*9/i;
  it("no prompt or schema mentions the forbidden items", () => {
    for (const text of [
      SCAN_PROMPT,
      READ_PROMPT,
      HEADER_PROMPT,
      JSON.stringify(SCAN_SCHEMA),
      JSON.stringify(READ_SCHEMA),
      JSON.stringify(HEADER_SCHEMA),
    ]) {
      expect(text).not.toMatch(forbidden);
    }
  });
});

describe("prompt lock", () => {
  const lock = JSON.parse(readFileSync(LOCK_PATH, "utf8")) as Lock;
  const cases: [string, ReaderRequestSpec, LockEntry, string][] = [
    ["scan", SCAN_REQUEST, lock.scan, SCAN_PROMPT_VERSION],
    ["read", READ_REQUEST, lock.read, READ_PROMPT_VERSION],
    ["header", HEADER_REQUEST, lock.header, HEADER_PROMPT_VERSION],
  ];

  it.each(cases)("%s lock matches the current prompt, schema, model and max_tokens", (_k, spec, entry, version) => {
    expect(spec.promptVersion).toBe(version);
    expect(checkLock(entry, version, sha256(lockInput(spec)))).toBeNull();
  });

  it("fails when the hash changes but the version does not", () => {
    const entry: LockEntry = { version: "v1", sha256: "a".repeat(64) };
    expect(checkLock(entry, "v1", "b".repeat(64))).toMatch(/bump it/);
  });

  it("fails when the version changes but the lock was not updated", () => {
    const entry: LockEntry = { version: "v1", sha256: "a".repeat(64) };
    expect(checkLock(entry, "v2", "b".repeat(64))).toMatch(/stale/);
    expect(checkLock(entry, "v2", "a".repeat(64))).toMatch(/stale/);
  });

  it("accepts an unchanged lock", () => {
    const entry: LockEntry = { version: "v1", sha256: "a".repeat(64) };
    expect(checkLock(entry, "v1", "a".repeat(64))).toBeNull();
  });

  it("every ingredient of the request changes the hash", () => {
    const base = sha256(lockInput(SCAN_REQUEST));
    const variants: ReaderRequestSpec[] = [
      { ...SCAN_REQUEST, prompt: SCAN_REQUEST.prompt + " " },
      { ...SCAN_REQUEST, model: "other-model" },
      { ...SCAN_REQUEST, maxTokens: SCAN_REQUEST.maxTokens + 1 },
      { ...SCAN_REQUEST, schema: { ...SCAN_SCHEMA, required: [] } },
    ];
    for (const v of variants) expect(sha256(lockInput(v))).not.toBe(base);
  });

  it("the hash does not depend on schema key order", () => {
    const a = { ...SCAN_REQUEST, schema: { type: "object", required: ["x"] } };
    const b = { ...SCAN_REQUEST, schema: { required: ["x"], type: "object" } };
    expect(lockInput(a)).toBe(lockInput(b));
  });
});
