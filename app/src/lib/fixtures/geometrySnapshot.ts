// The Fixture_Geometry_Snapshot of ED 31-533 sheet 7 (nyc-map Req 6.1, design R6): the Page_Geometry that
// `computeGeometry` returns for the Fixture_Page_Image, written by `npm --prefix app run geometry:snapshot` and read by
// the Fixture_Mode seeding (`bind.ts`, `mcp/fixtureSeed.ts`) instead of decoding the image at every start.
//
// File shape: { ed, file, geometry: { v, version, source, bands } }. Model-free and image-free, so the MCP server can
// import it. A snapshot of another page, of another Geometry_Version or of a non-canonical geometry is rejected.
import { isCanonicalGeometry } from "../reader/cache";
import type { PageGeometry } from "../reader/types";
import { FIXTURE_PAGE } from "./paths";

export interface FixtureGeometrySnapshot {
  ed: string;
  file: string;
  geometry: PageGeometry;
}

/** The text of the snapshot file for `geometry` (2-space JSON and a final newline). */
export function fixtureGeometryText(geometry: PageGeometry): string {
  const doc: FixtureGeometrySnapshot = {
    ed: FIXTURE_PAGE.ed,
    file: FIXTURE_PAGE.file,
    geometry: { v: 1, version: geometry.version, source: geometry.source, bands: geometry.bands.map((b) => ({ left: b.left, top: b.top, right: b.right, bottom: b.bottom })) },
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}

/** The Page_Geometry held by the snapshot text. Throws when the text is not a valid snapshot of the fixture page. */
export function parseFixtureGeometry(text: string): PageGeometry {
  const doc = JSON.parse(text) as Partial<FixtureGeometrySnapshot> | null;
  if (doc === null || typeof doc !== "object" || doc.ed !== FIXTURE_PAGE.ed || doc.file !== FIXTURE_PAGE.file) {
    throw new Error("fixture geometry snapshot is not of ED 31-533 sheet 7");
  }
  const geometry = isCanonicalGeometry({ kind: "geometry", ...(doc.geometry ?? {}) });
  if (geometry === null || geometry.source !== "detected") {
    throw new Error("fixture geometry snapshot is stale or malformed: run `npm --prefix app run geometry:snapshot`");
  }
  return geometry;
}
