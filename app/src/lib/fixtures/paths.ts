// Fixture_Data locations, apart from `bind.ts` so that code that must not reach the model client (the MCP server) can
// read them. `bind.ts` re-exports these names unchanged.

/** The Household_Fixture and the Header_Fixture of ED 31-533 sheet 7, relative to the app directory. */
export const HOUSEHOLD_FILE = ["tests", "fixtures", "ui", "household_31-533_7.json"] as const;
export const HEADER_FILE = ["tests", "fixtures", "ui", "header_31-533_7.json"] as const;
/** The Fixture_Geometry_Snapshot: the Page_Geometry `computeGeometry` gives for sheet 7 (nyc-map Req 6.1). */
export const GEOMETRY_FILE = ["tests", "fixtures", "ui", "geometry_31-533_7.json"] as const;

/** The page the Household_Fixture and the Header_Fixture belong to: ED 31-533 sheet 7. */
export const FIXTURE_PAGE = { ed: "31-533", file: "43290879-New_York-009353-0008.jpg" } as const;
