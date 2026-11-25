// The answer and state screens are loaded only when reached (nyc-map task 1.11, Req 5.1): no module on the Record_Page
// or Home path imports them statically, and each screen carries one stable code marker (a `data-screen` literal) that
// the Budget_Check can look for in the built chunks (Req 5.2). Source-level checks only; no build, no network.
//
// Validates: Requirements 5.1, 5.2.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without type declarations
import { LAZY_SCREEN_MARKERS, screensIn } from "../../scripts/budget-check.mjs";

const SRC = join(__dirname, "..", "..", "src");
const read = (rel: string): string => readFileSync(join(SRC, rel), "utf8");

type Marker = { component: string; source: string; marker: string };

/** The screens of task 1.11 and their markers, from the Budget_Check's own list (one place). */
const MARKERS: Record<string, string[]> = {};
for (const m of LAZY_SCREEN_MARKERS as Marker[]) {
  (MARKERS[m.source.replace(/^src\//, "")] ??= []).push(m.marker);
}

const sources = (dir: string): string[] =>
  readdirSync(join(SRC, dir), { recursive: true, encoding: "utf8" })
    .filter((f) => /\.(ts|tsx)$/.test(f))
    .map((f) => join(dir, f));

describe("lazy answer and state screens", () => {
  it("the Budget_Check list covers the eight screens of task 1.11, each marker a quoted literal", () => {
    expect((LAZY_SCREEN_MARKERS as Marker[]).map((m) => m.marker)).toEqual([
      '"not-found-answer"', '"partial-answer"', '"not-placed-screen"', '"not-covered-screen"',
      '"offline-demo-screen"', '"service-state"', '"reading-screen"', '"page-viewer"',
    ]);
  });

  it("matches the quoted marker only, not the unrelated data-service-state attribute", () => {
    expect(screensIn('x={"data-service-state":""}')).toEqual([]);
    expect(screensIn('{"data-screen":"service-state"}').map((m: Marker) => m.component)).toEqual(["Service_State"]);
  });
  it("each marker appears in its own screen module and in no other source file", () => {
    const all = [...sources("components"), ...sources("lib"), ...sources("app")];
    for (const [owner, markers] of Object.entries(MARKERS)) {
      for (const m of markers) {
        const hits = all.filter((f) => read(f).includes(m)).map((f) => f.split("\\").join("/"));
        expect(hits, m).toEqual([owner]);
      }
    }
  });

  it("no module imports a screen statically; only import() and type imports remain", () => {
    const screens = /from\s+"(@\/components\/(answer\/AnswerFrame|NotPlaced\/NotPlaced|NotCovered\/NotCovered|FixtureMiss\/FixtureMiss|ServiceState\/ServiceState|ReadingScreen\/ReadingScreen|PageViewer\/PageViewer)|\.\/PageViewer)"/;
    for (const f of [...sources("components"), ...sources("app")]) {
      for (const line of read(f).split("\n")) {
        if (!screens.test(line) || /^\s*import\s+type\b/.test(line)) continue;
        expect.fail(`${f} imports a lazy screen statically: ${line.trim()}`);
      }
    }
  });
});
