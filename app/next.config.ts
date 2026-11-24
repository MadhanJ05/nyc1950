import type { NextConfig } from "next";

// Static data copied into app/data/ by scripts/copy-data.mjs (the `prebuild` step). A route bundle ships only
// the files traced into it, so every route that reads `<cwd>/data/...` at runtime must list its files here.
// The reader routes read page_index.json, aliases.json and suppressions.json; without this the production
// reader would answer 503 `reader_unavailable` on every request.
const RESOLVER_DATA = ["./data/**"];
const READER_DATA = ["./data/page_index.json", "./data/aliases.json", "./data/suppressions.json"];

const nextConfig: NextConfig = {
  outputFileTracingIncludes: {
    "/api/resolve": RESOLVER_DATA,
    "/api/reader/lookup": READER_DATA,
    "/api/reader/scan": READER_DATA,
    "/api/reader/read": READER_DATA,
    "/api/reader/line/[ed]/[file]/[line]": READER_DATA,
    "/api/reader/header/[ed]/[file]": READER_DATA,
  },
};

export default nextConfig;
