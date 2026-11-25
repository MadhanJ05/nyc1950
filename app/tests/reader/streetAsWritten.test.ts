// The old Line_Match street field held the Effective_Street, which Requirement 21.7 forbids showing as if it had been
// written. It was replaced by `written_streets`, `street_basis` and `street_snapped_to` (design D26) and must not come back.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const appRoot = path.resolve(__dirname, "..", "..");
const REMOVED = ["street", "as", "written"].join("_"); // spelled in parts so that this file does not contain the name

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === "node_modules" || name === ".next" ? [] : filesUnder(full);
    return /\.(ts|tsx|js|jsx|mjs|json|md|css)$/.test(name) ? [full] : [];
  });
}

describe("removed Line_Match street field", () => {
  it("is named nowhere in app/src or app/tests", () => {
    const hits = [...filesUnder(path.join(appRoot, "src")), ...filesUnder(path.join(appRoot, "tests"))].filter((f) =>
      readFileSync(f, "utf8").includes(REMOVED),
    );
    expect(hits.map((f) => path.relative(appRoot, f))).toEqual([]);
  });
});
