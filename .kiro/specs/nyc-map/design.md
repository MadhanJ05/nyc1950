# Design Document: nyc-map

## Overview

`nyc-map` turns the Manhattan side of the Web_App into **1950 New York**: a full-screen aerial map in the style of a premium map app, with a dark side panel (desktop) or bottom sheet (mobile) that holds the census record. It is built on the `experience` spec as it stands after group 12 (commit `d969262`) and reuses its reader, resolver, record and answer components unchanged inside the Panel. It adds four things that did not exist before, plus the six carry-over fixes from experience group 12.

The feature is deliberately additive at the server boundary. The resolver, the reader and every existing `/api/*` route keep their contracts. The one reader change is behavioural and small (Requirement 2, the `also_on` rule). The new server code is:

- one tile route (`/api/tiles/{layer}/{z}/{x}/{y}`) that adds the NYC key server-side, tones each tile once with `sharp`, and lets the CDN cache it forever;
- one lot route (`/api/lot?house=&street=`) that reads a committed year-built index;
- a Server_Rendered_Record extension that reads the Lot_Index so a Direct_Load shows the Post_1950_Notice with no client request.

Everything else is client UI behind a lazily imported map island, two offline build scripts (the Lot_Index_Builder and the Hero_Builder), one coordinator-run recorder (the Tile_Recorder), and test tooling.

### What this design decided (and why)

| Decision | Choice | Why |
|---|---|---|
| Map engine | MapLibre GL JS `6.18.0`, pinned exact, dynamic-imported | Open source, no account, no paid service (Req 7.1). Pinned exact per `tech.md`; `6.18.0` is the newest release at least two weeks old (6.19.0 was 8 days old; 5.x is superseded). Code is written against the 6.18.0 typings in `node_modules`, not against 5.x. If 6.18.0 exceeds the 300 KB Map_Chunk_Budget (Req 29.7) or blocks a required feature, the executing task falls back to `5.24.1` and reports why. |
| Map labels with no remote glyphs | **HTML/DOM overlays**, not MapLibre symbol layers | A MapLibre symbol layer fetches glyph PBFs from a `glyphs` URL. By drawing every label (District_Label, Pin_Tag, Map_Street_Label, Layer_Tag, Map_Notice) as absolutely-positioned DOM in the self-hosted Data_Font, projected with `map.project()`, the style needs no `glyphs` and no `sprite`, so the Map_App requests no font, sprite or style file from any host (Req 7.3). The style's only layers are raster (tiles) and GeoJSON line/fill (outlines, pin halo, vanished segment). |
| Then-and-now slider | **Two synced MapLibre instances**, the top (Then) clipped by `clip-path: inset(0 (100−p)% 0 0)` | The only technique that gives a hard, seamless vertical split of two different rasters with pixel-exact ground alignment, is keyboard/touch operable, and needs no plugin or remote asset. Costs two WebGL contexts; Manhattan raster is light and both contexts share the same overlay DOM. Alternatives rejected below. |
| Tile caching | Tone once, serve `Cache-Control: public, max-age=31536000, s-maxage=31536000, immutable` plus `CDN-Cache-Control: public, max-age=31536000, immutable`, keyed by a `v=<Tone_Version>`; Vercel CDN serves repeats; Fallback_Tiles cached 60 s–24 h by failure kind, with the same lifetime in `s-maxage` and `CDN-Cache-Control` | A toned tile is a pure function of (layer, z, x, y, Tone_Map), so it is safe to cache forever; the `v` param busts the cache when the Tone_Map changes. On Vercel a function response is cached at the CDN only when `s-maxage` or `CDN-Cache-Control` is present; `max-age` alone reaches only the browser. Repeat lookups cost $0 (owner rule). |
| First paint | A committed, pre-toned 1951 **Hero_Image** painted before the Map_Chunk loads | First paint never waits for MapLibre; Home LCP is a ≤ 70 KB photograph, not the engine (Req 14.1, 29.1–29.3). |
| Year built | A committed, deterministic **Lot_Index** from PLUTO 26v3, read only on the server | Honest "this building went up after the census" without shipping 11 MB of PLUTO to the browser (Req 19, 20). |
| Post-1950 fixture address | **331 E 6th St** (PLUTO lot `1004480040`, `yearbuilt` 2012), not 92 E 7th St | Point-in-polygon on the committed `manhattan.geojson` places 92 E 7th St in ED 31-549/31-551, which has **no recording**; 331 E 6th St genuinely resolves to the recorded ED 31-533 and E 6th is a Side of it, so a Fixture_Mode resolve to 31-533 is truthful. This follows A8/Q14's own fallback ("the design picks the nearest PLUTO lot built after 1950 on a recorded district's streets"). See Open questions Q14. The Lot_Index check of Req 19.10 still keeps 92 E 7th St → 2009. |

### Coordinator decisions (formerly open points)

1. **Steering vs. the mock (A1, Q1). Decided.** `design-system.md` and `tech.md` now describe the map pages (commit 1b12431). On the Map_App pages the mock wins: a toned tile map behind a dark record panel. The Boston Record_Page keeps the paper Record_Surface and the custom-SVG Then_And_Now_Map.
2. **Post-1950 fixture address (Q14). Decided.** The `post_1950` Fixture_Scenario uses 331 E 6th St, because 92 E 7th St does not resolve to a recorded district (finding above). The richer "built in 2009, here are the neighbours" demo at 92 E 7th St would need a paid recording of ED 31-549/31-551; that is out of scope.
3. **Name order (A2, Q2). Decided.** `Surname, Given` ("Prostak, John"), as in experience Req 8.5 and the ink beside the name, although the mock renders "John Prostak".

### Assumptions carried from the requirements

A3 (four rows then a disclosure), A4 (lazy-load timing differs between Map_Home and Map_Record), A5 (Lot_Index matches by address only), A6 (a year at or before 1950 divisible by 5 is approximate; later years are exact), A7 (Boston kept, unfeatured), A9 (Washington St multi-place left as is), A10 (north-up, no rotation, no pitch). All are reflected below.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    Shell[MapShell server component] --> Panel[Panel / BottomSheet]
    Shell --> Island[MapIsland dynamic import]
    Panel --> SA[SearchApp reused]
    SA --> Orc[Lookup_Orchestrator reused]
    Orc -->|POST| RES[/api/resolve/]
    Orc -->|POST| RDR[/api/reader/lookup, scan, read/]
    Panel -->|GET| LOT[/api/lot/]
    Island -->|GET tiles| TP[/api/tiles/layer/z/x/y/]
    Island -->|GET| OV[(own-origin GeoJSON: outlines, pin, labels)]
  end
  subgraph Server[Next.js route handlers, Node runtime]
    TP --> Tone[lib/tiles/tone.ts sharp]
    TP --> Up[(NYC GeoServer TMS)]
    TP -. READER_FIXTURES=1 .-> Fix[(app/tests/fixtures/map-tiles)]
    LOT --> LI[(data/lot_index.json)]
    SSR[record/.../page.tsx] --> LI
    SSR --> CR[cachedRecord reused]
  end
  Tone --> CDN[(Vercel CDN immutable)]
```

The Map_App is three screens that share one shell:

- **Map_Home** at `/` — Map_View at the Home_Camera + Panel with the Home_Card. Replaces the reading-room Home.
- **Map_Record** at `/record/manhattan/<slug>` — Map_View at the record's Landing_Camera + Record_Panel.
- **Map_Exhibition** at `/erased/san-juan-hill` — Map_View framed on San Juan Hill + the Exhibition_Text and Street_Index in the Panel.

Boston Record_URLs and `/erased/west-end` keep their experience-spec layout and are never linked from the Map_App.

### The SSR panel + hydrated map split

The Panel is the product; the map is a picture of it (Req 27). So the Panel is always server-rendered and hydrated first, and the Map_Engine is a separate chunk that attaches afterward:

1. The route's server component renders the **MapShell** (brand line, `Map_Search_Field` markup, Panel content) and, for a Map_Record, the full Record_Panel via the reused `cachedRecord` path plus the Lot_Index read (Req 20.9, 23.1). This is the accessible truth and the Largest Contentful Paint element.
2. **MapBackdrop** paints immediately: the Hero_Image on Map_Home, or the `--ink` ground with film grain on a Map_Record and the Map_Exhibition (Req 14.1). It reserves the full viewport, so CLS stays 0.
3. **MapIsland** is a `next/dynamic` client component (`ssr: false`) that imports MapLibre and the Web_App's map code (the Map_Chunk). It mounts into the backdrop region and cross-fades the live map in when the first frame with the Then_Layer tiles is ready (Req 14.2).
4. The MapIsland and the Panel talk through one client store, **`MapController`** (a small observable, not React context across the island boundary), which carries the camera target, the overlays (districts, pin, labels), the Then_Layer, the Divider position and the Sheet_State. The Panel's `SearchApp` writes the camera/overlay intent as the Search progresses; the MapIsland reads it and drives MapLibre. The map never drives the answer (Req 17.12, 22.7).

```mermaid
stateDiagram-v2
  [*] --> backdrop: SSR panel + Hero/ink
  backdrop --> idleHome: Map_Home, waiting for Map_Intent
  backdrop --> loadingRecord: Map_Record, after panel LCP
  idleHome --> live: Map_Intent -> import Map_Chunk -> first frame
  loadingRecord --> live: import Map_Chunk -> first frame (no Flight)
  live --> flying: Search resolves with a position
  flying --> landed: camera at Landing_Camera -> overlays, pin
  live --> webglFail: no WebGL / chunk error -> keep backdrop + Map_Notice
