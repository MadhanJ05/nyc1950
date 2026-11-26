// No committed file holds a NYC_API_KEY value (nyc-map task 3.14, Req 10.10).
//
// Offline: `git ls-files` lists the tracked files plus the untracked ones .gitignore does not hide (the files about to
// be committed). Every text file among them is searched for `NYC_API_KEY` `=` followed by a value. Allowed values:
// empty, a comment, a shell or template reference (`$...`) and the obvious fake `fake-nyc-key-DO-NOT-USE`.
// `.env` files other than `.env.example` are never read: the test only checks, by path, that none is tracked.
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_DIR = path.resolve(fileURLToPath(new URL("../../../", import.meta.url)));
const FAKE = "fake-nyc-key-DO-NOT-USE";
const ASSIGN = /NYC_API_KEY\s*=\s*["']?([^\s"'`#;),]*)/g;
const MAX_BYTES = 5 * 1024 * 1024;

/** The offending values of one text, as line numbers (the value itself is never returned). */
export function keyValueLines(text: string): number[] {
  const lines: number[] = [];
  text.split("\n").forEach((line, i) => {
    for (const m of line.matchAll(ASSIGN)) {
      const value = m[1];
      if (value === "" || value === FAKE || value.startsWith("$")) continue;
      lines.push(i + 1);
    }
  });
  return lines;
}

function isPrivateEnvFile(rel: string): boolean {
  const base = path.basename(rel);
  return /^\.env(\..+)?$/.test(base) && base !== ".env.example";
}

function candidateFiles(): string[] {
  const r = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: REPO_DIR,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  expect(r.status).toBe(0);
  return [...new Set(r.stdout.split("\0").filter(Boolean))];
}

describe("keyValueLines", () => {
  it("allows empty, commented, referenced and fake values; flags a real-looking one", () => {
    // Built from parts, so that this file itself holds no assignment for the scan below to find.
    const K = ["NYC", "API", "KEY"].join("_");
    expect(keyValueLines(`${K}=\n# ${K}= # server only`)).toEqual([]);
    expect(keyValueLines(`env ${K}="$KEY" x && ${K}=\${KEY}`)).toEqual([]);
    expect(keyValueLines(`${K}=${FAKE} next build`)).toEqual([]);
    expect(keyValueLines(`\`${K}=\` with a comment`)).toEqual([]);
    expect(keyValueLines(`a\n${K} = 'abc123def456'\n${K}=0f9e8d`)).toEqual([2, 3]);
  });
});

describe("committed files", () => {
  it("track no private .env file", () => {
    expect(candidateFiles().filter(isPrivateEnvFile)).toEqual([]);
  });

  it("hold no NYC_API_KEY value", () => {
    const offenders: string[] = [];
    let scanned = 0;
    for (const rel of candidateFiles()) {
      if (isPrivateEnvFile(rel)) continue;
      const file = path.join(REPO_DIR, rel);
      let size: number;
      try {
        const st = statSync(file);
        if (!st.isFile()) continue;
        size = st.size;
      } catch {
        continue; // deleted in the work tree
      }
      if (size > MAX_BYTES) continue;
      const bytes = readFileSync(file);
      if (bytes.subarray(0, 8000).includes(0)) continue; // binary
      scanned += 1;
      for (const line of keyValueLines(bytes.toString("utf8"))) offenders.push(`${rel}:${line}`);
    }
    expect(scanned).toBeGreaterThan(50);
    expect(offenders).toEqual([]);
  });

  it(".env.example names NYC_API_KEY empty, with a comment", () => {
    const lines = readFileSync(path.join(REPO_DIR, ".env.example"), "utf8").split("\n");
    const i = lines.findIndex((l) => /^NYC_API_KEY[=]/.test(l));
    expect(i).toBeGreaterThan(0);
    expect(lines[i]).toBe("NYC_API_KEY=");
    expect(lines[i - 1].startsWith("#")).toBe(true);
  });
});
