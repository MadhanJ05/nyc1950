import type { NextConfig } from "next";

// Static data copied into app/data/ by scripts/copy-data.mjs (the `prebuild` step). A route bundle ships only
// the files traced into it, so every route that reads `<cwd>/data/...` at runtime must list its files here.
// The reader routes read page_index.json, aliases.json and suppressions.json; without this the production
// reader would answer 503 `reader_unavailable` on every request.
// Street_Snap (task 27.4) also reads the Street_Name_List and the two outline files (the sides of each ED), but only
// in the scan and read routes, which interpret pages. The other routes do not need them.
const RESOLVER_DATA = ["./data/**"];
const READER_DATA = ["./data/page_index.json", "./data/aliases.json", "./data/suppressions.json"];
const READER_STREET_DATA = [...READER_DATA, "./data/manhattan.geojson", "./data/boston.geojson", "./data/street_names.json"];

const nextConfig: NextConfig = {
  outputFileTracingIncludes: {
    "/api/resolve": RESOLVER_DATA,
    "/api/reader/lookup": READER_DATA,
    "/api/reader/scan": READER_STREET_DATA,
    "/api/reader/read": READER_STREET_DATA,
    "/api/reader/line/[ed]/[file]/[line]": READER_DATA,
    "/api/reader/header/[ed]/[file]": READER_DATA,
  },
};

export default nextConfig;