```

### When the Map_Chunk loads (A4, Req 29.5)

- **Map_Home:** on the first **Map_Intent** only (pointer/wheel/touch over the map, focus/input in the search field, any key press, or a Search submit). An untouched Home never parses MapLibre, so its Lighthouse blocking-time window stays clean and the score holds at 100-target/98-floor.
- **Map_Record and Map_Exhibition:** after the Panel's Largest Contentful Paint has rendered (a `requestIdleCallback` fallback to a `load`+raf tick), without waiting for a Map_Intent, because the visitor came to see the place.

### Carry-over group (Requirements 1–6), done first

The first task group lands the six experience group-12 fixes before any map code, so the Record_Page gains its headroom and the regression check gains its margin first. These touch `components/answer/*`, `lib/reader/nearby.ts` and `searchReport.ts`, `lib/ui/ledger.ts`, the Record_Page code-splitting, and the Fixture_Mode geometry seeding. They are designed concretely in Components §9.

### Implementation groups

| # | Group | Delivers | Visible check |
|---|---|---|---|
| 1 | Carry-over (R1–R6) | Line_Accounting, `also_on` fix, partial answer de-dup, calm ledger, Record_Page lazy answer chunks, fixtureSeed via snapshot | Record Lighthouse ≥ 96 before the map; regression ≤ 42 s |
| 2 | Tile proxy + toning (R7–R11) | `/api/tiles`, `lib/tiles/*`, Fixture_Tile_Set, Tile_Recorder, Hero_Builder | A toned 1951 tile; Fixture_Mode serves committed tiles with no network |
| 3 | Year-built index (R19, R32) | `data/fetch_data.sh` PLUTO fetch, Lot_Index_Builder, `/api/lot`, `get_year_built` MCP tool | `/api/lot?house=74&street=E 7th St` → 1897; `92` → 2009 |
| 4 | Map shell + Home (R12–R16, R27–R29) | MapShell, MapBackdrop, MapIsland, Panel, Map_Search_Field, overlays, Hero_Image, a11y, perf budgets | Map_Home paints the hero, then the live toned 1951 map; suggestions Manhattan-only |
| 5 | Search on the map + record panel (R17, R18, R20, R23, R30) | Flight, Landing_Camera, Record_Panel in the Panel, Post_1950_Notice, Direct_Load, privacy | Search 74 E 7th St → flight → "Ten people lived at 74 East 7th Street." |
| 6 | Then-and-now + year switch (R21, R22, R28) | Compare_Slider (two synced maps), Year_Switch, reduced motion | Drag the divider; switch 1924/1951/today |
| 7 | San Juan Hill + mobile + Boston (R24, R25, R26, R31) | Map_Exhibition, Bottom_Sheet, Attribution_Line, credits | San Juan Hill over Lincoln Center; bottom sheet at 390 px |
| 8 | Tests + checkpoints (R33–R36) | Component/property tests, E2E_Suite, Screenshot_Set, experience amendments | `scripts/e2e.sh` green at both Viewports |

## Components and Interfaces

### File layout (new or changed)

```
app/
  src/app/
    page.tsx                               CHANGED: Map_Home (server) -> <MapShell screen="home">
    record/[city]/[slug]/page.tsx          CHANGED: Manhattan -> <MapShell screen="record">; Boston unchanged
    erased/[hood]/page.tsx                 CHANGED: san-juan-hill -> <MapShell screen="exhibition">; west-end unchanged
    api/tiles/[layer]/[z]/[x]/[y]/route.ts NEW: Tile_Proxy (Node runtime)
    api/lot/route.ts                       NEW: Lot_Route (Node runtime)
  src/components/map/
    MapShell.tsx                 server component: Panel + MapBackdrop + MapIsland mount point
    MapBackdrop.tsx              Hero_Image <picture> or --ink ground + <Grain>; reserves the viewport
    MapIsland.tsx                "use client", dynamic target: owns the two MapLibre instances
    Panel.tsx / Panel.module.css desktop 424px column; delegates to BottomSheet below 900px
    BottomSheet.tsx              peek/half/full snap, drag, keyboard, transform-only
    MapSearchField.tsx           Suggestion_Combobox wrapper, Manhattan-only
    HomeCard.tsx                 h1, lede, Try_Chip, San Juan Hill door, How_It_Works link
    RecordPanel.tsx              Panel_Eyebrow, Summary_Heading, Post_1950_Notice, households, foot
    PersonDisclosure.tsx         "Show the other N on this sheet"
    overlays/DistrictOverlay (GeoJSON) and Dom labels (DistrictLabel, PinTag, StreetLabel)
    CompareSlider.tsx            ARIA slider handle + Divider + Layer_Tags
    YearSwitch.tsx               radiogroup 1924/1951/today
    MapNotice.tsx, AttributionLine.tsx, ZoomButtons.tsx
  src/lib/map/
    style.ts                     builds the MapLibre StyleSpecification (no glyphs, no sprite)
    controller.ts                MapController observable (camera, overlays, layer, divider, sheet)
    camera.ts                    Landing_Camera + Home_Camera math (pure)
    bounds.ts                    Manhattan_Tile_Bounds constants + recompute (pure)
    labels.ts                    DOM label placement over the live map (reuses collision ideas)
    intent.ts                    Map_Intent detection
  src/lib/tiles/
    validate.ts                  URL grammar + allowlist + bounds (pure)
    tms.ts                       XYZ -> TMS y and upstream URL (pure)
    tone.ts                      Tone_Map, Duotone, Muted_Tone, Tone_Version (sharp)
    fallback.ts                  Fallback_Tile bytes + headers
    fixtureTiles.ts              Fixture_Tile_Set reader + manifest
    log.ts                       Tile_Log_Code logging (key-free)
  src/lib/lot/
    lotIndex.ts                  Lot_Index loader + Lot_Match lookup (pure over the loaded index)
    postNotice.ts                Post_1950_Building test + Post_1950_Notice text (pure)
  src/lib/ui/ (changed, carry-over)
    ledger.ts                    CHANGED: short primary + one detail line (R4)
    answer/* via components/answer CHANGED: partial de-dup (R3), also_on text (R2), line accounting (R1)
  scripts/
    build-lot-index.ts           Lot_Index_Builder (tsx, offline, deterministic)
    build-hero.ts                Hero_Builder (tsx, offline, deterministic)
    record-tiles.ts              Tile_Recorder (coordinator-run, the only networked map code)
  tests/fixtures/map-tiles/<layer>/<z>/<x>/<y>.jpg  committed raw upstream tiles + manifest.json + README.md
  public/map-hero/hero-desktop.avif|.webp, hero-mobile.avif|.webp   committed Hero_Image
  data/lot_index.json            copy made by copy-data.mjs from data/ref/lot_index.json (not edited by hand)
data/ref/lot_index.json          committed Lot_Index, the source of truth
data/fetch_data.sh               CHANGED: + PLUTO_Extract download
data/pluto/pluto_manhattan.json  gitignored PLUTO_Extract
app/mcp/tools.ts, server.ts      CHANGED: get_year_built (R32)
```

### 1. Map engine and style (Req 7)

`lib/map/style.ts` builds a MapLibre `StyleSpecification` object in code (no network style URL):

- `version: 8`, **no** `glyphs`, **no** `sprite` keys (so MapLibre fetches neither).
- One raster **source per Aerial_Layer** in view. Each source: `type: "raster"`, `tileSize: 256`, `tiles: ["/api/tiles/1951/{z}/{x}/{y}?v=<Tone_Version>"]`, `minzoom: 11`, `maxzoom: 18`, `bounds: Manhattan_Tile_Bounds`. Setting `maxzoom: 18` makes MapLibre overzoom (upscale) z18 tiles above 18 and request nothing above the Proxied_Zoom_Range; `bounds` stops requests outside Manhattan (Req 7.6).
- GeoJSON sources for the District_Overlays (one `FeatureCollection` of candidate outlines), the Pin halo, and the Vanished_Segment. Layers: raster, then `fill` (`--lamp-soft`), then `line` (`--lamp`, dashed by zoom), then the pin circle layers. **No symbol layers** — every text label is DOM (below), so no glyphs are ever requested (Req 7.3).
- `MapIsland` constructs the `Map` with `dragRotate: false`, `touchZoomRotate: {around}` with rotation disabled (`map.touchZoomRotate.disableRotation()`), `pitchWithRotate: false`, `maxPitch: 0`, `renderWorldCopies: false`, `maxBounds` = Manhattan_Tile_Bounds padded, `minZoom: 11`, `maxZoom: 19.5` (Req 7.5, 7.6).
- The Map_Chunk is `dynamic(() => import("./MapIsland"), { ssr: false })`, so MapLibre and all map code sit in one lazily-loaded chunk, never in any route's first-load JS (Req 7.4, 29.6). The chunk is named `map-island` for the Budget_Check.
- `maplibre-gl` is added to `app/package.json` `dependencies`, pinned exact at `6.18.0` (fallback `5.24.1` only under the conditions in the decision table), as the one runtime package this feature adds (Req 7.7, amends experience Req 28.11).

### 2. Tile proxy (Req 8, 9, 10, 11)

Route: `app/src/app/api/tiles/[layer]/[z]/[x]/[y]/route.ts`, `export const runtime = "nodejs"` (sharp + fetch). It answers `GET` and `HEAD` only; any other method → HTTP 405 (Req 8.5). The route reads the raw `?v` and ignores it except for the cache-header decision; **no other query parameter is allowed** (Req 8.1, 8.2).

**Validation (`lib/tiles/validate.ts`, pure).** `validateTileRequest({ layer, z, x, y, searchParams })`:

1. `layer` ∈ {`1951`, `1924`, `today`} (Aerial_Layer allowlist); else reject.
2. `z`, `x`, `y` are Canonical_Integers (`/^(0|[1-9][0-9]{0,5})$/`, no sign, no leading zero, ≤ 6 digits); `z` ∈ [11, 18]; `x`, `y` ∈ [0, 2^z − 1]; else reject.
3. The only permitted search param key is `v`; any other key → reject.
4. The tile's lon/lat extent (from `tileExtent(z,x,y)`) must intersect `Manhattan_Tile_Bounds`; else reject with the `out_of_bounds` kind.

A reject of kind 1–3 → **HTTP 404** `{"error":"not_found"}`, **no upstream request** (Req 8.2). A reject of kind 4 (bounds) → **HTTP 404** `not_found`, **no upstream request** (Req 8.3). Validation runs before any fetch and before sharp.

**Upstream URL (`lib/tiles/tms.ts`, pure).** `upstreamUrl(layer, z, x, y)` builds only from the fixed root `https://api.nyc.gov/geoserver/gwc/service/tms/1.0.0/`, the Upstream_Layer of the allowlisted layer (`photo%3A1951@EPSG%3A900913@jpeg`, etc.), and the validated integers, with `y_tms = 2^z − 1 − y`: `…/photo%3A1951@EPSG%3A900913@jpeg/{z}/{x}/{y_tms}.jpeg`. No part of the request other than the validated integers and the fixed allowlisted layer string enters the URL (Req 8.4). The key is sent **only** in the `Ocp-Apim-Subscription-Key` header, never in the URL (Req 8.6).

**Fetch.** `AbortController` with an 8 s timeout (Req 10.4). Response size guard: stream with a 1 MB cap; over cap → treat as error (Req 10.1). The key value is read from `process.env.NYC_API_KEY`.

**Toning (`lib/tiles/tone.ts`, sharp).** After decode:
- Historic_Layer (`1951`, `1924`) → the **Duotone**: grayscale, fixed per-layer levels (black/white points per layer, committed constants), then a per-pixel map from `#2E241B` (shadows) to `#F3EDE1` (highlights) with contrast kept slightly soft. Implemented as a precomputed 256-entry RGB LUT applied to the gray channel, so the output pixel is a pure function of the input gray value only — identical source pixels give identical output in any two tiles, so adjacent tiles have no seam (Req 9.3, 9.4).
- `today` → the **Muted_Tone**: convert to HSL, halve saturation (at most), warm-shift lightness toward the Duotone midtone. Also a per-pixel function with no tile statistic (Req 9.5).
- Output 256×256 `image/jpeg`, quality searched down from 72 until ≤ 45 KB, like the existing Strip route's quality fallback (Req 9.1, 9.2).
- `sharp(..., { failOn: "none" })` and `.withMetadata(false)` so no upstream metadata survives, and no header of the upstream response is copied into our response (Req 9.9). Grain, vignette and Lamp_Glow are never baked in; they are drawn by the client over the aerial (Req 9.10, 12.3).

**Tone_Version.** `toneVersion()` = 8-hex-digit hash of the Tone_Map constants plus the Upstream_Layer names. Every client tile URL carries it as `v` (Req 9.8). When `v` === current Tone_Version → `Cache-Control: public, max-age=31536000, s-maxage=31536000, immutable` + `CDN-Cache-Control: public, max-age=31536000, immutable` + `X-Content-Type-Options: nosniff` (Req 9.6). When `v` missing or stale → `Cache-Control: public, max-age=300, s-maxage=300` + `CDN-Cache-Control: public, max-age=300` (Req 9.7). Vercel caches a function response at the CDN only when `s-maxage` or `CDN-Cache-Control` is present; `max-age` alone reaches only the browser.

**Fallback_Tile (`lib/tiles/fallback.ts`).** A fully transparent 256×256 PNG (a frozen constant byte array), returned with `X-Tile-Fallback: 1` in these cases, each logging one Tile_Log_Code. A lifetime `max-age=N` in the table means `Cache-Control: public, max-age=N, s-maxage=N` plus `CDN-Cache-Control: public, max-age=N`; `no-store` is sent as `Cache-Control: no-store` only:

| Case | Status | Cache lifetime | Log |
|---|---|---|---|
| upstream non-200/404/429, body > 1 MB, decode fail | 200 | `max-age=60` | `tile_upstream_error` / `tile_decode_failed` (Req 10.1) |
| upstream 429 (no retry) | 200 | `max-age=60` | `tile_upstream_rate_limited` (Req 10.2) |
| upstream 404 | 200 | `max-age=86400` | `tile_upstream_no_imagery` (Req 10.3) |
| timeout > 8 s | 200 | `max-age=60` | `tile_upstream_timeout` (Req 10.4) |
| `NYC_API_KEY` unset, Fixture_Mode off | 200 | `no-store` | `tiles_unconfigured` (Req 10.5) |
| Fixture_Mode, Tile_Address not in set | 200 | per fixture | `tile_fixture_missing` (Req 11.2) |

Every request that passed validation gets an image back, never an HTML error page, stack trace or upstream body (Req 10.6). No retry is ever made on 429 (Req 10.2).

**Logging (`lib/tiles/log.ts`).** Logs only a Tile_Log_Code, the layer, `z`, the upstream HTTP status if any, and elapsed ms. Never `x`, `y`, URL, header, client address or key (Req 10.7). A dedicated redaction test asserts no log line, response header or response body ever contains the `NYC_API_KEY` byte sequence, even when a mocked upstream puts the key in its body, headers or error message (Req 10.8, key-secrecy property).

**Build-output secrecy.** A Component_Test builds with an obvious fake key and greps `.next/static` (HTML, client chunks, CSS, source maps) for both the key value and the host `api.nyc.gov`, failing on any hit (Req 10.9). `.env.example` names `NYC_API_KEY` with an empty value and a comment; no committed file holds a value (Req 10.10). *(The `.env` guard hook blocks reading `.env`; the test reads only `.env.example` and the build output.)*

**Fixture_Mode (`lib/tiles/fixtureTiles.ts`).** When `fixtureMode(env) === "on"`, the proxy reads raw tiles only from the Fixture_Tile_Set, applies the same Tone_Map, and makes no network request (Req 11.1). A missing Tile_Address → Fallback_Tile + `tile_fixture_missing`, no network (Req 11.2). When `READER_FIXTURES=1` **and** `VERCEL_ENV=production` → HTTP 503, log `fixture_refused` (Req 11.3, mirrors experience Req 24.2). The Component_Test setup fails any test that calls `fetch` with a URL on `api.nyc.gov` (Req 11.8).

### 3. Fixture_Tile_Set, Tile_Recorder, Hero_Builder (Req 11, 29)

**Computed coverage.** Using the committed `manhattan.geojson`, the derived `Manhattan_Tile_Bounds` = `[-74.028207, 40.693425, -73.895365, 40.886811]` (bbox of all Manhattan outlines grown 1,000 m per side). The Fixture_Tile_Set covers:

- the **Home_Camera** at both Viewports (z13, ~12–15 tiles for `1951` and `today`);
- for each **Demo_Area** (East Village around 74 E 7th St / 331 E 6th St; San Juan Hill = Frame_Box of its Showcase_EDs), the **Landing_Camera** tiles at both Viewports, at the zooms on either side of a fractional landing zoom, for `1951` and `today`, plus `1924` Landing_Camera tiles only.

A tile-set sizing script (run as part of the Tile_Recorder's dry mode) computed **≈ 552 distinct tiles** across the three layers for the five cameras (Home desktop/mobile, EV landing desktop/mobile, SJH exhibition desktop/mobile, 200 W 63rd landing desktop/mobile) — comfortably under the Fixture_Tile_Set limits of **≤ 900 tiles and ≤ 12 MB** (Req 11.4, 11.5). The exact z/x/y set is written to `manifest.json` by the recorder.

**Tile_Recorder (`scripts/record-tiles.ts`, coordinator-run, the only networked map code).** Reads `NYC_API_KEY` from the environment only, downloads each tile of the computed set once, writes raw JPEGs under `app/tests/fixtures/map-tiles/<layer>/<z>/<x>/<y>.jpg` plus `manifest.json` (Tile_Addresses, byte sizes, SHA-256; sorted keys, no timestamp) and a `README.md` with the CC BY 4.0 attribution. It writes the key to no file. It exits non-zero and writes nothing if either limit would be exceeded (Req 11.5, 11.6). No test runs it. The run is approved; the coordinator runs it, so the key never enters an agent session, and the executing session stops after the `--dry` plan and reports.

**Hero_Builder (`scripts/build-hero.ts`, offline, deterministic).** Stitches the `1951` tiles of the Home_Camera from the Fixture_Tile_Set, tones them with the Tile_Proxy's own Tone_Map, and writes desktop (1600×1000) and mobile (780×1688) Hero_Images, each AVIF (≤ 70 / ≤ 45 KB) and WebP (≤ 110 / ≤ 70 KB), with no network request and byte-identical output across runs (Req 29.1, 29.2). It fails loudly if a size cannot be met at the minimum quality.

### 4. Map shell, Panel and Bottom_Sheet (Req 12, 15, 26)

`MapShell` (server) chooses the Panel content by `screen` and renders `MapBackdrop` + the MapIsland mount. Layout:

- **≥ 900 px:** `Panel` is a fixed 424 px left column, opaque `--ink` (or a darkened `--ink`/`--sepia` mix), no backdrop blur (Req 12.7), scrolling internally with the Map_Search_Field pinned above it (Req 18.9). The Map_View fills the rest.
- **< 900 px:** `BottomSheet` with Sheet_States `peek` (132 px), `half` (50svh), `full` (100svh − 72 px). The Map_Search_Field floats at the top, the Year_Switch below-right (Req 26.1). Drag follows the pointer and settles on the nearest state, or the next one on a flick > 0.5 px/ms (Req 26.3); keyboard: Arrow Up/Down one state, Enter/Space steps through (Req 26.4). It moves by CSS `transform` only, 300 ms with `--ease`, instant under reduced motion, causing no layout shift (Req 26.6). On a Sheet_State change the Map_View updates its padding so the Pin stays above the sheet (Req 26.7, 17.6). Start states: `peek` on Home, `half` on a Record and the Exhibition, `half` when a Search starts (Req 26.5).

`MapBackdrop` holds the aerial region behind the Panel/Sheet, the film grain (inline SVG `feTurbulence`, 3–5% opacity, no pointer events), the vignette darkening edges toward `--ink`, and the Lamp_Glow (a `--lamp-soft` radial centred on the Pin, moved via CSS variables, no flicker) (Req 12.3, 12.4). None of these is baked into a tile. Zoom-in/out buttons (≥ 44×44 px, names "Zoom in"/"Zoom out") sit over the map (Req 12.6). The only colours are the Design_Tokens; the Duotone endpoints are the `--sepia` and `--paper` tokens (Req 12.8).

### 5. Overlays and labels (Req 13)

Outlines, fills and the vanished segment are GeoJSON layers; all text is DOM positioned by `map.project()` on every `move`/`zoom` frame (reusing the collision ideas from `lib/ui/mapLabels.ts`).

- **District_Overlay by zoom** (Req 13.1–13.3): `< 14` solid 1 px `--lamp` at 70%, no fill, no label; `14–<16` 1.5 px dashed 6/4 `--lamp`, label at the interior label point; `≥ 16` dashed line + `--lamp-soft` fill, label along the longest in-view edge, rotated to it, reading left-to-right (rotation −90…90°).
- **Pin / Estimated_Pin** (Req 13.5): 12 px `--paper` dot, 2 px `--lamp` ring, 28 px `--lamp-soft` halo; an Estimated_Pin (Candidate basis `street_position`) is a 14 px dashed hollow `--lamp` ring, no dot.
- **Pin_Tag** (Req 13.6): Data_Font small caps `--sepia` on a `--paper` chip beside the Pin, not covering it; text `<ADDRESS> · APRIL 1950` for a found Search, `<ADDRESS>` otherwise, `· ABOUT HERE` added for an Estimated_Pin.
- **Map_Street_Labels** (Req 13.7, 13.8): at zoom ≥ 16, at most 6, one per Side street of the shown districts, placed along today's street line of the same Street_Key from the Map_Tiles already shipped in `public/map`, avoiding each other, the Pin, the Pin_Tag and District_Labels; where the 1950 name differs from today's (an Alias_Table pair) the label shows the 1950 name with a smaller `today: <name>` line.
- **Vanished_Segment** (Req 13.9): dashed `--oxblood` on a 1 px `--paper` casing with the Vanished_Label chip, drawn on both sides of the Divider.
- Overlays are drawn **once** over both Divider sides at identical screen positions (Req 13.10), so the pin and outline line up across the slider. Every label sits on a chip or halo with ≥ 4.5:1 contrast against its backing; the outline line keeps ≥ 3:1 against the `--sepia` Duotone end (Req 13.11). Overlays show no person value and no race (Req 13.12). A district with null geometry draws no overlay; its Sides are stated in the Panel (Req 13.4). When several districts are shown (not_found/partial/multi-ED) each candidate outline is drawn with its label, no outline selectable, no button (Req 13.13).

### 6. Map_Home, the search field, and a search on the map (Req 15, 16, 17)

`HomeCard`: `h1` "Who lived here before you?", one lede, Try_Chip `74 E 7th St, Manhattan`, a door to the Map_Exhibition with one sourced sentence from its Exhibition_Text, a How_It_Works link. No Boston chip/door/suggestion (Req 15.1–15.3). Activating the Try_Chip fills the field and moves focus to the search button (Req 15.4). Map_Home stays statically prerendered with the Fixture_Mode badge decided at build time (Req 15.5); the old reading-room Home (experience Req 2, 30–32: Lamp_Vignette Home styles, Door_Cards pair, Home_Print) is removed from `/` (Req 15.6, 33.3). Browser back from a Record_URL to `/` shows the Home_Card, keeps the camera, and removes the Pin and District_Overlays (Req 15.7).

`MapSearchField` wraps the existing `Combobox`/`Suggestion_Combobox`, filtered to Manhattan Suggestions (Req 16.1). On select it holds `<house> <street>, Manhattan` with the city part in a lighter weight (Req 16.2). On submit it splits on the last comma, defaulting the city to `Manhattan` (Req 16.3); a Boston Coverage_Alias/ZIP city navigates to the Boston Record_URL, which runs the experience-spec Search on the Boston Record_Page (Req 16.4, A7). Empty address → inline error via `aria-describedby`, no Search (Req 16.5). The search button is named "Search 1950" (Req 16.6). No keystroke leaves the browser while suggesting (Req 16.7).

**Search on the map** reuses the `Lookup_Orchestrator` unchanged (Req 17.1). The Panel swaps the Home_Card/previous record for the Reading_Screen (Ledger_Line, Reel, cancel). As the Search runs:

- When the Resolve_Response holds a position, the MapController starts a **Flight** to the Landing_Camera of that position and the candidate districts, 1.5–1.7 s with the Design_Tokens easing, while pages are read (Req 17.2). Under reduced motion it jumps instantly (Req 17.3).
- At the Landing_Camera, District_Overlays fade in over 500 ms, then the Pin and Pin_Tag scale 0.6→1 over 300 ms (both at once under reduced motion) (Req 17.4). A polite live region announces "Map moved to {address}, district {ED}" once (Req 17.13).
- No position → keep the camera, draw candidate overlays that have geometry, fit them with the same Flight rules (Req 17.5).
- Outcome `found`/`found_unconfirmed` → Record_Panel (§7) and the orchestrator sets the Record_URL (Req 17.7). `not_found`/`partial` → the Not_Found_Answer/Partial_Answer in the Panel, the Searched_Districts_Map replaced by the on-map overlays, the Pin_Tag showing the address only (Req 17.8). Not_Placed/not covered/Service_State/offline → that screen, camera kept, no Pin or overlay (Req 17.9). Cancel → Home_Card (or the previous record on a Map_Record), camera kept, overlays removed, field text kept (Req 17.10). A Search from a Map_Record flies from the current camera (Req 17.11). No Choice_Control in any state; Map_Controls are not Choice_Controls (Req 17.12).

`camera.ts` `landingCamera(bbox, viewport, padding)` fits the shown outlines + Pin inside the visible map area (right of the Panel ≥ 900 px; above the `half` Bottom_Sheet < 900 px), clamped to zoom 16–18, north-up, no pitch (Req 17.6, Landing_Camera glossary). `flyTo` uses `duration: 1600`, a custom cubic-bezier easing matching `--ease`, and `essential: true` so it is not auto-skipped; the reduced-motion path calls `jumpTo` instead (Req 17.2, 17.3, 28.1, 28.3).

### 7. The Record_Panel and year-built in the panel (Req 18, 20)

`RecordPanel` renders, top to bottom (Req 18.1): Panel_Eyebrow (`APRIL 1950 · DISTRICT <ED> · SHEET <S>`, pluralised to `SHEETS` across sheets, `IMAGE <I>` when a sheet number is null), Summary_Heading, the fixed sub line, the Post_1950_Notice when Req 20 applies, the Household_Groups (reusing `HouseholdGroup`/`PersonRow`/`EvidenceFigure`), the Line_Accounting statements, the Callback_Note, the facts list, the Enumerator_Foot, the Report_Link.

- **Summary_Heading** (Req 18.2): "{Count} people lived at {Address_Phrase}." (or "One person lived at …"), Count a word 2–20 and digits above, counting only displayed Person_Rows. **Address_Phrase** spells out only a leading direction letter and a trailing street type (`E 7th St` → `East 7th Street`), otherwise unchanged. `found_unconfirmed` → "{Count} people were recorded at number {N}." with the experience Req 8.13 statement (Req 18.3).
- **Person_Row** keeps experience Req 8.5–8.11 and Req 10: `L{n}` in the Data_Font, name `Surname, Given` in the Display_Font, meta line (relationship · age as written · "born" birthplace · occupation, industry), empty fields omitted, the Evidence_Figure with the name-side Line_Crop (Req 18.4).
- **Person_Disclosure** (Req 18.5, 18.6, A3): with > 4 rows, show the first four and a "Show the other N on this sheet" button (`aria-expanded`); activating reveals the rest in place and moves focus to the first revealed row. **All** Person_Rows are in the server-rendered markup, including those behind the disclosure (Req 18.6).
- **Facts list** (Req 18.7): ED ID, Sides as text, each segment's sheet + line range, the Header `date_started`, and under Req 20.6 the year today's building was built.
- Keeps every content rule of experience Req 8, 10, 11: no non-Person_Record field, no race as text, no person without Evidence, withheld-line statement, Withheld_Page rules, low-confidence note, street note, Page_Viewer from every Evidence_Figure, the person report action (Req 18.8, 30). Scrolls inside the Panel/Sheet with the search field kept visible (Req 18.9). `--paper` primary / `--smoke` secondary text on the dark ground; Line_Crops keep their page colours (Req 18.10). It does **not** render the Then_And_Now_Map SVG — the Map_View is the map; the Then_And_Now_Map stays on the Boston Record_Page (Req 18.11).

**Year built.** `/api/lot?house=&street=` (`lib/lot/lotIndex.ts`) returns the Lot_Match `{ year, approximate, conflict }` or `{ "lot": null }` (Req 20.1), HTTP 400 for a missing/overlong param (house > 12, street > 80), no network, no model, `Cache-Control: public, max-age=86400`. `lib/lot/postNotice.ts` is the pure decision and copy:

- A **Post_1950_Building** is a Lot_Match with `year` > 1950 **and** `conflict` false (Req 20.4, after-1950 property). Then the Post_1950_Notice is the first sentence of the Record_Panel / Not_Found_Answer / Partial_Answer (Req 20.2): "This building went up in {year}, after the census." (always the exact year: a year after 1950 is never an Approximate_Year), followed by "In April 1950 the census found {Count} people at number {N}:" on a Record_Panel, or "The census pages of April 1950 don't show number {N}; here is what they show nearby." on a Not_Found_Answer (Req 20.3).
- `conflict` true or no Lot_Match → no year text (Req 20.5). A Lot_Match with `year` 1–1950, `conflict` false → one quiet facts line "Building there today: built {year} (NYC PLUTO)" ("about {year}" for Approximate), no sentence (Req 20.6).
- A Post_1950_Building keeps the Then_Layer at `1951` so the old buildings stay in view, and the notice makes no claim about what stood on the lot (Req 20.7).
- **Pin placement** (Req 20.8): when a Lot_Match with `year` 1–1950 has a centroid within 150 m of the resolver's `map_position` point, the Pin is placed at the Lot_Match centroid; otherwise at the resolver's position. (For 74 E 7th St the PLUTO centroid 40.7271577,−73.9867156 is well within 150 m of the resolver point 40.727296,−73.986638, so the Pin snaps to the lot.)
- The Server_Rendered_Record reads the Lot_Index directly on the server, so a Direct_Load shows the Post_1950_Notice with no client request (Req 20.9, 23.1).

### 8. Record_URLs, San Juan Hill, Boston (Req 23, 24, 25)

`record/[city]/[slug]/page.tsx` keeps the existing `cachedRecord` path and wraps a Manhattan record in `MapShell screen="record"`; Boston records keep `<SearchApp mode="record">` on the paper Record_Surface with the Then_And_Now_Map (Req 23.5, 25.2). On a Manhattan Direct_Load that is a Server_Rendered_Record, the Record_Panel is server-rendered with the Req 18 content + the Lot_Index read; the client hydrates with no mismatch and sends no resolve/lookup/scan/read request (Req 23.1). The MapIsland starts at the record's Landing_Camera with no Flight and draws the overlay/Pin once the first frame is up (Req 23.2). A Manhattan record that cannot be a Server_Rendered_Record renders the heading on the server, runs the experience Req 5.10 Search in the Panel, and flies when the Resolve_Response arrives (Req 23.3). Record_URL format, OG/Twitter metadata and the Share_Card are unchanged (Req 23.4). The Map_Record loads the Map_Chunk after the Panel LCP (Req 23.6, 29.5).

`MapShell screen="exhibition"` for `/erased/san-juan-hill`: Map_View framed on the Frame_Box of the 20 Showcase_EDs with their overlays, static camera, no Flight, Compare_Slider at 50 (Req 24.1). The Panel shows the San Juan Hill Exhibition_Text (reusing `ExhibitionView`/`loadStreetIndex`), footnotes, "Further reading" and the Street_Index (Req 24.2). No Lamp_Glow, no vignette, no tile fade, no Flight, no motion beyond the visitor's own (Req 24.3, respecting erased-neighborhood plainness). Street_Index entries with a Record_URL link to the Map_Record (Req 24.4); those with a Record_URL and a position (Geocode_Cache or offline Position_Estimate) draw an Exhibition_Marker (house number only, keyboard-reachable in Street_Index order) (Req 24.5). While no cached Page_Scan exists for the Showcase_EDs, the experience Req 18.6 statement shows and no marker is drawn (Req 24.6). No person/name/household on the map or Panel except through the Record_URL links (Req 24.7). Built with no model call and no network (Req 24.8).

Boston stays, unfeatured (Req 25): `/erased/west-end` keeps its layout at its URL, linked from no Map_App screen (Req 25.1); Boston Record_URLs, `/api/resolve` and reader routes for Boston, and the Boston Fixture_Scenarios keep their behaviour and tests (Req 25.2); How_It_Works states the map covers Manhattan and Boston records remain at their own pages (Req 25.3); the not covered screen keeps its experience Req 15.3 text and shows only the Manhattan Try_Chip (Req 25.4).

### 9. Carry-over from experience group 12 (Req 1–6)

**R1 — Line_Accounting (`components/answer/NearbyHouseholds.tsx`, `RecordPanel`/`MatchSection`).** Every line from the first to the last line of a shown Line_Match segment or Nearby_Household falls into exactly one of five categories: Person_Row; withheld ("N line(s) withheld on request"); No_Person_Line (with its Line_Crop when Geometry_Source is `detected`); Unread_Line ("These lines weren't read: lines …", with Line_Crops when `detected`); or a person line the record can't show (counted in "N line(s) couldn't be shown"). `NearbyHouseholds` currently shows bare crops with a "These lines weren't read." note only when `line_status !== "no_persons"`; the fix makes an `Unread_Line` statement that **names the line numbers** and guarantees no Line_Crop appears without either a Person_Row or a statement beside it (Req 1.2). A `no_persons` household states "No person recorded on line(s) …" with the crops (Req 1.3). For the `found` Fixture_Scenario (74 E 7th St, world `main`): lines 1–10 are Person_Rows; line 12 is "1 line withheld on request"; each of lines 11, 13, 14 shows its Line_Crop under the Line_Accounting statement that the Household_Reading's coverage data supports; none of 11–14 is dropped (Req 1.4). The statement is chosen from the coverage data, not from a fixed rule: a line the reading covered with no Person_Record is a No_Person_Line ("No person recorded on lines 11, 13 and 14"); a line outside the lines the reading covered is an Unread_Line ("These lines weren't read: lines …"). The executing task checks the `found` fixture's coverage for lines 11–14 of sheet 7 (the "No one at home" lines) and reports which statement applies. The Web_App never prints "No one at home" because the reader has no such field (Req 1.5, 1.5's "let the handwriting speak", Q15). A pure helper `lineAccounting(segment|nearby)` returns the partition, tested as a property (Req 1.1, 1.6).

**R2 — `also_on` counts only written numbers (`lib/reader/nearby.ts`).** The matcher already distinguishes a line whose house number is `written` from one that inherits via Carry_Forward (`EffectiveLine.written`). The fix: a run enters `also_on` only when **its first line's house number was written on that line** (`line.written === true` for the run's `first_line`), excluding runs whose number comes only from Carry_Forward of an earlier line or page (Req 2.1). `runsOf` already begins a run at a line; the change threads the `written` flag onto `AddressLine`/`Run` and filters in `selectNearby`'s `also_on` push. The Not_Found/Partial answer shows one text line per `also_on` entry — "Also written in district {ED}, image {n}, line {line}" — for at most 5 entries in order, then "and {k} more", with no count of lines (Req 2.2); `ANSWER_TEXT.alsoOn` changes from "appears on N other lines" to the per-entry list, and no "also appears on" + line-count text remains (Req 2.3). Property: every `also_on` entry starts at a written-house-number line; example: a run carried over a page break adds no entry (Req 2.4). Existing page-reader tests and the Reader_Harness baseline pass unchanged apart from the `also_on` expectations this changes (Req 2.5).

**R3 — Partial answer says each number once (`components/answer/AnswerFrame.tsx`).** Today the lead `<p>` is `report.message` verbatim *and* the counts block prints `ANSWER_TEXT.pagesRead(pages_read, total_pages)` and per-cause lines — which `report.message` already states for a partial. The fix: the Partial_Answer shows `report.message` as its lead and does **not** repeat the `pages_read`/`total_pages` figures or any per-cause count already in that message anywhere else (Req 3.1). It keeps the Pages_Read_List per ED, the budget statement (experience Req 38.8) and the Partial_Retry button (Req 3.2). A Component_Test asserts that for the `partial` scenario the text outside the Pages_Read_List contains each of `pages_read` and `total_pages` exactly once (Req 3.3).

**R4 — Short, calm ledger (`lib/ui/ledger.ts`).** `ledgerText` today joins up to seven ` · `-separated parts into one long line. The fix splits into a **primary line** and at most **one detail line** (Req 4.1, 4.2): primary = "District {ED} · sheet {k} of {n}" for one ED, or "District {ED} · {i} of {m} districts" for several; detail (Data_Font, `--smoke` size) = Lookup_Page_Count with the page total ("38 of 150 pages") when several EDs, the Duration_Estimate when it exists, and "· {k} couldn't be read" when pages failed. It keeps the counter/estimate/cap rules of experience Req 40.2–40.9 and does not show Boundary_Text Sides while scanning (Req 4.3). For all Fixture_Scenarios the primary line is ≤ 40 chars and the detail line ≤ 48 chars (Req 4.4, Component_Test). Text changes only on an API response, with only the 300 ms opacity fade on a changed line (none under reduced motion) (Req 4.5). `LedgerLine` renders the two lines; `ledgerText` is replaced by `ledgerLines(l): { primary, detail }`.

**R5 — Record_Page headroom (code-splitting).** The Not_Found_Answer, Partial_Answer, Not_Placed_Screen, not covered screen, Service_State screens, Reading_Screen and Page_Viewer are loaded only when their state is reached (Req 5.1) via `next/dynamic`, and excluded from the Record_Page first-load JS. The Budget_Check lists the Record_Page first-load chunks and fails if any contains those components (Req 5.2). After group 1 the cached `found` Record_Page Lighthouse performance ≥ 96, measured before the Map_Engine is added (Req 5.3). The Server_Rendered_Record keeps its markup and hydration rules when its code is split (Req 5.4). This is what gives the Map_Record its headroom once the Map_Chunk is added in group 5 (Req 29.9).

**R6 — Faster regression via a geometry snapshot (`lib/fixtures/bind.ts`).** Fixture_Mode currently computes the Page_Geometry of ED 31-533 sheet 7 by decoding the fixture image at every boot (`computeGeometry(decodeGray(...))`). The fix seeds it from a committed **Fixture_Geometry_Snapshot** (`app/tests/fixtures/ui/geometry_31-533_7.json`) and does not decode the image at start (Req 6.1). A Component_Test computes the geometry from the fixture image and fails if it differs from the snapshot (Req 6.2) — so the cheap seed stays honest. After group 1 the Regression_Check finishes in ≤ 42 s, keeping ≥ 8 s of margin under the 50 s limit (Req 6.3); the feature's later Component_Tests add ≤ 5 s with `PROPERTY_QUICK=1` (Req 6.4). The snapshot is generated by a small offline script (like `geometry-snapshot.ts`) and committed; `fixtureGeometry` reads it in world `main` and keeps `calibratedGeometry()` for the other worlds.

### 10. Then-and-now slider and year switch (Req 21, 22, 28)

**Technique: two synced MapLibre instances, top clipped.** `MapIsland` creates two `Map` objects on two stacked `<canvas>` containers sharing one parent. The **bottom** map always shows the `today` layer; the **top** map shows the Then_Layer and is clipped with `clip-path: inset(0 calc((100 - p)%) 0 0)` where `p` is the Divider position, so the Then_Layer shows left of the Divider and `today` right of it (Req 21.1, 12.2). Camera sync: a `move` handler on the user-driven map copies `center`/`zoom` to the other with a `syncing` guard flag to break the feedback loop; both maps use identical camera math so a point on the Divider is at the same screen position in both to within 1 px (Req 21.2, camera-sync property). Overlays (DOM) are rendered once over both, positioned from the bottom map's projection (Req 13.10).

*Alternatives considered and rejected:* (a) **single map, raster `today` with reduced opacity** — cannot produce a hard vertical split, only a blend; fails the "see what changed on my block" intent. (b) **a MapLibre swipe/compare plugin** — an extra dependency, and most pull glyphs/sprites or assume a style URL, breaking Req 7.3. (c) **one map, two raster layers, clip the top layer in a custom WebGL layer** — more code and GPU state than two plain instances, with no first-load benefit since the Map_Chunk is lazy anyway. The two-instance cost is two WebGL contexts; Manhattan's raster tile count per view is small (tens of tiles) and the contexts share overlay DOM, so memory stays modest.

`CompareSlider`: the handle has `role="slider"`, name "Compare {Then year} with today", `aria-valuemin/max` 0/100, `aria-valuenow` = rounded Divider, `aria-orientation="horizontal"`, `aria-valuetext` "{year} on the left, {p}% of the map" (Req 21.3). Keys: Arrow ±2, PageUp/Down ±10, Home 0, End 100, clamped (Req 21.4). Pointer/touch drag on the handle or the Divider line; hit target ≥ 44×44 px (Req 21.5). The Then_Layer's Layer_Tag moves the Divider to 100, the "TODAY" tag to 0 (Req 21.6). Start position 78 on Home/Records, 50 on the Exhibition (Req 21.7, 24.1, A23). The Then_Layer area width = `p × visibleWidth / 100` to within 1 px and never decreases as `p` increases (Req 21.8, monotonic property). While the Divider moves there is no layout shift outside the Map_View and no transition but direct manipulation (Req 21.9). The slider appears only after the Map_Engine loads and reserves no layout space (Req 21.10).

`YearSwitch`: three native radio inputs ("1924", "1951", "TODAY") in a fieldset named "Aerial year", arrow-key operable (Req 22.1). Selecting `1924`/`1951` sets the Then_Layer (Req 22.2); `TODAY` shows `today` over the whole Map_View and hides the Compare_Slider, removing it from the focus order (Req 22.3). The selected year gets a `--lamp` underline, defaulting to `1951` on every load (Req 22.4); it is kept across Searches in one tab and stored in no storage/cookie/URL (Req 22.5). Changing the year updates the Attribution_Line's named years (Req 22.6). The Year_Switch changes no Search/Lookup/Panel content (Req 22.7).

**Motion (Req 28).** Under `prefers-reduced-motion: reduce` the Flight becomes an instant jump, tiles/overlays/Pin/live map show at once, the sheet settles at once, and MapLibre inertia is disabled (Req 28.1). The Design_Tokens easing drives the Flight, cross-fade, tile develop, overlay entrances and sheet (Req 28.2). The Flight (1.5–1.7 s) is the one transition allowed to exceed 700 ms (amends experience Req 26.1, Req 28.3). No information is motion-only and the Map_View draws no flicker (Req 28.4).

### 11. Camera, loading and error states (Req 14)

- While the Map_Chunk has not loaded: Map_Home shows the Hero_Image; a Map_Record and the Map_Exhibition show the `--ink` ground with film grain (Req 14.1).
- When the Map_Engine renders its first frame with the visible Then_Layer tiles loaded, the Map_View cross-fades from the Hero_Image/`--ink` ground to the live map over 300 ms (at once under reduced motion) (Req 14.2).
- A tile fades in over 300–600 ms (the "develop"), at once under reduced motion and on the Map_Exhibition (Req 14.3).
- When ≥ half the Then_Layer tiles requested for the current view are Fallback_Tiles, the Map_Notice "The {year} aerial isn't loading right now. The census record is not affected." shows and is removed when the share drops below half (Req 14.4).
- If the Map_Chunk fails to load or WebGL is unavailable, the Map_View keeps the Hero_Image/`--ink` ground, shows the Map_Notice "The map couldn't start in this browser. The census record is below." (or "…is in the panel" ≥ 900 px), and the Panel keeps working (Req 14.5).
- No error page, stack trace or HTTP status for any map failure; a map failure never changes the Search, its Lookup_Outcome or the Panel (Req 14.6).

### 12. Accessibility (Req 27)

The Panel is the accessible truth: it states in text everything the Map_View conveys — the address, each shown ED with its Sides, whether the Pin is estimated ("The position is estimated from the 1950 district description."), the Vanished_Label when a Vanished_Segment is drawn, the Post_1950_Notice and the aerial years in view (Req 27.1). The Map_View is a region named "Aerial map of {district or Manhattan}, {years in view}" with a visually hidden paragraph describing what is drawn (Req 27.2). Focus order: skip link, brand link, Map_Search_Field, search button, Panel content, Year_Switch, Compare_Slider, Layer_Tags, map canvas (arrows pan, `+`/`-` zoom), zoom buttons, Attribution_Line links (Req 27.3). A "Skip to the record" / "Skip to the panel" link moves focus to the Panel `h1` (Req 27.4). WCAG 2.2 AA contrast for all Panel and map text (Req 27.5); a visible `--lamp` focus ring ≥ 3:1 on every focusable element including the slider handle, Layer_Tags, Year_Switch inputs, zoom buttons, sheet handle and Exhibition_Markers (Req 27.6). axe runs on every Map_App screen/state of the Screenshot_Set at both Viewports with zero violations (Req 27.7). Exhibition_Markers are links named "{house number} {street}, record", listed in the same order as the Street_Index (Req 27.8).

### 13. Attribution and credits (Req 31)

`AttributionLine` shows at the Map_View bottom-right (above the Bottom_Sheet on mobile) on every screen, in the Data_Font at label size, ≥ 4.5:1 contrast (Req 31.1), with "CC BY 4.0" linking the licence and "NYC PLUTO" linking the dataset page, link names stating their targets (Req 31.2). While the Map_Engine has not loaded, Map_Home still shows the Hero_Image attribution (Req 31.3). How_It_Works credits the 1924/1951/2024 aerials (© City of New York, CC BY 4.0, via the NYC GeoServer Tile Services API), NYC PLUTO 26v3, MapLibre GL JS (licence named) and the existing experience Req 19.3 sources, and explains in plain words how the year built is used and that old-building PLUTO years are often estimates (Req 31.4). The Municipal Archives 1940s tax photographs are linked only as a text link "See this lot in 1940 at the Municipal Archives" built from the Lot_Match BBL; none are embedded, proxied, cached or thumbnailed (Req 31.5). The experience Req 1.7 footer credits appear at the foot of the Panel/Bottom_Sheet with the Report_Link and How_It_Works link (Req 31.6).

### 14. Changes to other specs (Req 32, 33)

**census-mcp (Req 32).** `get_year_built` is a fifth Read_Only_Tool: inputs `house_number`, `street`; returns the Lot_Match `{ bbl, year, approximate, conflict }` from the committed Lot_Index or a text result that no lot matches (Req 32.1). No network, no file write, no model call; a Tool_Error naming the field for a missing/overlong input (Req 32.2). `.kiro/settings/mcp.json` adds `get_year_built` to `autoApprove`; the Evidence_Auditor agent keeps its four tools (Req 32.3). Tests cover 74 E 7th St (1897), 92 E 7th St (2009) and a no-lot address; the protocol smoke test lists five Tools (Req 32.4). *(The coordinator makes the `.kiro/settings/mcp.json` edit; the executing session does not touch `.kiro/settings`.)*

**experience (Req 33).** The amendment notes of Req 33.1 are applied as cross-reference notes: Home replaced by Map_Home, the Record_Panel layout for Manhattan, the Then_And_Now_Map kept for Boston/West End only, the San Juan Hill page as Map_Exhibition, `--smoke` secondary text on the dark Panel, `--oxblood`/`--lamp` map usages, the footer credits in the Panel foot, Manhattan-only Suggestions, Req 4/2/3 amendments, the Reel fitting the Panel/`half` sheet, the Flight exceeding 700 ms, `maplibre-gl` added, and the Choice_Control definition excluding Map_Controls (Req 33.1, 33.2). The old-Home-only components and assets (Home_Print and files, the Door_Card pair, the Lamp_Vignette Home styles) are removed with their tests in the Map_Home task group; the Print_Builder is kept only if another screen uses its output — none does, so it is removed (Req 33.3, Q17). The experience Property 16 ("no choice control") excludes Map_Controls by role and accessible name and still fails on any other choice control in a Search_Flow state (Req 33.4).

## Data Models

```ts
// lib/tiles/validate.ts
export type AerialLayer = "1951" | "1924" | "today";
export interface TileAddress { layer: AerialLayer; z: number; x: number; y: number; }
export type TileReject =
  | { ok: false; reason: "bad_layer" | "bad_coord" | "bad_query"; http: 404 }
  | { ok: false; reason: "out_of_bounds"; http: 404 };
export type TileValidation = { ok: true; addr: TileAddress } | TileReject;
export function validateTileRequest(raw: {
  layer: string; z: string; x: string; y: string; searchKeys: string[];
}): TileValidation;
export function tileExtent(z: number, x: number, y: number): [number, number, number, number]; // lon/lat bbox
export const MANHATTAN_TILE_BOUNDS: readonly [number, number, number, number] =
  [-74.028207, 40.693425, -73.895365, 40.886811]; // committed; a test recomputes from manhattan.geojson
export const PROXIED_ZOOM = { min: 11, max: 18 } as const;

// lib/tiles/tms.ts
export const UPSTREAM_ROOT = "https://api.nyc.gov/geoserver/gwc/service/tms/1.0.0/";
export const UPSTREAM_LAYER: Record<AerialLayer, string> =
  { "1951": "photo%3A1951", "1924": "photo%3A1924", today: "photo%3A2024" };
export const tmsY = (z: number, y: number): number => 2 ** z - 1 - y;
export function upstreamUrl(a: TileAddress): string; // root + layer@EPSG%3A900913@jpeg + z/x/tmsY.jpeg

// lib/tiles/tone.ts
export type ToneKind = "duotone" | "muted";
export interface ToneConstants { shadow: string; highlight: string; levels: Record<AerialLayer, [number, number]>; softness: number; }
export const TONE: ToneConstants;
export function toneVersion(): string;              // 8 hex of TONE + UPSTREAM_LAYER
export function toneTile(bytes: Uint8Array, layer: AerialLayer): Promise<Uint8Array>; // <=45 KB jpeg

export type TileLogCode =
  | "tile_upstream_error" | "tile_upstream_rate_limited" | "tile_upstream_timeout"
  | "tile_upstream_no_imagery" | "tile_decode_failed" | "tiles_unconfigured"
  | "tile_fixture_missing" | "fixture_refused";

// lib/lot/lotIndex.ts
export type Bbl = string;
export interface LotEntry { bbl: Bbl; year: number; approximate: boolean; conflict: boolean; lat: number; lon: number; }
export type LotKey = string; // `${houseUpperTrimmed}|${streetKey}`
export type LotIndex = Record<LotKey, LotEntry>;
export function lotKey(house: string, street: string): LotKey | null; // Street_Normalizer; null when unusable
export function lotMatch(index: LotIndex, house: string, street: string, aliases: AliasIndex): LotEntry | null;

// lib/lot/postNotice.ts
export interface YearBuilt { year: number; approximate: boolean; conflict: boolean; }
export function isPost1950(m: YearBuilt | null): boolean;        // year > 1950 && !conflict  (after-1950 property)
export function postNotice(m: YearBuilt, kind: "record" | "not_found", n: string, count: number): string;
export function factsYearLine(m: YearBuilt): string | null;       // "Building there today: built 1897 (NYC PLUTO)"

// lib/map/controller.ts
export type SheetState = "peek" | "half" | "full";
export interface Camera { lon: number; lat: number; zoom: number; } // north-up, pitch 0
export interface Overlay {
  districts: { ed: string; sides: string[]; geometry: Candidate["geometry"] }[];
  pin: { lon: number; lat: number; estimated: boolean; tag: string } | null;
  vanished: { geometry: unknown; label: string } | null;
}
export interface MapState {
  camera: Camera; flying: boolean; then: "1951" | "1924"; yearView: "1924" | "1951" | "today";
  divider: number; sheet: SheetState; overlay: Overlay; notice: string | null;
}
export interface MapController {
  getState(): MapState;
  subscribe(fn: (s: MapState) => void): () => void;
  flyTo(camera: Camera, opts: { reducedMotion: boolean }): void;
  setOverlay(o: Overlay): void; setThen(l: "1951" | "1924"): void; setYearView(y: MapState["yearView"]): void;
  setDivider(p: number): void; setSheet(s: SheetState): void; setNotice(n: string | null): void;
}
```

**Lot_Index size and build.** The PLUTO_Extract holds 42,550 Manhattan lots (verified). Of lots with a year, 5,688 are post-1950 and ~34,417 are ≤ 1950; 2,445 lots have no year, 485 no position, 348 addresses are duplicated, 21 carry a house-number range. A Lot_Entry is `{ bbl, year, approximate, conflict, lat, lon }` — about 60–70 bytes of JSON per key. With range expansion (one key per house number of the matching parity, ends differing by ≤ 40, same parity) the index is on the order of 40–45 k keys, roughly **2.8–3.3 MB** uncompressed — under the 4 MB cap (Req 19.9), and the builder exits non-zero if it exceeds 4 MB. The Lot_Index is read only on the server and never sent to the browser as a file (Req 19.11, 20.9).

The `Approximate_Year` rule: a `yearbuilt` at or before 1950 that is divisible by 5 is approximate (Req 19 glossary, Req 19.3, A6), consistent with PLUTO's coarse 1900/1910 estimates for old buildings; ~20,808 lots in this extract have a year divisible by 5, and those after 1950 are not flagged. Years after 1950 are always exact.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Each property is implemented by a single property-based test with `fast-check`, tagged `// Feature: nyc-map, Property N: <title>`, using `numRuns: QUICK ? 20 : 100` with the repository's `PROPERTY_QUICK`/`PROPERTY_SEED` pattern (Req 34.5). None touches the network, calls a model, or runs the Map_Engine (Req 34.4).

### Property 1: Line_Accounting partitions every shown line exactly once

*For any* shown Line_Match segment or Nearby_Household (any line range from first to last, any set of person lines, any suppressed lines, any Line_Status, any Geometry_Source), every line from the first to the last is placed in exactly one Line_Accounting category — Person_Row, withheld, No_Person_Line, Unread_Line, or person-that-cannot-be-shown — with no line uncategorised and no line in two categories, and no Line_Crop is emitted without a Person_Row or a statement beside it.

**Validates: Requirements 1.1, 1.2, 1.6**

### Property 2: `also_on` entries start at a written house number

*For any* sequence of Address_Lines across pages (with house numbers written on some lines and only carried forward on others, including runs continued across a page break), every `also_on` entry the page reader produces begins at a line whose house number was written on that line, and a run whose house number comes only from Carry_Forward produces no `also_on` entry.

**Validates: Requirements 2.1, 2.4**

### Property 3: The calm ledger fits its length caps

*For any* Ledger value (any ED count, sheet/page counts, Place_Label, failed count, and Duration_Estimate), the primary line is at most 40 characters and the single detail line is at most 48 characters.

**Validates: Requirements 4.1, 4.2, 4.4**

### Property 4: The tile proxy accepts exactly the valid, in-bounds addresses and otherwise makes no upstream request

*For any* request tuple (layer string, z, x, y strings, set of query-parameter keys), `validateTileRequest` returns `ok` if and only if the layer is an Aerial_Layer, z/x/y are Canonical_Integers with z in 11–18 and x,y in 0…2^z−1, the only query key is `v`, and the tile extent intersects the Manhattan_Tile_Bounds; and for every tuple it rejects, a fetch spy wrapping the proxy records zero upstream requests.

**Validates: Requirements 8.1, 8.2, 8.3**

### Property 5: TMS conversion is an involution and the upstream URL carries only validated integers

*For any* z in 11–18 and y in 0…2^z−1, `tmsY(z, tmsY(z, y)) === y`; and *for any* validated TileAddress, the upstream URL contains only the fixed root, the allowlisted Upstream_Layer string, and the decimal forms of z, x and `tmsY(z,y)`, and contains no other substring of the original request.

**Validates: Requirements 8.4**

### Property 6: The tone map is a pure per-pixel function with no seam

*For any* two source gray values that are equal, the toned output pixels are equal, computed by the same fixed per-pixel function with no use of any tile statistic — so two tiles that share a source pixel value produce the same output pixel, and adjacent tiles show no seam.

**Validates: Requirements 9.3**

### Property 7: Duotone output lies on the shadow→highlight line

*For any* Duotone output pixel, its colour lies within a tolerance of 3 per channel of the straight line from `#2E241B` to `#F3EDE1` (before JPEG encoding).

**Validates: Requirements 9.4**

### Property 8: The muted tone at most halves saturation

*For any* source pixel, the HSL saturation of its Muted_Tone output is at most half the saturation of the source pixel.

**Validates: Requirements 9.5**

### Property 9: A toned tile is a 256×256 JPEG within the size cap

*For any* decodable source tile of an Aerial_Layer, the toned output is a 256×256 `image/jpeg` of at most 45 KB.

**Validates: Requirements 9.1, 9.2**

### Property 10: The key never leaves the server

*For any* tile proxy response — including those for failing, rate-limited, slow, oversized and erroring upstream responses whose bodies, headers or error messages contain the key — no response header, no byte of the response body, and no log line contains the `NYC_API_KEY` byte sequence.

**Validates: Requirements 10.8**

### Property 11: The Lot_Index build is total over its input

*For any* set of PLUTO input records, the Lot_Index_Builder either writes at least one Lot_Key for a record or lists it in the report with exactly one reason, and the report's per-reason counts plus the count of written records equals the number of input records.

**Validates: Requirements 19.4, 19.6**

### Property 12: The Lot_Index build is deterministic

*For any* ordering of the same PLUTO input records, the Lot_Index_Builder writes a byte-identical Lot_Index with sorted keys and no timestamp.

**Validates: Requirements 19.7**

### Property 13: Lot_Index round trip

*For any* Lot_Key in the built Lot_Index, looking up the house number and street of the PLUTO record it came from returns that Lot_Entry.

**Validates: Requirements 19.8**

### Property 14: The Post_1950_Notice shows if and only if the building is after 1950

*For any* Lot_Match year-built value (including 1950, 1951, Approximate_Years and conflicts), the Post_1950_Notice is shown if and only if the `year` is greater than 1950 and `conflict` is false; and the notice always reads "in {year}" with the exact year, never "around" or "about", because `approximate` is true only for a year at or before 1950.

**Validates: Requirements 20.4, 20.3**

### Property 15: The Summary_Heading and Address_Phrase follow their rules

*For any* displayed-person count, the Summary_Heading writes the count as a word for two to twenty and as digits above twenty (and "One person" for one); and *for any* submitted address, the Address_Phrase spells out only a leading direction letter and a trailing street type and leaves every other token unchanged.

**Validates: Requirements 18.2**

### Property 16: The Divider width is proportional and monotonic

*For any* Divider position 0–100 and visible map width, the Then_Layer area width equals the position times the width divided by 100 to within 1 px, and never decreases as the position increases.

**Validates: Requirements 21.8**

### Property 17: The Hero_Image and the live map align

*For any* Viewport size at the two breakpoints, the Home_Camera placement arithmetic maps each of the two committed reference ground points to the same screen position in the Hero_Image and in the live map to within 2 px.

**Validates: Requirements 29.4**

### Property 18: No search-flow state renders a choice control other than the Map_Controls

*For any* Search_Flow state on the Map_App, the rendered output contains no radio group, select, button list or selectable outline that acts as a Choice_Control, except the Map_Controls (identified by their role and accessible name).

**Validates: Requirements 17.12, 33.4**

## Error Handling

| Surface | Condition | Behaviour |
|---|---|---|
| Tile_Proxy | invalid layer/coord/query | HTTP 404 `{"error":"not_found"}`, no upstream request (Req 8.2) |
| Tile_Proxy | tile outside Manhattan_Tile_Bounds | HTTP 404 `not_found`, no upstream request (Req 8.3) |
| Tile_Proxy | wrong method | HTTP 405 (Req 8.5) |
| Tile_Proxy | upstream error / non-200,404,429 / >1 MB / undecodable | 200 Fallback_Tile, `max-age=60`, `X-Tile-Fallback: 1`, log `tile_upstream_error`/`tile_decode_failed` (Req 10.1) |
| Tile_Proxy | upstream 429 | 200 Fallback_Tile, `max-age=60`, log `tile_upstream_rate_limited`, no retry (Req 10.2) |
| Tile_Proxy | upstream 404 | 200 Fallback_Tile, `max-age=86400`, log `tile_upstream_no_imagery` (Req 10.3) |
| Tile_Proxy | timeout > 8 s | 200 Fallback_Tile, `max-age=60`, log `tile_upstream_timeout` (Req 10.4) |
| Tile_Proxy | key unset, fixtures off | 200 Fallback_Tile, `no-store`, log `tiles_unconfigured` (Req 10.5) |
| Tile_Proxy | fixtures on, tile missing | 200 Fallback_Tile, `X-Tile-Fallback: 1`, log `tile_fixture_missing` (Req 11.2) |
| Tile_Proxy | `READER_FIXTURES=1` + `VERCEL_ENV=production` | HTTP 503, log `fixture_refused` (Req 11.3) |
| Lot_Route | missing/overlong param (house > 12, street > 80) | HTTP 400, no network, no model (Req 20.1) |
| Lot_Route | no matching lot | HTTP 200 `{"lot":null}`, `max-age=86400` (Req 20.1) |
| MapIsland | Map_Chunk load fail / no WebGL | keep Hero/`--ink` ground, Map_Notice, Panel keeps working, no error page (Req 14.5, 14.6) |
| MapIsland | ≥ half Then_Layer tiles are Fallback_Tiles | show the tile Map_Notice; remove when share drops below half (Req 14.4) |
| Lot_Index_Builder | index > 4 MB uncompressed | exit non-zero, write no Lot_Index (Req 19.9) |
| Tile_Recorder | would exceed 900 tiles or 12 MB | exit non-zero, write nothing (Req 11.5) |
| Hero_Builder | a size cap unreachable at min quality | fail with a clear message (Req 29.1) |

A map failure never changes the Search, its Lookup_Outcome or the Panel content (Req 14.6). In this table a Tile_Proxy lifetime `max-age=N` means `Cache-Control: public, max-age=N, s-maxage=N` plus `CDN-Cache-Control: public, max-age=N` (Req 10.1–10.4), as in the Fallback_Tile table above. The Tile_Proxy answers every validated request with an image, never an HTML error page, stack trace or upstream body (Req 10.6), and logs only a Tile_Log_Code, the layer, z, the upstream status when present, and elapsed ms (Req 10.7).

## Testing Strategy

**Dual approach.** Property-based tests cover the universal guarantees above; example-based and integration tests cover concrete behaviours, fixtures, infrastructure and visual states. Property-based testing IS appropriate here because the tile proxy validation, the TMS conversion, the tone map, the Lot_Index build, the Post_1950 rule, the ledger/heading formatting, the divider arithmetic and the line-accounting partition are all pure functions over large input spaces. It is NOT used for the Map_Engine itself, camera animation, tile toning visuals beyond the pure LUT, the CDN/Vercel behaviour, Lighthouse scores, axe or the bottom-sheet gestures — those are integration/e2e or tooling checks.

**Property tests (fast-check, ≥ 100 iterations, `PROPERTY_QUICK` → 20).** The 18 properties above. The required ones (Req 34.1, 34.2): Tile_Proxy validation/allowlist (P4) with a fetch spy, TMS conversion (P5), key secrecy (P10), per-pixel toning (P6), Lot_Index determinism (P12), totality (P11) and round trip (P13), after-1950 (P14), Line_Accounting (P1), the `also_on` rule (P2), the Divider monotonic width (P16), and the Hero_Image alignment arithmetic (P17). Sharp-backed properties (P6–P9) cap iterations low to stay within the 5 s budget (Req 6.4). Each tagged `// Feature: nyc-map, Property N: <title>`.

**Unit / example tests (Req 34.3).** Each Tile_Proxy failure case of Req 10.1–10.5; the Fixture_Mode tile rules of Req 11; the 405 and query-rejection cases; the Lot_Route 200/400/cache; the Post_1950_Notice texts (record vs not-found, always the exact year); the Summary_Heading/Address_Phrase examples; the Person_Disclosure; the Year_Switch; the Compare_Slider keys; the Bottom_Sheet keys; the Ledger_Line lengths on the fixed scenarios; the committed Lot_Index lookups (74 E 7th St → 1897, 92 E 7th St → 2009, Req 19.10); the fixture-manifest SHA/secret-string checks (Req 11.7); the carry-over examples (lines 11–14 of the `found` fixture, Req 1.4; a page-break run adding no `also_on`, Req 2.4; the partial figures stated once, Req 3.3; the geometry-snapshot equality, Req 6.2). None makes a network request or a model call; the Component_Test setup fails any test that calls `fetch` on `api.nyc.gov` (Req 11.8, 34.4); the Map_Engine runs nowhere — map logic under test is pure or uses a stub (Req 34.4).

**MCP tests (Req 32.4).** `get_year_built` for 74 E 7th St (1897), 92 E 7th St (2009) and a no-lot address; the protocol smoke test lists five Tools.

**End-to-end (Playwright, Fixture_Mode with the Fixture_Tile_Set, both Viewports 390 and 1440, Req 35).**

- Flows (Req 35.1): search 74 E 7th St → Flight → Landing_Camera with the 31-533 overlay and the Pin → Record_Panel "Ten people lived at 74 East 7th Street."; the Compare_Slider by keyboard, pointer drag and Layer_Tags; the Year_Switch to 1924 and TODAY; a Direct_Load of `/record/manhattan/74-E-7th-St` with no resolve/lookup/scan/read request and no Flight; the Map_Exhibition with its Street_Index; the Bottom_Sheet at 390 px by touch drag and keyboard; the `post_1950` scenario showing "This building went up in 2012, after the census." first (331 E 6th St).
- States (Req 35.2): `not_found_nearby`, `partial`, `erased_w63`, `not_placed`, `not_covered`, each Service_State and the Offline demo on Map_Home at both Viewports, each asserting no Choice_Control is rendered.
- Tile outage (Req 35.3): a local `page.route` returns Fallback_Tiles; assert the Req 14.4 Map_Notice and an unchanged Record_Panel.
- Reduced motion (Req 35.4): camera reaches the Landing_Camera within one animation frame of the Resolve_Response and no tile fade runs.
- Lazy loading (Req 35.5): Map_Home requests no Map_Chunk file before the first Map_Intent; no Tile_Proxy response in any flow is HTTP 404.
- No request leaves the local server (Req 35.6, experience Req 28.6).
- Screenshot_Set (Req 35.7): the named set at 390 and 1440 (plus the three sheet states at 390 only).
- Fixture_Data (Req 35.8): a `post_1950` Fixture_Scenario for 331 E 6th St, Manhattan (resolve + reader from committed data and the recording, no invented Person_Record), with the Fixture_Tile_Set covering its Landing_Camera.

**Tooling checks (Req 29, 36).** The Budget_Check adds Map_Home, the Map_Record and the Map_Exhibition at a 170 KB first-load gzip cap and fails if any first-load chunk contains the Map_Engine; it measures the Map_Chunk separately (≤ 300 KB JS, ≤ 12 KB CSS gzip) (Req 29.6, 29.7). The Lighthouse_Check uses the per-page floors of Req 29.8–29.10 (Home: 100 targets, performance floor 98, LCP < 1.8 s, CLS 0; cached Map_Record: performance floor 94, CLS 0; Map_Exhibition: performance floor 90, CLS 0), printing Total Blocking Time and Map_Chunk main-thread time per page (Req 29.11). The E2E_Suite measures first-Map_Intent-to-first-live-frame on Map_Home at 1440×900 and fails above 1.5 s (Req 29.13). CLS is exactly 0 on Map_Home, the Map_Record and the Map_Exhibition: the E2E_Suite sums `layout-shift` entries with a `PerformanceObserver` (deterministic) and requires exactly 0; when a page measures above 0 the run reports the shifting element, and the floor is never loosened (Req 29.12).

**Checkpoints (Req 36).** Each task group ends with: `bash scripts/regression-check.sh` passing in ≤ 50 s (≤ 42 s after group 1), `bash scripts/e2e.sh` passing (Budget_Check + Lighthouse_Check + screenshots at both Viewports reviewed once), and, when the page reader changed (group 1), `.venv/bin/pytest -q` and the Reader_Harness baseline passing unchanged. No checkpoint calls the Anthropic API or the Upstream_Tile_Service; the Tile_Recorder run (approved) is made by the coordinator, and any paid call waits for the owner's approval (Req 36.1–36.4).
