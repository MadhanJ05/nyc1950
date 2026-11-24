// CLI tests of the Reader_Harness (page-reader task 12.5; requirements 14.2, 14.5-14.14).
// Every test works on a temp copy of the answer keys, recordings and baseline under
// tests/results/tmp/ (gitignored), never on the committed files. No network, no model call.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  BASELINE_SCHEMA_VERSION,
  GATED,
  defaultPaths,
  parseArgs,
  runReaderHarness,
  type BaselineFile,
  type HarnessOptions,
} from "../../scripts/eval-reader";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const APP = path.join(REPO, "app");
const TMP_ROOT = path.join(REPO, "tests", "results", "tmp");

const INPUTS = [
  "tests/fixtures/house_numbers_key.json",
  "tests/fixtures/households_key.json",
  "tests/baselines/pages_sonnet_strip.json",
  "tests/baselines/pages_haiku_strip.json",
  "tests/baselines/households_sonnet.json",
  "tests/baselines/households_haiku.json",
  "tests/baselines/reader_python_reference.json",
  "tests/baselines/reader_baseline.json",
];

mkdirSync(TMP_ROOT, { recursive: true });
const made: string[] = [];

/** A fresh temp repo root holding copies of every input. */
function tempRoot(): string {
  const root = mkdtempSync(path.join(TMP_ROOT, "reader-harness-"));
  made.push(root);
  for (const f of INPUTS) {
    mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    copyFileSync(path.join(REPO, f), path.join(root, f));
  }
  return root;
}

afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

const sha = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");
const readJson = (file: string): any => JSON.parse(readFileSync(file, "utf8"));

async function run(root: string, extra: Partial<HarnessOptions> = {}) {
  const lines: string[] = [];
  const result = await runReaderHarness({ paths: defaultPaths(root), log: (l) => lines.push(l), ...extra });
  return { ...result, out: lines.join("\n") };
}

let root: string;
let baselinePath: string;
beforeEach(() => {
  root = tempRoot();
  baselinePath = path.join(root, "tests/baselines/reader_baseline.json");
});

describe("committed baseline", () => {
  it("holds the expected counts, both key hashes and informational lookups", () => {
    const b: BaselineFile = readJson(path.join(REPO, "tests/baselines/reader_baseline.json"));
    expect(b.schema_version).toBe(BASELINE_SCHEMA_VERSION);
    expect([b.scans.sonnet_strip.counts.house_ok, b.scans.sonnet_strip.counts.house_entries]).toEqual([367, 369]);
    expect([b.scans.haiku_strip.counts.house_ok, b.scans.haiku_strip.counts.house_entries]).toEqual([357, 367]);
    expect(b.households.sonnet.fields.surname_close).toEqual({ correct: 67, scored: 70 });
    expect(b.households.sonnet.fields.given_close).toEqual({ correct: 72, scored: 75 });
    expect(b.answer_key_hashes["tests/fixtures/house_numbers_key.json"]).toBe(sha(path.join(REPO, INPUTS[0])));
    expect(b.answer_key_hashes["tests/fixtures/households_key.json"]).toBe(sha(path.join(REPO, INPUTS[1])));
    expect(Object.keys(b.lookups_informational.sonnet_strip).sort()).toEqual([
      "python_parity",
      "runtime_carried_street",
      "runtime_key_street",
    ]);
    // No floor and no gate on the lookup figures: the gated measures are exactly these four.
    expect(GATED.map((g) => g.id)).toEqual(["sonnet_house", "haiku_house", "sonnet_surname_close", "sonnet_given_close"]);
  });
});

