import type { NextConfig } from "next";

// Static data copied into app/data/ by scripts/copy-data.mjs (the `prebuild` step). A route bundle ships only
// the files traced into it, so every route that reads `<cwd>/data/...` at runtime must list its files here.
// The reader routes read page_index.json, aliases.json and suppressions.json; without this the production
// reader would answer 503 `reader_unavailable` on every request.
// Street_Snap (task 27.4) also reads the Street_Name_List and the two outline files (the sides of each ED), but only
// in the scan and read routes, which interpret pages. The other routes do not need them.
const RESOLVER_DATA = ["./data/**"];
const READER_DATA = ["./data/page_index.json", "./data/aliases.json", "./data/suppressions.json"];
// The Exhibition_Pages (revalidated hourly): the page text, Content_Flags, Showcase_EDs, outlines (Sides) and the reader's
// Page_Index, Alias_Table and Street_Name_List for the Street_Index. Home reads the text at build time only.
const EXHIBITION_DATA = [
  "./data/erased-neighborhoods.md",
  "./data/content_flags.json",
  "./data/showcases.json",
  "./data/manhattan.geojson",
  "./data/boston.geojson",
  "./data/page_index.json",
  "./data/aliases.json",
  "./data/street_names.json",
];
const VERSION_DATA = ["./data/suppressions.json"];
const READER_STREET_DATA = [...READER_DATA, "./data/manhattan.geojson", "./data/boston.geojson", "./data/street_names.json"];

// Static data files of the Web_App (experience design, "Caching headers"). Hashed names never change, so they are
// immutable; the two small pointer files (current.json for the Suggestion_Index) are re-read every 5 minutes.
const IMMUTABLE = "public, max-age=31536000, immutable";
const POINTER = "public, max-age=300";

const nextConfig: NextConfig = {
  async headers() {
    return [
      { source: "/suggest/:file(index\\..+\\.json)", headers: [{ key: "Cache-Control", value: IMMUTABLE }] },
      { source: "/suggest/current.json", headers: [{ key: "Cache-Control", value: POINTER }] },
      // Map_Tiles (<ed>.<sha8>.json) are immutable; the manifest that names them is re-read every 5 minutes.
      { source: "/map/:file([0-9A-Za-z-]+\\.[0-9a-f]+\\.json)", headers: [{ key: "Cache-Control", value: IMMUTABLE }] },
      { source: "/map/manifest.json", headers: [{ key: "Cache-Control", value: POINTER }] },
      // The Map_Engine worker copy (scripts/copy-data.mjs): its name carries the exact maplibre-gl version.
      { source: "/map-engine/:file(maplibre-gl-worker-[0-9]+\\.[0-9]+\\.[0-9]+\\.js)", headers: [{ key: "Cache-Control", value: IMMUTABLE }] },
      // Map_Data (<set>.<sha8>.json, pipeline/map_data.py) and Map_Glyphs (<stack>.<sha8>/0-255.pbf): content-hashed,
      // immutable (nyc-map Req 39.5). Their names live in src/lib/map/dataManifest.json, bundled, so no pointer file.
      { source: "/map-data/:file([a-z_-]+\\.[0-9a-f]{8}\\.json)", headers: [{ key: "Cache-Control", value: IMMUTABLE }] },
      { source: "/map-glyphs/:stack([a-z0-9-]+\\.[0-9a-f]{8})/:range(0-255\\.pbf)", headers: [{ key: "Cache-Control", value: IMMUTABLE }] },
    ];
  },
  outputFileTracingIncludes: {
    "/api/resolve": RESOLVER_DATA,
    "/api/reader/lookup": READER_DATA,
    "/api/reader/scan": READER_STREET_DATA,
    "/api/reader/read": READER_STREET_DATA,
    "/api/reader/line/*/*/*": READER_DATA,
    "/api/reader/header/*/*": READER_DATA,
    // The Strip and Page_Image routes: Page_Index and Suppression_List (the page to fetch, the lines to mask), and
    // suppressions.json again for `assetVersions()`, which stamps the image URLs.
    "/api/reader/strip/*/*": READER_DATA,
    "/api/reader/page/*/*": READER_DATA,
    // The Lot_Route (nyc-map task 2.14): the Lot_Index and the Alias_Table for `lotMatch`.
    "/api/lot": ["./data/lot_index.json", "./data/aliases.json"],
    // The Tile_Proxy (nyc-map task 6A.2): the Colour_Mask_Data it rasterises into Class_Masks. Server only.
    "/api/tiles/*/*/*/*": ["./data/colour_masks.json"],
    // The Photo_Route (nyc-map task 23.1): the Lot_Index, so only a real lot's photo is looked up, and the Landmark_Set
    // server copy for the Landmark_Photo lots (task 28).
    "/api/photo": ["./data/lot_index.json", "./data/landmarks.json"],
    // The Block_Route (nyc-map task 30.3): the Lot_Index and Landmark_Set for admission check.
    "/api/block": ["./data/lot_index.json", "./data/landmarks.json"],
    // The Here_Route (nyc-map task 2.16): the Lot_Index for the Reverse_Grid, and both outline files, which the
    // resolver dataset loads together (only Manhattan's are queried). Task 9.3 adds the Map_Data server copies.
    "/api/here": [
      "./data/lot_index.json",
      "./data/manhattan.geojson",
      "./data/boston.geojson",
      "./data/vanished_streets.json",
      "./data/rename_extents.json",
      "./data/landmarks.json",
      "./data/nyc_boroughs.json",
    ],
    // The Record_Page calls `assetVersions()` (it reads suppressions.json for the `s` version of image URLs). Home is
    // prerendered, so it needs no entry. Keys are picomatch globs: a literal `[ed]` is a character class there and never
    // matches the route `/api/.../[ed]/...`, so dynamic segments are written `*`.
    // The Manhattan Map_Record also reads the Lot_Index and Alias_Table for its Post_1950_Notice (nyc-map Req 20.9).
    "/record/*/*": [...VERSION_DATA, "./data/lot_index.json", "./data/aliases.json"],
    "/erased/*": EXHIBITION_DATA,
    // The Share_Card route: the resolver's data (geocode cache, outlines), the reader's data and the Display_Font.
    "/record/*/*/opengraph-image": [...RESOLVER_DATA, "./src/assets/fonts/InstrumentSerif-Regular.ttf"],
  },
};

export default nextConfig;
