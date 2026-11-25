// The Fixture_Geometry_Snapshot stays equal to what `computeGeometry` gives for the Fixture_Page_Image (nyc-map
// task 1.14). Fixture_Mode seeds from the snapshot instead of decoding the image, so this test is what catches a
// geometry change that was not followed by `npm --prefix app run geometry:snapshot`. Offline: one `sharp` decode.
//
// Validates: Requirements 6.2.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { fixtureGeometry } from "../../src/lib/fixtures/bind";
import { fixtureGeometryText, parseFixtureGeometry } from "../../src/lib/fixtures/geometrySnapshot";
import { FIXTURE_PAGE, GEOMETRY_FILE } from "../../src/lib/fixtures/paths";
import { decodeGray } from "../../src/lib/reader/decodeGray";
import { computeGeometry } from "../../src/lib/reader/lineGeometry";
import type { PageGeometry } from "../../src/lib/reader/types";

const APP = join(__dirname, "..", "..");
const IMAGE_PATH = join(APP, "tests", "fixtures", "ui", "pages", FIXTURE_PAGE.file);
const SNAPSHOT_PATH = join(APP, ...GEOMETRY_FILE);
const RERUN = `The Fixture_Geometry_Snapshot ${GEOMETRY_FILE.join("/")} is out of date: rerun \`npm --prefix app run geometry:snapshot\` and commit the result.`;

describe("Fixture_Geometry_Snapshot of ED 31-533 sheet 7", () => {
  let fresh: PageGeometry;
  let committed: string;

  beforeAll(async () => {
    // Decoded as the route and the old bind.ts did: decodeGray, then computeGeometry. The only decode in this file.
    fresh = computeGeometry(await decodeGray(readFileSync(IMAGE_PATH))).geometry;
    committed = readFileSync(SNAPSHOT_PATH, "utf8");
  });

  it("is byte for byte the text the snapshot script would write", () => {
    expect(committed === fixtureGeometryText(fresh), RERUN).toBe(true);
  });

  it("parses to the computed Page_Geometry, which is what Fixture_Mode serves", async () => {
    let parsed: PageGeometry;
    try {
      parsed = parseFixtureGeometry(committed);
    } catch (e) {
      throw new Error(`${RERUN} (${(e as Error).message})`);
    }
    expect(parsed, RERUN).toEqual(fresh);
    expect(await fixtureGeometry("main"), RERUN).toEqual(fresh);
  });
});