describe("a normal run", () => {
  it("passes, prints one line per measure, writes per-page files, and changes no input or the baseline", async () => {
    const before = Object.fromEntries(INPUTS.map((f) => [f, sha(path.join(root, f))]));
    const r = await run(root);
    expect(r.exitCode).toBe(0);
    expect(r.failures).toEqual([]);
    expect(r.baselineWritten).toBe(false);
    expect(r.out).toMatch(/GATED {2}house numbers \(Sonnet\): 367\/369 = [0-9.]+ \| floor 0\.99 \| baseline 367\/369/);
    expect(r.out).toMatch(/GATED {2}house numbers \(Haiku\): 357\/367 .*floor 0\.97/);
    expect(r.out).toMatch(/surname Close_Match \(Sonnet\): 67\/70 .*floor 0\.95/);
    expect(r.out).toMatch(/given name Close_Match \(Sonnet\): 72\/75 .*floor 0\.95/);
    expect(r.out).toMatch(/lookups \[sonnet_strip\] python-parity \(informational\).*equals the Python reference/);
    expect(r.out).toMatch(/lookups \[sonnet_strip\] runtime carried-street \(informational\)/);
    expect(r.out).toMatch(/lookups \[sonnet_strip\] runtime key-street \(informational\)/);
    expect(r.out).toContain("RESULT: PASS");

    const dir = path.join(root, "tests/results/reader_eval");
    const files = readdirSync(dir).sort();
    expect(files).toContain("il_01.json");
    expect(files).toContain("mi_12.json");
    expect(files.filter((f) => /^(il|mi)_\d+\.json$/.test(f))).toHaveLength(29);
    const il01 = readJson(path.join(dir, "il_01.json"));
    expect(il01.ed).toBe("103-4373");
    expect(il01.scans.sonnet_strip.counts.house_entries).toBeGreaterThan(0);
    expect(il01.households.sonnet.fields.surname_close.scored).toBeGreaterThan(0);
    expect(Array.isArray(il01.scans.sonnet_strip.wrong)).toBe(true);

    for (const f of INPUTS) expect(sha(path.join(root, f))).toBe(before[f]);
  });

  it("rewrites the baseline byte-identically from a missing one, only with --update-baseline", async () => {
    const committed = readFileSync(baselinePath);
    rmSync(baselinePath);

    const without = await run(root);
    expect(without.exitCode).toBe(1);
    expect(without.out).toMatch(/baseline .* is unavailable/);
    expect(existsSync(baselinePath)).toBe(false);

    const withFlag = await run(root, { updateBaseline: true });
    expect(withFlag.exitCode).toBe(0);
    expect(withFlag.baselineWritten).toBe(true);
    expect(readFileSync(baselinePath).equals(committed)).toBe(true);
  });

  it("--update-baseline replaces a baseline that claims more than was measured, when the floors pass", async () => {
    const b: BaselineFile = readJson(baselinePath);
    b.scans.haiku_strip.counts.house_ok = 360;
    writeFileSync(baselinePath, JSON.stringify(b));
    const plain = await run(root);
    expect(plain.exitCode).toBe(1);
    const updated = await run(root, { updateBaseline: true });
    expect(updated.exitCode).toBe(0);
    expect(readJson(baselinePath).scans.haiku_strip.counts.house_ok).toBe(357);
  });
});

describe("failures", () => {
  it("a network attempt exits non-zero naming the host, and the baseline stays byte-identical", async () => {
    const before = readFileSync(baselinePath);
    const r = await run(root, {
      updateBaseline: true,
      onGuardInstalled: async () => {
        await fetch("http://reader-harness-test.invalid/x").catch(() => undefined); // error swallowed on purpose
      },
    });
    expect(r.exitCode).toBe(1);
    expect(r.out).toContain("reader-harness-test.invalid");
    expect(r.baselineWritten).toBe(false);
    expect(readFileSync(baselinePath).equals(before)).toBe(true);
  });

  it("a raw socket attempt is blocked and named too", async () => {
    const r = await run(root, {
      onGuardInstalled: () => {
        try {
          net.connect(9, "203.0.113.7");
        } catch {
          // swallowed on purpose
        }
      },
    });
    expect(r.exitCode).toBe(1);
    expect(r.out).toContain("203.0.113.7");
  });

  it("a changed Answer_Key exits non-zero naming the key, before any page is scored", async () => {
    const key = path.join(root, "tests/fixtures/households_key.json");
    writeFileSync(key, readFileSync(key, "utf8") + "\n");
    const before = readFileSync(baselinePath);
    const r = await run(root, { updateBaseline: true });
    expect(r.exitCode).toBe(1);
    expect(r.out).toContain("tests/fixtures/households_key.json");
    expect(r.out).not.toContain("GATED");
    expect(existsSync(path.join(root, "tests/results/reader_eval"))).toBe(false);
    expect(readFileSync(baselinePath).equals(before)).toBe(true);
  });

  it("a missing recording file exits non-zero naming the ED and page", async () => {
    rmSync(path.join(root, "tests/baselines/pages_haiku_strip.json"));
    const r = await run(root);
    expect(r.exitCode).toBe(1);
    expect(r.out).toMatch(/ED 103-4373 page il_01/);
    expect(r.out).toContain("pages_haiku_strip.json");
    expect(r.out).not.toContain("GATED");
  });

  it("a recording that lacks one sheet exits non-zero naming that ED and page", async () => {
    const file = path.join(root, "tests/baselines/pages_sonnet_strip.json");
    const rec = readJson(file);
    delete rec.mi_05;
    writeFileSync(file, JSON.stringify(rec));
    const r = await run(root);
    expect(r.exitCode).toBe(1);
    expect(r.out).toMatch(/ED 85-254 page mi_05/);
  });

  it("a household sheet missing from a household recording is caught before scoring", async () => {
    const file = path.join(root, "tests/baselines/households_sonnet.json");
    const rec = readJson(file);
    delete rec.mi_04;
    writeFileSync(file, JSON.stringify(rec));
    const r = await run(root);
    expect(r.exitCode).toBe(1);
    expect(r.out).toMatch(/ED 85-254 page mi_04/);
  });

  it("a recording the adapter cannot convert names the ED and page", async () => {
    const file = path.join(root, "tests/baselines/pages_sonnet_strip.json");
    const rec = readJson(file);
    rec.il_02.entries[0].house_number = 1642; // wrong type
    writeFileSync(file, JSON.stringify(rec));
    const r = await run(root);
    expect(r.exitCode).toBe(1);
    expect(r.out).toMatch(/ED 103-4373 page il_02/);
  });

  it("a floor failure exits non-zero naming the measure and leaves the baseline byte-identical, even with --update-baseline", async () => {
    const file = path.join(root, "tests/baselines/pages_sonnet_strip.json");
    const rec = readJson(file);
    for (const page of Object.values<any>(rec)) for (const e of page.entries) e.house_number = "9999";
    writeFileSync(file, JSON.stringify(rec));
    const before = readFileSync(baselinePath);
    for (const updateBaseline of [false, true]) {
      const r = await run(root, { updateBaseline });
      expect(r.exitCode).toBe(1);
      expect(r.out).toMatch(/FAILED: house numbers \(Sonnet\) .* is below the floor 0\.99/);
      expect(r.baselineWritten).toBe(false);
      expect(readFileSync(baselinePath).equals(before)).toBe(true);
    }
  });

  it("a drop below the baseline that still clears the floor fails by exact fraction (356/367 vs 357/367, floor 0.97)", async () => {
    const b: BaselineFile = readJson(baselinePath);
    b.scans.haiku_strip.counts.house_ok = 358;
    writeFileSync(baselinePath, JSON.stringify(b));
    const before = readFileSync(baselinePath);
    const r = await run(root);
    expect(r.exitCode).toBe(1);
    expect(r.out).toMatch(/FAILED: house numbers \(Haiku\) 357\/367 .* fell below the baseline 358\/367/);
    expect(r.out).not.toMatch(/is below the floor/);
    expect(readFileSync(baselinePath).equals(before)).toBe(true);
  });

  it("a measure exactly equal to its baseline passes (equality passes)", async () => {
    const r = await run(root);
    expect(r.exitCode).toBe(0);
  });
});

describe("command line", () => {
  it("parses --update-baseline and --root, and rejects anything else (there is no --paid mode)", () => {
    expect(parseArgs([])).toEqual({ updateBaseline: false });
    expect(parseArgs(["--update-baseline", "--root", "x"])).toEqual({ updateBaseline: true, root: "x" });
    expect(typeof parseArgs(["--paid"])).toBe("string");
    expect(typeof parseArgs(["--root"])).toBe("string");
  });

  it("finishes within 30 s as a real process, exits 0 and leaves the baseline byte-identical", () => {
    const before = readFileSync(baselinePath);
    const started = Date.now();
    const p = spawnSync(path.join(APP, "node_modules/.bin/tsx"), ["scripts/eval-reader.ts", "--root", root], {
      cwd: APP,
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, ANTHROPIC_API_KEY: "" },
    });
    const elapsed = Date.now() - started;
    expect(p.status).toBe(0);
    expect(p.stdout).toContain("RESULT: PASS");
    expect(elapsed).toBeLessThan(30_000);
    expect(readFileSync(baselinePath).equals(before)).toBe(true);
  }, 60_000);

  it("exits non-zero as a real process when an Answer_Key changed", () => {
    const key = path.join(root, "tests/fixtures/house_numbers_key.json");
    writeFileSync(key, readFileSync(key, "utf8") + " ");
    const p = spawnSync(path.join(APP, "node_modules/.bin/tsx"), ["scripts/eval-reader.ts", "--root", root], {
      cwd: APP,
      encoding: "utf8",
      timeout: 60_000,
    });
    expect(p.status).toBe(1);
    expect(p.stdout).toContain("tests/fixtures/house_numbers_key.json");
  }, 60_000);
});
