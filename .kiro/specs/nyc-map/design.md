# Design Document: nyc-map

## Overview

`nyc-map` turns the Manhattan side of the Web_App into **1950 New York**: a full-screen aerial map in the style of a premium map app, set in 1950. A visitor can wander it freely, read the 1950 street and neighbourhood names, tap any lot or landmark, and ask who lived there in April 1950. The census household stays the richest card: a dark side panel (desktop) or bottom sheet (mobile) holds the record. The feature is built on the `experience` spec as it stands after group 12 (commit `d969262`) and reuses its reader, resolver, record and answer components unchanged inside the Panel.

The feature stays additive at the server boundary. The resolver, the reader and every existing `/api/*` route keep their contracts. The one reader change is small (Requirement 2, the `also_on` rule). The new server code is:

- one tile route (`/api/tiles/{layer}/{z}/{x}/{y}`) that adds the NYC key server-side, tones each tile once with `sharp`, and lets the CDN cache it for a year;
- one lot route (`/api/lot?house=&street=`) that reads the committed year-built index;
- one place route (`/api/here?lat=&lon=` or `?bbl=`) that answers a Reverse_Lookup from the same index, the outlines and the committed Map_Data server copies;
- a Server_Rendered_Record extension that reads the Lot_Index so a Direct_Load shows the Post_1950_Notice with no client request.

Everything else is client UI behind a lazily imported map island, offline builders (the Lot_Index_Builder, the Hero_Builder, the Street_Label_Builder, the Vanished_Street_Builder, the District_Set builder, the Landmark_Builder and the Glyph_Builder), one coordinator-run recorder (the Tile_Recorder) and test tooling.

### Amendment of 25 Nov 2026: what changed in this design

The amended requirements make the map something a person explores (Requirements 37 to 55). This design version changes four earlier decisions and adds the explore features:

1. **Labels move from DOM to MapLibre symbol layers** with glyphs built offline from our own OFL fonts and served from our origin (A11, Q24). The Pin_Tag, Layer_Tags and Map_Notices stay DOM.
2. **The then-and-now split uses two stacked MapLibre instances** (`then` and `today`), each carrying the raster layer of its side and identical vector and label layers, replacing two instances with DOM labels. With the same camera, viewport size and style, MapLibre places the labels identically on both, so they coincide at the Divider. Section 10 gives the reasons (second coordinator round, answer 6, 25 Nov 2026).
3. **The Map_App routes share one layout** (`app/src/app/(map)/layout.tsx`) that holds the map island, so moving between Map_Home, a Map_Record and a card keeps the same map, camera and loaded data.
4. **The Map_Street_Labels of Requirement 13.7 and 13.8 are gone**; every Label_Eligible street gets a Street_Label (Requirement 40).

New parts: the Street_Name_Table check and the label builders in `pipeline/`, the Map_Data files under `app/public/map-data/`, the Map_Glyphs under `app/public/map-glyphs/`, the Here_Route with its Reverse_Grid, the Place_Card, the What_Is_Here_Control, the Neighbourhood_Labels, the Landmark_Table validator and builder, the Landmark_Card, the Landmarks_In_View list, the Camera_URL and the Layers_Control.

### What this design decided (and why)

| Decision | Choice | Why |
|---|---|---|
| Map engine | MapLibre GL JS `6.18.0`, pinned exact, dynamic-imported | Open source, no account, no paid service (Req 7.1). `6.18.0` is the newest release at least two weeks old. Code is written against its typings in `node_modules`. If it exceeds the 300 KB Map_Chunk_Budget (Req 29.7) or blocks a required feature, the executing task falls back to `5.24.1` and reports why. |
| Map labels | MapLibre **symbol layers**: `symbol-placement: line` for Street_Labels, Vanished_Street names and edge District_Labels; `point` for Neighbourhood_Labels, Landmark_Markers and interior District_Labels | Hundreds of line-placed labels need the engine's collision, line placement and upright rotation (A11). DOM labels projected each frame would cost main-thread time on every pan and break the 100 ms long-task rule (Req 29.15). |
| Glyphs | Two font stacks, `plex-mono-500.<sha8>` and `inter-tight-600.<sha8>`, range `0-255.pbf` only, generated offline by `app/scripts/build-glyphs.ts` (opentype.js + pbf, both pinned dev dependencies) from the latin-subset WOFF files (weights 500 and 600) of the pinned, OFL-licensed `@fontsource/ibm-plex-mono` and `@fontsource/inter-tight` dev dependencies, served from `/map-glyphs/` | No third-party host (Req 7.2, 42). Two stacks keep the Home_Camera transfer under 250 KB (Req 54.3). The hash in the stack name lets the files be cached as immutable, although MapLibre's URL template fixes the `{range}.pbf` file name. |
| Then-and-now | **Two synced MapLibre instances**: `then` (bottom, Then_Layer raster, owns input) and `today` (top, raster, clipped by `clip-path` to the right of the Divider, no input), both with identical vector and label layers | Same camera, viewport size and style give identical label placement on both maps, so labels coincide across the hard, pixel-aligned split (Req 13.10, 40.5) at about 47 MB of phone drawing buffers against about 71 MB for three instances. Group 13 checks for a seam; section 10 gives the fallback. |
| Street-line data | **GeoJSON** FeatureCollections, content-hashed, loaded by URL into MapLibre GeoJSON sources so the worker fetches, parses and tiles them | Fits the budgets (Req 39.3, 54.1) with no new runtime package and no native tile tool. PMTiles and static vector tiles are weighed in section 15. |
| Map_Data builders | Python in `pipeline/`, next to `build_map_tiles.py` and `build_outlines.py` | They need the TIGER shapefile reader (`tiger_test.read_shp`), the outline builder's Side matcher, `street_key.py`, `block_rule.py` and `corners.py`, which exist only in Python. Their properties run under pytest and Hypothesis inside the Regression_Check. |
| Reverse lookup | Server-side `/api/here` over an in-memory **Reverse_Grid** of 39,903 Lot_Points in 100 m cells, built on first request | The Lot_Index (about 3 MB) never reaches the browser (Req 19.11). A 50 m query reads at most 3 × 3 cells. |
| Map routes | A route group `(map)` with one shared layout that mounts the map island | Client navigations between `/`, `/record/manhattan/<slug>` and `/erased/san-juan-hill` keep the live map, its camera and its loaded Map_Data (Req 15.7, 44.9). |
| Tile caching | Tone once, `Cache-Control: public, max-age=31536000, s-maxage=31536000, immutable` plus `CDN-Cache-Control`, keyed by `v=<Tone_Version>`; Fallback_Tiles cached 60 s to 24 h by failure kind | A toned tile is a pure function of (layer, z, x, y, Tone_Map). Vercel caches a function response at the CDN only when `s-maxage` or `CDN-Cache-Control` is present. Repeat lookups cost $0. |
| First paint | A committed, pre-toned 1951 **Hero_Image** painted before the Map_Chunk loads | Home LCP is a photograph of at most 70 KB, not the engine (Req 14.1, 29.1 to 29.3). |
| Year built | A committed, deterministic **Lot_Index** from PLUTO 26v3, read only on the server | Honest "this building went up after the census" with no PLUTO in the browser (Req 19, 20). |
| Post-1950 fixture address | **331 E 6th St** (PLUTO lot `1004480040`, `yearbuilt` 2012) | It resolves to the recorded ED 31-533; 92 E 7th St falls in the unrecorded ED 31-549/31-551 (A8, Q14). |

### Coordinator decisions (formerly open points)

1. **Steering vs. the mock (A1, Q1). Decided.** `design-system.md` and `tech.md` describe the map pages (commit 1b12431). On the Map_App pages the mock wins.
2. **Post-1950 fixture address (Q14). Decided.** 331 E 6th St.
3. **Name order (A2, Q2). Decided.** `Surname, Given`.
4. **Coordinator answers 1 to 7 (25 Nov 2026).** Req 5.3 waived as a gate; the Regression_Check limit is 45 s from group 2 on with a 50 s hard cap (Req 6.5, 36.1); Line_Accounting coverage comes from the Household_Fixture `transcribed_lines` (Req 1.7); unread and no-person crops carry captions (Req 18.12); the Lot_Route is CDN-cached (Req 20.1); the measured PLUTO counts replace the estimates at the data checkpoint (Req 19.13).

### Decisions for open questions Q24 to Q40

This headless run adopts the default of every open question as the design decision.

| Q | Decision in this design | Section |
|---|---|---|
| Q24 Label rendering | Symbol layers with self-hosted Map_Glyphs; Pin_Tag, Layer_Tags, Map_Notices stay DOM. Small caps become capitals with `text-letter-spacing`. The coordinator updates the `design-system.md` Maps bullet (Req 33.6). | 5 |
| Q25 Avenue of the Americas | TIGER "6th Ave" and "Ave of the Americas" both label "Avenue of the Americas" with no today part. The Alias_Table stays as is. | 15.2 |
| Q26 Uncertain streets | Label only Label_Eligible streets; the builder report lists the "inside the outlines only" names for coordinator review. | 15.2 |
| Q27 Reverse_Radius | 50 m to the lot centroid, nearest within it, none otherwise. | 16 |
| Q28 Post-1950 superblocks | The Place_Card shows today's lot, the after-1950 sentence and the Place_Action for that address. | 17 |
| Q29 Range lots | Heading shows the range; the Place_Action searches the lowest number and says so. | 17 |
| Q30 Neighbourhood on the card | Nearest Neighbourhood point within 1,500 m, shown as "(nearest named area)". | 18 |
| Q31 Non-numbered vanished streets | Not drawn; reported as `no_geometry_source`. | 15.3 |
| Q32 San Juan Hill blocks | A block is drawn only when an adjacent 1950 Side names its street; the checkpoint reviews the list. | 15.3 |
| Q33 Landmark data before it is committed | Layer built and tested on generated tables; shipped Landmark_Set empty until `data/ref/landmarks_1950.json` is committed; landmark E2E flows wait for the Landmark_Fixture. | 18 |
| Q34 Glyph tool | `app/scripts/build-glyphs.ts` with `opentype.js` and `pbf`, pinned exact dev dependencies; it reads the latin-subset WOFF files of the pinned `@fontsource/ibm-plex-mono` (500) and `@fontsource/inter-tight` (600) dev dependencies; no TTF is committed (second coordinator round, answer 2). | 5.3 |
| Q35 Where the Camera_URL appears | Map_Home, Map_Records and the Map_Exhibition; a card opened on a record pushes one entry to `/`. | 19 |
| Q36 Copy-link button | A "Share" button on the Place_Card, the Landmark_Card and the Record_Panel copies the Camera_URL (second coordinator round, answer 14). | 19 |
| Q37 Regression budget | 45 s target kept, up to the 50 s hard cap without asking, measured time always reported; sharp-backed and builder properties at 20 runs or fewer under `PROPERTY_QUICK=1`; builder properties use small generated inputs, never the full TIGER files. | Testing Strategy |
| Q38 Landmark notes | The validator rejects unknown fields; the coordinator reviews notes for private individuals and race wording. | 18 |
| Q39 Default layers | All four on; districts faint from zoom 14. | 20 |
| Q40 Landmarks_In_View on records | At the Panel foot, below the Report_Link. | 18.6 |

### Assumptions carried from the requirements

A3 (four rows then a disclosure), A4 (lazy-load timing differs between Map_Home and Map_Record), A5 (Lot_Index matches by address only), A6 (a year at or before 1950 divisible by 5 is approximate), A7 (Boston kept, unfeatured), A9 (Washington St multi-place left as is), A10 (north-up, no rotation, no pitch), A11 (symbol layers with own glyphs), A12 (no drawn street line under a Street_Label, except Vanished_Streets), A13 (label only Label_Eligible streets), A14 (Reverse_Lookup by lot centroid), A15 (`replaceState` for camera, one `pushState` when leaving a record for a card), A16 (the coordinator compiles the Landmark_Table). All are reflected below.

### Findings from the repository that shaped this version (checked 25 Nov 2026)

- `app/package.json` already has `flatbush` 4.7.0 (used by `lib/resolver/dataset.ts` for outline lookup), `sharp` 0.35.5 and `fast-check` 4.11.0. `maplibre-gl` is not installed yet. The Here_Route reuses the resolver dataset's Flatbush outline index for point-in-polygon and needs no new package.
- The fonts are loaded with `next/font/google` in `app/src/app/layout.tsx` (Inter Tight, IBM Plex Mono 400, Instrument Serif 400). Only `InstrumentSerif-Regular.ttf` and its `OFL.txt` are committed under `app/src/assets/fonts/`. The Glyph_Builder reads no committed TTF: it reads the latin-subset WOFF files of IBM Plex Mono 500 and Inter Tight 600 from the pinned `@fontsource/ibm-plex-mono` and `@fontsource/inter-tight` dev dependencies, which ship the OFL texts (N2, decided by the second coordinator round, answer 2).
- The Python venv has `pyshp`, `hypothesis` and `pillow`, and no `fonttools`, `shapely` or vector-tile encoder. That rules out a Python glyph builder and a Python MVT writer without new dependencies.
- PLUTO writes `74 EAST 7 STREET`. The Street_Normalizer `normalize()` gives core `7` for it and core `7th` for "E 7th St", so the two do not match by `normalize()` alone. The reader's `keyOf()` in `lib/reader/match.ts` (`normalize(canonicalStreet(...))`, ordinal removal, decision D3) gives the same key for both. The Lot_Key therefore uses `keyOf()`, which is the existing normalizer path (Req 19.2), and the Display_Address puts the ordinal back with the Suggestion formatter's ordinal rule (`lib/ui/suggest.ts`, experience Req 4.4).
- `pipeline/build_map_tiles.py` already reads TIGER edges and featnames for Manhattan, simplifies with Douglas-Peucker and writes hashed JSON with sorted keys and no timestamp. The new label builders follow the same pattern and share its readers.
- `next.config.ts` already sets immutable headers for hashed `/map/*.json` and lists the `data/` files each route traces. The new routes and folders are added there in the same style.
- `lib/ui/lineAccounting.ts` and `ledgerLines()` with the 40 and 48 character caps already exist from group 1 work.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    Layout["(map) layout: MapShell"] --> Panel[Panel / BottomSheet]
    Layout --> Island[MapIsland, dynamic import]
    Panel --> SA[SearchApp reused]
    SA --> Orc[Lookup_Orchestrator reused]
    Orc -->|POST| RES[/api/resolve/]
    Orc -->|POST| RDR[/api/reader/lookup, scan, read/]
    Panel -->|GET| LOT[/api/lot/]
    Panel -->|GET place card| HERE[/api/here/]
    Island -->|GET tiles| TP[/api/tiles/layer/z/x/y/]
    Island -->|GET, lazy| MD[(/map-data/*.sha8.geojson)]
    Island -->|GET, lazy| GL[(/map-glyphs/stack.sha8/0-255.pbf)]
    Island <--> Ctl[MapController store]
    Panel <--> Ctl
  end
  subgraph Server[Next.js route handlers, Node runtime]
    TP --> Tone[lib/tiles/tone.ts sharp]
    TP --> Up[(NYC GeoServer TMS)]
    TP -. READER_FIXTURES=1 .-> Fix[(app/tests/fixtures/map-tiles)]
    LOT --> LI[(app/data/lot_index.json)]
    HERE --> Grid[Reverse_Grid in memory]
    Grid --> LI
    HERE --> DS[resolver dataset: outlines + Flatbush]
    HERE --> SC[(app/data: landmarks, vanished, rename extents)]
    SSR["(map)/record/manhattan/[slug]/page.tsx"] --> LI
    SSR --> CR[cachedRecord reused]
  end
  subgraph Offline[Offline builders, committed outputs]
    TIGER[(data/tiger edges + featnames)] --> SLB[pipeline/build_street_labels.py]
    SNT[(data/ref/street_names_1950.json)] --> SLB
    OUT[(data/outlines/manhattan.geojson)] --> SLB
    OUT --> DSB[pipeline/build_district_set.py]
    TIGER --> VSB[pipeline/build_vanished_streets.py]
    BR[(data/ref/manhattan_block_rule.json)] --> VSB
    LT[(data/ref/landmarks_1950.json)] --> LB[pipeline/build_landmarks.py]
    TIGER --> LB
    TTF[(node_modules/@fontsource ibm-plex-mono 500 + inter-tight 600 latin WOFF, OFL)] --> GB[app/scripts/build-glyphs.ts]
    SLB --> MD
    DSB --> MD
    VSB --> MD
    LB --> MD
    GB --> GL
    VSB --> SC
    LB --> SC
    SLB --> SC
  end
  Tone --> CDN[(Vercel CDN)]
```

The Map_App is three screens that share one layout and one live map:

- **Map_Home** at `/`: Map_View at the Home_Camera (or the Camera_URL camera) in Explore_Mode, Panel with the Home_Card and the Landmarks_In_View. Replaces the reading-room Home.
- **Map_Record** at `/record/manhattan/<slug>`: Map_View at the record's Landing_Camera (or the Camera_URL camera), Record_Panel.
- **Map_Exhibition** at `/erased/san-juan-hill`: Map_View framed on San Juan Hill, Exhibition_Text and Street_Index in the Panel.

Boston Record_URLs and `/erased/west-end` keep their experience-spec layout under the root layout and are never linked from the Map_App.

### Route layout

```
app/src/app/
  (map)/layout.tsx                         MapShell: Panel slot + MapBackdrop + MapIsland mount (client boundary)
  (map)/page.tsx                           Map_Home (static, prerendered)
  (map)/record/manhattan/[slug]/page.tsx   Map_Record (Server_Rendered_Record when cached)
  (map)/erased/san-juan-hill/page.tsx      Map_Exhibition (revalidated hourly, as now)
  record/[city]/[slug]/page.tsx            Boston records only (manhattan handled by the static segment above)
  erased/[hood]/page.tsx                   west-end only
```

A static segment (`manhattan`, `san-juan-hill`) wins over the dynamic one, so the URLs are unchanged. The executing task checks the route-group and segment-priority rules of the installed Next.js 16.4.6 in `node_modules/next/dist/docs/` before moving the pages (`app/AGENTS.md`), and keeps the old dynamic pages answering the same URLs if the installed version resolves them differently (new question N5).

### The SSR panel and the hydrated map

The Panel is the product; the map is a picture of it (Req 27). The Panel is always server-rendered and hydrated first, and the Map_Engine attaches afterwards:

1. The page's server component renders the Panel content (brand line, Map_Search_Field markup, Home_Card, Record_Panel or Exhibition_Text). For a Map_Record it renders the full Record_Panel through the reused `cachedRecord` path plus the Lot_Index read (Req 20.9, 23.1). This is the accessible truth and the Largest Contentful Paint element on records.
2. **MapBackdrop** paints at once: the Hero_Image on Map_Home, or the `--ink` ground with film grain on a Map_Record and the Map_Exhibition (Req 14.1). It reserves the full viewport, so CLS stays 0.
3. **MapIsland** is a `next/dynamic` client component (`ssr: false`) in the shared layout. It imports MapLibre and the map code (the Map_Chunk), creates the two map instances and cross-fades the live map in when the first frame with the Then_Layer tiles is ready (Req 14.2). Because it lives in the layout, a client navigation between map routes keeps it mounted.
4. The MapIsland and the Panel talk through one client store, **`MapController`** (a small observable module, not React context across the island boundary). It carries the camera target, the Search overlays, the explore state (open card, layer toggles), the Then_Layer, the Divider and the Sheet_State. The Panel writes intents; the island reads them and drives MapLibre; the island writes map events (tap, camera stop, data errors) that the Panel reads. The map never drives the answer (Req 17.12, 17.15, 22.7, 53.3).

```mermaid
stateDiagram-v2
  [*] --> backdrop: SSR panel + Hero or ink
  backdrop --> idleHome: Map_Home, waiting for Map_Intent
  backdrop --> loadingRecord: Map_Record, Exhibition, or Home with Camera_URL, after panel LCP
  idleHome --> live: Map_Intent, import Map_Chunk, first frame
  loadingRecord --> live: import Map_Chunk, first frame, no Flight
  live --> exploring: pan, zoom, tap (Explore_Mode)
  exploring --> card: tap or What's here or Camera_URL card
  card --> exploring: close or Escape
  card --> flying: Place_Action starts the Search
  live --> flying: Search resolves with a position
  exploring --> flying: Search submitted
  flying --> landed: camera at Landing_Camera, overlays, pin
  landed --> exploring: visitor pans or taps (record stays in the Panel)
  live --> webglFail: no WebGL or chunk error, keep backdrop + Map_Notice
```

### When the Map_Chunk and the Map_Data load (A4, Req 29.5, 39.4, 54.2)

- **Map_Chunk on Map_Home:** on the first **Map_Intent** only (pointer down, pointer move, wheel or touch start over the Map_View or the Hero_Image; focus or input in the Map_Search_Field; any key press; a Search submit). An untouched Home never parses MapLibre.
- **Map_Chunk on Map_Home with a Camera_URL, on a Map_Record and on the Map_Exhibition:** after the Panel's Largest Contentful Paint (a `PerformanceObserver` for `largest-contentful-paint` plus one `requestIdleCallback`, with a `load` plus rAF fallback).
- **Map_Data and Map_Glyphs:** never with the chunk. `lib/map/dataGate.ts` decides each file from (first live frame drawn, layer toggles, current zoom, already requested), with the first zooms of Req 54.2: Landmark_Set at 11, Avenue_Label_Set at 13, District_Set at 13.5, Vanished_Street_Set at 14, Street_Label_Set at 14.5. Glyph files are requested by MapLibre itself only when a label that needs them is first placed. A Search's District_Overlays use the Resolve_Response geometry and need no Map_Data file.

### Carry-over group (Requirements 1 to 6), done first

The first task group lands the six experience group-12 fixes before any map code. Section 9 designs them.

### Implementation groups

Requirement 36.6 puts the explore features in the same groups as the map island and Map_Home, and the Lot_Index additions in the data foundations group. The groups follow the numbering of `tasks.md`; the explore work is added to groups 2, 5 and 6.

| # | Group | Delivers | Visible check |
|---|---|---|---|
| 1 | Carry-over (R1 to R6) | Line_Accounting, `also_on` fix, partial de-dup, calm ledger, lazy answer chunks, geometry snapshot | Regression at most 42 s |
| 2 | Data foundations (R19 incl. 19.12 to 19.14, bounds) | PLUTO fetch, Lot_Index_Builder with `keyOf()`, Lot_Point grouping, Display_Address, Reverse_Grid, Manhattan_Tile_Bounds | `/api/lot` 74 E 7th St gives 1897; grid equals brute force |
| 3 | Tile proxy (R8 to R10) | `/api/tiles`, `lib/tiles/*` | A toned 1951 tile |
| 4 | Fixture tiles and Hero (R11, R29.1 to 29.4) | Tile_Recorder dry plan (with the Landmark_Fixture camera listed apart, Req 11.9), Hero_Builder | Fixture_Mode serves committed tiles |
| 5 | Map island, style, overlays and map data (R7, R12 to R14, R37 to R42, R46 to R49, R53, R54) | `(map)` layout, two map instances, style with symbol layers, Street_Name_Table check, Street_Label_Builder, Vanished_Street_Builder, District_Set builder, Glyph_Builder, Landmark validator and builder, Neighbourhood_Labels, Landmark_Markers, Layers_Control, data gate | Explore z13 and z16 screenshots with 1950 names |
| 6 | Map_Home, search, record panel and explore cards (R15 to R18, R43 to R45, R50 to R52, R55) | Home_Card, Map_Search_Field, Flight, Record_Panel, `/api/here`, Place_Card, What_Is_Here_Control, Landmark_Card, Landmarks_In_View, Camera_URL, answer-screen fixes | Tap 74 E 7th St lot, then the record |
| 7 | Record_URL direct load and share card (R23) | Direct_Load at the Landing_Camera or Camera_URL | No resolve on a cached record |
| 8 | Year built in the panel (R20) | Post_1950_Notice, facts line, Place_Card year text | 331 E 6th St notice first |
| 9 | Then and now, year switch (R21, R22, R28) | Compare_Slider over two instances, Year_Switch, Compare_Action | Divider through a landmark |
| 10 | Mobile bottom sheet (R26) | Sheet states, cards in the sheet | 390 px sheet screenshots |
| 11 | San Juan Hill on the map (R24) | Map_Exhibition, explorable, Back to San Juan Hill | Exhibition over Lincoln Center |
| 12 | Accessibility, motion, attribution (R27, R28, R31) | Focus order, crosshair, credits | axe zero violations |
| 13 | Performance (R29, R54) | Budget_Check and Lighthouse additions, label timing, long tasks | Budgets green |
| 14 | census-mcp and cross-spec notes (R32, R33) | `get_year_built`, amendment notes | Five MCP tools |
| 15 | Final E2E and screenshots (R35, R36) | Full flow and screenshot pass | `scripts/e2e.sh` green |

## Components and Interfaces

### File layout (new or changed)

```
app/
  src/app/
    (map)/layout.tsx, (map)/page.tsx, (map)/record/manhattan/[slug]/page.tsx, (map)/erased/san-juan-hill/page.tsx   NEW (see Route layout)
    record/[city]/[slug]/page.tsx          CHANGED: Boston only
    erased/[hood]/page.tsx                 CHANGED: west-end only
    api/tiles/[layer]/[z]/[x]/[y]/route.ts NEW: Tile_Proxy (Node runtime)
    api/lot/route.ts                       NEW: Lot_Route (Node runtime)
    api/here/route.ts                      NEW: Here_Route (Node runtime)
  src/components/map/
    MapShell.tsx                 layout shell: Panel slot + MapBackdrop + MapIsland mount point
    MapBackdrop.tsx              Hero_Image <picture> or --ink ground + <Grain>; reserves the viewport
    MapIsland.tsx                "use client", dynamic target: owns the two MapLibre instances
    Panel.tsx / Panel.module.css desktop 424 px column; delegates to BottomSheet below 900 px
    PanelRouter.tsx              chooses the Panel view from the page content and MapController.card
    BottomSheet.tsx              peek/half/full snap, drag, keyboard, transform-only
    MapSearchField.tsx           Suggestion_Combobox wrapper, Manhattan-only
    HomeCard.tsx                 h1, lede, Try_Chip, San Juan Hill door, How_It_Works link
    RecordPanel.tsx              Panel_Eyebrow, Summary_Heading, Post_1950_Notice, households, foot
    PersonDisclosure.tsx         "Show the other N on this sheet"
    PlaceCard.tsx                NEW: Place_Card states (pending, lot, no lot, outside, error)
    LandmarkCard.tsx             NEW: Landmark_Card with the Compare_Action
    ShareButton.tsx              NEW: "Share" button, copies the Camera_URL (clipboard, read-only field fallback)
    LandmarksInView.tsx          NEW: text list, throttled
    LayersControl.tsx            NEW: button + fieldset of four checkboxes
    WhatsHere.tsx                NEW: What_Is_Here_Control + crosshair
    PinTag.tsx                   DOM Pin_Tag, positioned from the `then` map
    CompareSlider.tsx, YearSwitch.tsx, MapNotice.tsx, AttributionLine.tsx, ZoomButtons.tsx
  src/lib/map/
    style.ts                     the two StyleSpecifications (identical vector and label layers; glyphs on both once stacks exist; no sprite)
    layers.ts                    NEW: every vector and symbol layer spec, layer order, sort keys (pure)
    controller.ts                MapController observable
    camera.ts                    Landing_Camera, Home_Camera, compare and card camera math (pure)
    bounds.ts                    Manhattan_Tile_Bounds constants + recompute (pure)
    sync.ts                      NEW: leader/follower camera sync of the two instances
    dataGate.ts                  NEW: which Map_Data file to request now (pure)
    dataManifest.json            NEW: committed { district, avenues, streets, vanished, landmarks, landmarks_fixture, glyphs } file names
    icons/*.svg + icons.ts       NEW: at most 16 Map_Icons, rasterised into both maps
    tap.ts                       NEW: tap vs move classifier, deferred open (pure + timer)
    cameraUrl.ts                 NEW: Camera_URL parse/format (pure)
    landmarksInView.ts           NEW: the list rule (pure)
    layerVisibility.ts           NEW: visibility per layer from toggles + overlay (pure)
    intent.ts                    Map_Intent detection
  src/lib/tiles/                 validate.ts, tms.ts, tone.ts, fallback.ts, fixtureTiles.ts, log.ts (as before)
  src/lib/lot/
    lotIndex.ts                  Lot_Index loader + Lot_Match lookup, keys through keyOf()
    lotPoints.ts                 NEW: Lot_Points by BBL, Display_Address, Search_Address (pure)
    reverseGrid.ts               NEW: Reverse_Grid build + query, brute-force reference (pure)
    postNotice.ts                Post_1950 rule and copy, Place_Card year text (pure)
  src/lib/here/
    here.ts                      NEW: Here_Route core: validate, lookup, districts, neighbourhood, landmark, vanished (pure over loaded data)
    nearest.ts                   NEW: nearest within radius, ground distance (pure)
    log.ts                       NEW: here log codes
  scripts/
    build-lot-index.ts, build-hero.ts, record-tiles.ts (as before)
    build-glyphs.ts              NEW: Glyph_Builder (opentype.js + pbf, offline)
    budget-check.mjs             CHANGED: Map routes, Map_Chunk, Map_Data and glyph budgets
  src/assets/fonts/
    IBMPlexMono-Medium.ttf + IBMPlexMono-OFL.txt, InterTight-SemiBold.ttf + InterTight-OFL.txt   NEW, committed by the coordinator
  public/map-data/<name>.<sha8>.geojson    NEW: District_Set, Avenue_Label_Set, Street_Label_Set, Vanished_Street_Set, Landmark_Set, Landmark_Set fixture
  public/map-glyphs/<stack>.<sha8>/0-255.pbf  NEW: two stacks
  public/map-hero/hero-desktop.avif|.webp, hero-mobile.avif|.webp
  tests/fixtures/map-tiles/...             committed raw upstream tiles + manifest.json + README.md
  tests/fixtures/map/landmarks_fixture.json  NEW: Landmark_Fixture (entries copied from the committed table)
  data/lot_index.json, data/landmarks.json, data/vanished_streets.json, data/rename_extents.json   copies made by copy-data.mjs
pipeline/
  map_data.py                    NEW: shared hashing, sorted-key writer, manifest merge, Douglas-Peucker on the ground
  street_name_table.py           NEW: Street_Name_Table loader and checks (Req 38.2)
  build_street_labels.py         NEW: Street_Label_Builder
  build_vanished_streets.py      NEW: Vanished_Street_Builder
  build_district_set.py          NEW: District_Set
  landmark_table.py              NEW: Landmark_Validator
  build_landmarks.py             NEW: Landmark_Builder
data/ref/
  lot_index.json                 committed Lot_Index
  street_names_1950.json         Street_Name_Table, compiled by the coordinator
  landmarks_1950.json            Landmark_Table, compiled by the coordinator (absent until then)
  vanished_streets.json, rename_extents.json, landmarks.json   server copies written by the builders
tests/
  test_street_labels.py, test_vanished_streets.py, test_district_set.py, test_landmark_table.py, test_landmarks_builder.py   NEW (pytest + Hypothesis)
```

The existing `public/map/` Map_Tiles (3,104 files, 15 MB) stay for the Boston Then_And_Now_Map and the Searched_Districts_Map of the West End page. The Map_App reads none of them.

### 1. Map engine and style (Req 7, 42)

`lib/map/style.ts` builds two `StyleSpecification` objects in code (no style URL), `then` and `today`, which differ only in their raster source (second coordinator round, answer 6):

- **Raster:** one raster source each (`tiles: ["po-tile:///api/tiles/<layer>/{z}/{x}/{y}?v=<Tone_Version>"]`, where the `po-tile` protocol of section 11 fetches that path from our own origin and counts Fallback_Tiles, `tileSize: 256`, `minzoom: 11`, `maxzoom: 18`, `bounds: Manhattan_Tile_Bounds`), one raster layer, and a background of `--ink`. `maxzoom: 18` makes MapLibre overzoom z18 tiles and request nothing above the Proxied_Zoom_Range; `bounds` stops requests outside Manhattan (Req 7.6).
- **Vector and label layers, identical in both styles:** `version: 8`, no `sprite`, and above the raster layer the same GeoJSON sources and layers of `lib/map/layers.ts` (section 5), built by one function so the two lists cannot drift. Once the glyph stacks exist (group 6), both styles set `glyphs: "<origin>/map-glyphs/{fontstack}/{range}.pbf"` (absolute, built from `location.origin`, because MapLibre's worker resolves glyph URLs outside the page); before that neither has `glyphs`. Icons are added with `map.addImage` from the inline SVGs on both maps (Req 42.5).
- Both maps: `dragRotate: false`, touch rotation disabled (`touchZoomRotate.disableRotation()`), `pitchWithRotate: false`, `maxPitch: 0`, `renderWorldCopies: false`, `maxBounds` = Manhattan_Tile_Bounds, `minZoom: 11`, `maxZoom: 19.5`, `attributionControl: false` (the Attribution_Line is ours), `fadeDuration: 0`, so a label shows or hides at once when collisions change and no label flickers (Req 28.4). **Pan limit, as built:** a `transformConstrain` callback (`clampCentre()` in `lib/map/mapOptions.ts`) replaces MapLibre's default `maxBounds` constraint: it clamps the camera centre to the Manhattan_Tile_Bounds and the zoom to 11 to 19.5, and the view itself may reach past the bounds, where the `--ink` ground with grain shows. MapLibre's default would keep the whole view inside the bounds, which zooms the desktop Home_Camera (12.06) in to about 13.4. MapLibre 6.18.0 draws the camera centre at the centre of the padded area (`getCenterPoint` = `edgeInsets.getCenter`), and the island sets `mapPadding()` right after construction and on every resize, so at 900 px and wider the clamped point is the centre of the visible map area right of the 424 px Panel (x = 932 px at 1440 × 900), not the centre of the whole viewport (720 px); below 900 px it is the centre of the area between the search band and the sheet. `tests/map/mapIsland.test.tsx` checks this, and `e2e/mapHome.spec.ts` checks that the camera stops at each bounds edge at both Viewports. A whole label set that has just loaded appears with a 300 ms `text-opacity` transition, none under reduced motion (Req 14.8). The `today` map has `interactive: false` and `pointer-events: none`; only the `then` map takes input (Req 7.5, 7.6, 7.8).
- The Map_Chunk is `dynamic(() => import("./MapIsland"), { ssr: false })`, named `map-island` for the Budget_Check (Req 7.4, 29.6).
- `maplibre-gl` is added to `app/package.json` `dependencies`, pinned exact at `6.18.0`, as the one runtime package this feature adds (Req 7.7). `opentype.js`, `pbf`, `@fontsource/ibm-plex-mono` and `@fontsource/inter-tight` are `devDependencies`, pinned exact (Req 42.1, 42.6).

### 2. Tile proxy (Req 8, 9, 10, 11)

Unchanged by the amendment. Route `app/src/app/api/tiles/[layer]/[z]/[x]/[y]/route.ts`, `runtime = "nodejs"`, `GET` and `HEAD` only, HTTP 405 otherwise (Req 8.5). Only the query key `v` is allowed (Req 8.1, 8.2).

**Validation (`lib/tiles/validate.ts`, pure).** `validateTileRequest({ layer, z, x, y, searchKeys })`:

1. `layer` in {`1951`, `1924`, `today`}; else reject.
2. `z`, `x`, `y` match `/^(0|[1-9][0-9]{0,5})$/`; `z` in 11 to 18; `x`, `y` in 0 to 2^z − 1; else reject.
3. The only permitted key is `v`; else reject.
4. The tile's lon/lat extent intersects `Manhattan_Tile_Bounds`; else reject (`out_of_bounds`).

Every reject is HTTP 404 `{"error":"not_found"}` with no upstream request (Req 8.2, 8.3). Validation runs before any fetch and before sharp.

**Upstream URL (`lib/tiles/tms.ts`, pure).** `upstreamUrl(addr)` uses only the fixed root `https://api.nyc.gov/geoserver/gwc/service/tms/1.0.0/`, the allowlisted Upstream_Layer (`photo%3A1951@EPSG%3A900913@jpeg`) and the validated integers, with `y_tms = 2^z − 1 − y` (Req 8.4). The key goes only in the `Ocp-Apim-Subscription-Key` header (Req 8.6).

**Fetch.** `AbortController` with an 8 s timeout (Req 10.4); body streamed with a 1 MB cap (Req 10.1); key from `process.env.NYC_API_KEY`.

**Toning (`lib/tiles/tone.ts`, sharp).** Historic layers get the Duotone: grayscale, fixed per-layer levels (set from each layer's own percentiles over the Fixture_Tile_Set, then frozen) and a midtone gamma, then a 256-entry RGB LUT from `#2E241B` to `#F3EDE1` with slightly soft contrast, so the output pixel depends only on the input gray value (Req 9.3, 9.4). `today` gets the Muted_Tone: the HSL chroma vector scaled to 0.45 and mostly re-pointed at the warm hue, so output hues stay within about 30° of it (no violet or green shadows), and levelled lightness, also per pixel (Req 9.5). On the historic layers the No_Data area (blank unphotographed paper, found from the tile's own pixels with a 7 × 7 neighbourhood test and edge connectivity, never by place) is drawn as `--ink` with grain seeded by pixel position (Req 9.10 as amended). Output 256 × 256 JPEG, quality searched down from 72 until at most 45 KB (Req 9.1, 9.2). `withMetadata(false)`; no upstream header copied (Req 9.9). Apart from the No_Data grain, grain, vignette and Lamp_Glow are drawn by the client (Req 9.10).

**Tone_Version and caching.** `toneVersion()` is an 8-hex hash of the Tone_Map constants and the Upstream_Layer names (Req 9.8). Current `v` gets `Cache-Control: public, max-age=31536000, s-maxage=31536000, immutable`, `CDN-Cache-Control: public, max-age=31536000, immutable` and `X-Content-Type-Options: nosniff` (Req 9.6). A missing or stale `v` gets `max-age=300` in both headers (Req 9.7).

**Fallback_Tile (`lib/tiles/fallback.ts`).** A frozen transparent 256 × 256 PNG with `X-Tile-Fallback: 1`. A lifetime `max-age=N` below means `Cache-Control: public, max-age=N, s-maxage=N` plus `CDN-Cache-Control: public, max-age=N`; `no-store` is `Cache-Control: no-store` only.

| Case | Status | Cache lifetime | Log |
|---|---|---|---|
| upstream non-200/404/429, body over 1 MB, decode fail | 200 | `max-age=60` | `tile_upstream_error` / `tile_decode_failed` (Req 10.1) |
| upstream 429 (no retry) | 200 | `max-age=60` | `tile_upstream_rate_limited` (Req 10.2) |
| upstream 404 | 200 | `max-age=86400` | `tile_upstream_no_imagery` (Req 10.3) |
| timeout over 8 s | 200 | `max-age=60` | `tile_upstream_timeout` (Req 10.4) |
| `NYC_API_KEY` unset, Fixture_Mode off | 200 | `no-store` | `tiles_unconfigured` (Req 10.5) |
| Fixture_Mode, Tile_Address not in set | 200 | `max-age=60` | `tile_fixture_missing` (Req 11.2) |

Every validated request gets an image (Req 10.6).

**Logging (`lib/tiles/log.ts`).** Only a Tile_Log_Code, the layer, `z`, the upstream status and elapsed ms (Req 10.7). The key-secrecy property covers headers, body and log lines (Req 10.8).

**Build-output secrecy.** A Component_Test builds with an obvious fake key and greps `.next/static` for the key and `api.nyc.gov` (Req 10.9). `.env.example` names `NYC_API_KEY` empty with a comment (Req 10.10). The test reads only `.env.example` and the build output.

**Fixture_Mode (`lib/tiles/fixtureTiles.ts`).** Reads raw tiles only from the Fixture_Tile_Set with the same Tone_Map and no network (Req 11.1); missing tile is a Fallback_Tile (Req 11.2); `READER_FIXTURES=1` with `VERCEL_ENV=production` gives HTTP 503 and `fixture_refused` (Req 11.3). The Component_Test setup fails any `fetch` to `api.nyc.gov` (Req 11.8).

### 3. Fixture_Tile_Set, Tile_Recorder, Hero_Builder (Req 11, 29)

**Coverage.** `Manhattan_Tile_Bounds` = `[-74.028207, 40.693425, -73.895365, 40.886811]` (bbox of all Manhattan outlines grown 1,000 m). The set covers the Home_Camera at both Viewports for `1951` and `today`; for each Demo_Area the Landing_Camera tiles at both Viewports on either side of a fractional landing zoom for `1951` and `today`; and `1924` Landing_Camera tiles only. The dry plan computed about 552 distinct tiles, under the limits of 900 tiles and 12 MB (Req 11.4, 11.5).

**Explore additions (Req 11.9).** The explore screenshots and flows reuse these cameras: `map-explore-z13` is the Home_Camera; `map-explore-z16`, the Place_Card flows and `map-layers-*` use the East Village Landing_Camera; `map-shared-link-restored` uses `at=` values chosen inside that camera's tile extent. The only new camera is the Compare_Action camera of the one Landmark the E2E_Suite uses, and only its tiles not already in the set are added. The dry plan prints them in a separate `landmark_fixture` list with their count and bytes. Until the Landmark_Fixture exists (Q33) that list is empty.

**Home_Camera, as built (`homeCamera()` in `lib/map/camera.ts`).** The Home_Camera of each Viewport class is the result of one pure rule, committed as the constants `HOME_CAMERA` (`mobile` −73.97665, 40.74906, zoom 11.39; `desktop` −73.964135, 40.75422, zoom 12.06), so the Hero_Image, the live map and the Fixture_Tile_Set plan agree (Req 29.4, 11.4). `tests/map/camera.test.ts` recomputes `homeCamera()` and compares it with the constants; a change to either needs every planned tile in the Fixture_Tile_Set and a `hero:build`.

1. `HOME_FRAME` is Manhattan south of 110th Street, `[-74.0163, 40.7024, -73.937, 40.806]`, and must hold both Demo_Areas (`DEMO_AREAS`).
2. `fitCamera(HOME_FRAME)` in the visible area of `homePadding()` (the 424 px Panel at 900 px and wider; the 72 px search band and the 132 px `peek` sheet below), less `FRAME_MARGIN_PX` (32 px) on each side; below 900 px the bottom inset also clears the Attribution_Line chip (`ATTRIBUTION_CLEAR_PX`, 52 px), so the chip never covers the Battery. Zoom rounded down to 2 decimals. The camera is then expressed for `homePadding()` (`repadCamera`), the padding both the live map and the Hero_Image place it with.
3. At 900 px and wider the camera is moved east by whole px until the west edge of the served tiles (`servedEdgesPx()` at level round(zoom + 1)) lies under the Panel, so no `--ink` column shows between the Panel and the aerial, as far as `HOME_FRAME` stays inside the visible area less the margin and no `--ink` column opens at the right edge. Below 900 px the served tiles already reach past both edges, so the move is 0.
4. The centre is rounded to 6 decimals.

**Tile_Recorder (`scripts/record-tiles.ts`).** Coordinator-run, the only networked map code. Reads `NYC_API_KEY` from the environment only, writes raw JPEGs plus `manifest.json` (sorted keys, no timestamp) and a CC BY 4.0 `README.md`, exits non-zero and writes nothing when a limit would be exceeded (Req 11.5, 11.6). The executing session stops after the `--dry` plan.

**Hero_Builder (`scripts/build-hero.ts`).** Stitches the `1951` Home_Camera tiles, tones them with the Tile_Proxy's Tone_Map, writes desktop (1600 × 1000) and mobile (780 × 1688) AVIF (at most 70 / 45 KB) and WebP (at most 110 / 70 KB), byte-identical across runs (Req 29.1, 29.2). The Hero_Image shows no labels: the live map's labels arrive after the first live frame (Req 29.14).

### 4. Map shell, Panel and Bottom_Sheet (Req 12, 15, 26)

`MapShell` lives in the `(map)` layout. Layout:

- **900 px and wider:** `Panel` is a fixed 424 px left column on an opaque `--ink` ground with no backdrop blur (Req 12.7), scrolling inside with the Map_Search_Field pinned above (Req 18.9). The Map_View fills the rest.
- **Below 900 px:** `BottomSheet` with `peek` (132 px), `half` (50svh) and `full` (100svh − 72 px). The Map_Search_Field floats at the top; the Year_Switch, Layers_Control and What_Is_Here_Control sit below it on the right (Req 12.9, 26.1, 26.11). Drag follows the pointer and settles on the nearest state or the next one on a flick over 0.5 px per ms (Req 26.3); Arrow Up/Down and Enter/Space (Req 26.4); CSS `transform` only, 300 ms with `--ease`, instant under reduced motion (Req 26.6). On a state change both maps' `padding` is updated so the Pin, Place_Pin or Landmark stays above the sheet (Req 26.7, 26.10). Start states: `peek` on Home, `half` on a Record and the Exhibition, `half` when a Search starts or a card opens (Req 26.5, 26.10).

**Control placement (Req 12.9).** At 900 px and wider, a top-right column holds the Year_Switch, then a row with the Layers_Control and the What_Is_Here_Control; the zoom buttons sit at the right edge, vertically centred; the Attribution_Line is bottom-right. Each control is absolutely positioned inside the Map_View with fixed sizes (44 × 44 px minimum), so none moves another element and none covers the Panel or the Attribution_Line. The open Layers_Control (at most 240 px wide) drops down under its button inside the Map_View (Req 53.5).

`MapBackdrop` holds the film grain (inline SVG `feTurbulence`, 3 to 5% opacity, no pointer events), the vignette and the Lamp_Glow (a `--lamp-soft` radial moved by CSS variables from the `then` map's projection of the Pin) (Req 12.3, 12.4). The only colours are the Design_Tokens; the Duotone end points are `--sepia` and `--paper` (Req 12.8).

### 5. Overlays, labels, glyphs and icons (Req 13, 40, 41, 42, 46, 49)

All vector layers live in **both maps**, with identical layer lists, so with one camera each is placed at the same screen positions on both sides of the Divider (Req 13.10, 40.5, 41.5). Text that must stay DOM (the Pin_Tag, the Layer_Tags, the Map_Notices) is positioned from the `then` map's `project()` in one rAF write per `render` event.

#### 5.1 Layer order and collision priority

MapLibre places symbols of higher layers first, so a higher symbol layer wins a collision. `lib/map/layers.ts` exports the order below (bottom to top) and a unit test asserts it.

| # | Layer id | Kind | Source | Zooms | Style |
|---|---|---|---|---|---|
| 1 | `districts-explore` | line | District_Set | 14+ | 1 px `--lamp`, 35% opacity, no fill (Req 13.14) |
| 2 | `search-district-fill` | fill | search overlay | 16+ | `--lamp-soft` (Req 13.3) |
| 3 | `search-district-line` | line | search overlay | 11 to below 14 (`maxzoom: 14`) | solid 1 px `--lamp`, 70% (Req 13.1) |
| 3b | `search-district-dash` | line | search overlay | 14+ (`minzoom: 14`) | 1.5 px `--lamp` dashed `[6, 4]` px, as `line-dasharray` in line widths `[4, 2.67]` (Req 13.2, 13.3). As built, the District_Overlay line is two layers split at zoom 14: `line-dasharray` is a cross-faded property in maplibre-gl 6.18.0 (zoom expressions are evaluated at integer zooms and blended between them), so one stepped layer would show a half-dashed line between 13 and 14 |
| 4 | `vanished-casing`, `vanished-line` | line | Vanished_Street_Set | 14+ | dashed `--oxblood` on a 1 px `--paper` casing (Req 41.5) |
| 4b | `search-vanished-casing`, `search-vanished-line` | line | the record's Vanished_Segment (search overlay) | all | same style (Req 13.9); part of the answer, so never switched by the Layers_Control |
| 5 | `landmark-line-casing`, `landmark-line` | line | Landmark_Set lines | 12+ | `el`: 3 px `--sepia`, 1 px `--paper` casing, cross ticks drawn by a second, 7 px wide `--sepia` line with `line-dasharray: [0.15, 2]` (short wide dashes read as ticks, with no line pattern image); `highway`: two 1.5 px `--sepia` lines offset ±2 px on a `--paper` casing (Req 49.4) |
| 6 | `pin-halo`, `pin`, `pin-estimated`, `place-pin` | circle (`pin-halo`, `pin`), symbol icon (`pin-estimated`) | pin source | all | Pin: 12 px `--paper`, 2 px `--lamp` ring, 28 px `--lamp-soft` halo, both filtered to `estimated == false`; Estimated_Pin and no-lot Place_Pin: 14 px hollow ring dashed by a 12-segment icon (Req 13.5, 43.9). As built, `pin-estimated` is a symbol layer filtered to `estimated == true` that draws only the icon `po-estimated-ring` (`icon-allow-overlap` and `icon-ignore-placement` true, no text, so it needs no glyphs and comes before group 6); the island registers the icon on `styleimagemissing` with `estimatedRingImage(2)` (`lib/map/overlay.ts`: 16 px box, ring radius 6 px, 2 px wide, 12 `--lamp` dashes, anti-aliased straight-alpha RGBA, deterministic so both maps draw the same ring). The Estimated_Pin has no halo and no dot |
| 7 | `districts-explore-label` | symbol, point | District_Set label points | 17+ | the ED id only (`31-541`), Data_Font 9 px, `--lamp` on `--ink` halo. **[Amended 26 Nov 2026, coordinator, after the task 6.18 screenshots: 1950 districts are a block or two, so a `DISTRICT …` label each from 16 buried the Street_Labels.]** |
| 8 | `streets` | symbol, line | Street_Label_Set | 15+ | see 5.2 |
| 9 | `avenues` | symbol, line | Avenue_Label_Set | 13 to below 15 | see 5.2 |
| 10 | `streets-sides` | symbol, line | Street_Label_Set, filtered to the Sides of the shown districts | 15+ | same as `streets`; the `streets` layer filters these lines out (Req 40.6) |
| 11 | `vanished-label` | symbol, line | Vanished_Street_Set | 14+ | `--oxblood` on a `--paper` halo (Req 41.5) |
| 12 | `neighbourhoods` | symbol, point | Landmark_Set neighbourhoods | 11 to below 15 | Text_Font capitals, `text-letter-spacing: 0.3`, second line "today: …" at `font-scale 0.7` (Req 46.1, 46.2) |
| 13 | `landmarks` | symbol, point | Landmark_Set points | per `min_zoom` | icon + name, `text-optional: true` so the name hides before the icon; `symbol-sort-key = min_zoom * 1000 + idRank` (Req 49.1, 49.3) |
| 14 | `search-district-label` | symbol | search overlay labels | 14+ | Data_Font capitals `DISTRICT 31-533 · 1950`, `--lamp` on `--ink` halo (Req 13.2, 13.3) |
| 15 | `pin-blocker` | symbol, point | pin source | all | an invisible icon the size of the Pin plus its DOM Pin_Tag (or the Place_Pin), `icon-allow-overlap: true`, `icon-ignore-placement: false` |

Priority, highest first: Pin and Pin_Tag and Place_Pin > Search District_Labels > Landmark_Markers > Neighbourhood_Labels > Vanished_Street names > Street_Labels of shown Sides > Avenue labels > other Street_Labels > explore District_Labels. This meets Req 13.15 (nothing over the Pin, Pin_Tag or Place_Pin; Search District_Labels beat every other label) and Req 46.3. The pin blocker is the one link between the DOM tag and the symbol collision: `PinTag` measures its box once per text change and the island registers a transparent image of that size with `updateImage`.

`idRank` is the Landmark's index in the Landmark_Set sorted by `id`, so collisions keep the lower `min_zoom`, then the lower `id` (Req 49.3). MapLibre places lower sort keys first.

**District labels (Req 13.2, 13.3, 13.16).** From zoom 14 to below 16 the label sits at the outline's interior point (pole of inaccessibility, `camera.ts labelPoint()`, pure). From 16 it runs along the longest outline edge in view: on `moveend` the island computes that edge per district (`camera.ts longestEdgeInView()`, pure) and sets a one-segment LineString with `symbol-placement: line-center` and `text-keep-upright: true`, which keeps the rotation between −90 and 90 degrees. When a Search shows several districts (the `erased_w63` scenario has four), labels use point placement at the interior points with `text-variable-anchor: ["top", "bottom", "left", "right"]` and `text-radial-offset: 0.8`, and `landingCamera()` picks the largest zoom from 16 down to 14 at which the four label boxes (estimated from the glyph advance table) and the Pin_Tag box fit inside the visible area without overlap. The E2E_Suite checks with `queryRenderedFeatures` that all four labels are rendered (Req 13.16, 55.4).

#### 5.2 Street_Labels and Vanished_Street names (Req 40, 41.5)

The `streets`, `avenues` and `streets-sides` layers share one layout:

```
"symbol-placement": "line",
"text-field": ["format", ["get", "n"], {},
               ["case", ["has", "t"], ["concat", "  · today ", ["get", "t"]], ""], { "font-scale": 0.8 }],
"text-font": ["plex-mono-500.<sha8>"],
"text-transform": "uppercase", "text-letter-spacing": 0.12,
"text-size": ["interpolate", ["linear"], ["zoom"], 13, 10, 17, 12],
"text-keep-upright": true, "text-max-angle": 30, "symbol-spacing": 300, "text-padding": 4,
"text-rotation-alignment": "map"
paint: "text-color": --paper, "text-halo-color": --ink, "text-halo-width": 1.5, "text-halo-blur": 0.5
```

`symbol-spacing: 300` repeats a long line's label no closer than 300 px (Req 40.3). The `· today` part is on the same line at 0.8 scale (Req 40.4). There is no line layer under these labels (Req 40.7, A12). The Street_Label colours are tested by a contrast unit test over the token values in `app/src/app/styles/tokens.css`: `--paper` on `--ink` is above 4.5:1 (Req 40.5, 13.11). Because both maps carry the same label layers under one camera, the labels stay at the same positions over the 1951 side, the today side and the `TODAY` view (Req 40.5).

#### 5.3 Map_Glyphs (Req 42)

- **Fonts.** IBM Plex Mono Medium (Street_Labels, District_Labels, Vanished_Street names) and Inter Tight SemiBold (Neighbourhood_Labels, landmark names). Two stacks, under the limit of four. Medium and SemiBold read better on a photograph than the 400 weights the Panel uses; both are the same families as the Data_Font and Text_Font.
- **Files.** No TTF is committed (second coordinator round, answer 2). `@fontsource/ibm-plex-mono` and `@fontsource/inter-tight` are added to `app/package.json` `devDependencies` at exact versions (the newest release at least two weeks old, as for MapLibre). The builder reads their latin-subset WOFF files at weight 500 (`ibm-plex-mono-latin-500-normal.woff`) and 600 (`inter-tight-latin-600-normal.woff`) from `node_modules`; the latin subset covers U+0020 to U+00FF, and opentype.js reads WOFF (not WOFF2). Both packages are OFL-licensed and ship their licence file. A test checks both packages are pinned exactly and each licence file names the SIL Open Font License (Req 42.4). The How_It_Works_Page credits both fonts and the SIL Open Font License (Req 31.7).
- **Generator.** `app/scripts/build-glyphs.ts` (`npm run glyphs:build`), offline and deterministic. It reads each WOFF file with `opentype.js`, and for every code point from U+0020 to U+00FF that the font maps: draws the glyph path at a 24 px em into an 8-bit coverage raster by scanline fill with 4 × 4 supersampling in integer arithmetic; turns it into a signed distance field with a 3 px buffer, radius 8 and cutoff 0.25 (MapLibre's glyph format) using the Felzenszwalb distance transform, ported from `@mapbox/tiny-sdf` (ISC, credited in the file); and encodes the result with `pbf` in MapLibre's `glyphs.proto` layout (`fontstack`, `range: "0-255"`, per glyph `id`, `bitmap`, `width`, `height`, `left`, `top`, `advance`). Glyphs are written in code-point order with no timestamp, so the bytes are a pure function of the font file.
- **Names.** The stack directory is `<stack>.<sha8>` (for example `plex-mono-500.3fa2c1d0`), where `sha8` hashes the `.pbf` bytes. The style's `text-font` and the files therefore change together, and `next.config.ts` can serve `/map-glyphs/:stack/:range.pbf` with `Cache-Control: public, max-age=31536000, immutable`. The names are written to `lib/map/dataManifest.json`.
- **Range.** Only `0-255.pbf` exists. MapLibre requests a range only for characters it must draw; every label text is checked to lie in U+0020 to U+00FF (Req 38.9, 42.4, 47.4), so no other range is ever requested. The middle dot `·` (U+00B7) is in range. The en dash of a range Display_Address is never drawn on the map (it appears only on the DOM Place_Card).
- **Limits.** Each file at most 120 KB uncompressed; the builder exits non-zero otherwise (Req 42.3). Expected size is 50 to 90 KB per stack for about 190 glyphs.
- **Pinning.** `opentype.js`, `pbf` and the two `@fontsource` packages are added to `devDependencies` at exact versions, chosen as the newest release at least two weeks old, as for MapLibre (Req 42.6). No test runs the Glyph_Builder; its output is committed.

The Glyph_Builder also runs a character check: it fails when any committed Map_Data label text holds a character its font does not map.

#### 5.4 Map_Icons (Req 42.5, 49)

`lib/map/icons/` holds one SVG per Landmark kind that has Point geometry: `station`, `arena`, `stadium`, `theatre`, `hotel`, `market`, `pier`, `building`, `housing`, `institution`, `park`, `island` and `other` (13 icons; `el` and `highway` are lines). Each SVG is a single 16 × 16 path of at most 1.5 KB; a unit test checks the count (at most 16) and the sizes. On first use (`styleimagemissing`), the island draws an icon on a canvas at `devicePixelRatio` 2: a 20 px ground circle filled by fate (`--oxblood` for `demolished`, `closed` and `moved`; `--sepia` for `standing` and `renamed`), a 1.5 px `--paper` ring for at least 3:1 against the aerial, the glyph in `--paper`, and a dashed ring with no fill for `status_1950: under_construction`. It then calls `addImage("lm-<kind>-<fate>", imageData, { pixelRatio: 2 })`. No sprite file and no network request (Req 42.2, 42.5, 49.2).

**Hit targets (Req 49.5).** A tap is tested with `queryRenderedFeatures` over a 44 × 44 px box around a touch point and a 24 × 24 px box around a mouse point, on the `landmarks` layer, then the `landmark-line` layer within 12 px (Req 37.3).

#### 5.5 The rest of the overlays (Req 13)

- **Pin_Tag** (Req 13.6): DOM, Data_Font small caps in `--sepia` on a `--paper` chip right of the Pin; `<ADDRESS> · APRIL 1950` for a found Search, `<ADDRESS>` otherwise, `· ABOUT HERE` for an Estimated_Pin.
- **Null geometry** (Req 13.4): a district with null geometry draws no overlay; the Panel states its Sides.
- **Several districts** (Req 13.13): every candidate's outline and label, nothing selectable, no button.
- **No person values** (Req 13.12): no layer reads a Person_Record value; the overlay sources hold ED ids, Sides, names from Map_Data and the address text only.
- **Contrast** (Req 13.11): labels on halos or chips at 4.5:1 or more; the District_Overlay line at 3:1 or more against `--sepia`, checked by the token contrast test.

### 6. Map_Home, the search field and a search on the map (Req 15, 16, 17)

`HomeCard`: `h1` "Who lived here before you?", one lede, the Try_Chip `74 E 7th St, Manhattan`, a door to the Map_Exhibition with one sourced sentence from its Exhibition_Text, a How_It_Works link. No Boston chip, door or Suggestion (Req 15.1 to 15.3). The Try_Chip fills the field and moves focus to the search button (Req 15.4). Map_Home stays statically prerendered with the Fixture_Mode badge decided at build time, and the same HTML for every Camera_URL (Req 15.5, 52.7). The old Home (Lamp_Vignette Home styles, Door_Cards pair, Home_Print and `public/home/print.*`, `scripts/build-home-print.ts`, `lib/images/homePrint.ts`) is removed with its tests (Req 15.6, 33.3). Under the Home_Card the Panel shows the Landmarks_In_View (Req 15.1, 37.5).

Back from a Record_URL to `/` is a client navigation inside the `(map)` layout, so the map island keeps its camera; the Panel shows the Home_Card and the controller clears the Pin and the District_Overlays (Req 15.7). Closing a card on Map_Home restores the Home_Card, keeps the camera and removes the Place_Pin (Req 15.8).

`MapSearchField` wraps the existing `Combobox` filtered to Manhattan Suggestions (Req 16.1); a selection holds `<house> <street>, Manhattan` with the city part lighter (Req 16.2); submit splits on the last comma and defaults the city to `Manhattan` (Req 16.3); a Boston Coverage_Alias or ZIP navigates to the Boston Record_URL (Req 16.4); an empty address shows an inline error through `aria-describedby` (Req 16.5); the button is named "Search 1950" (Req 16.6); no keystroke leaves the browser (Req 16.7).

**Search on the map** reuses the `Lookup_Orchestrator` unchanged (Req 17.1). `SearchApp` exposes one entry point, `submitSearch({ address, city })`, which both the form and the Place_Action call (Req 17.14, section 17). The Panel swaps its content for the Reading_Screen. Then:

- A Resolve_Response with a position starts a **Flight** to the Landing_Camera of the position and the candidate districts: `then` map `flyTo` with `duration: 1600`, a cubic-bezier easing equal to `--ease`, `essential: true`; `jumpTo` under reduced motion (Req 17.2, 17.3, 28.1, 28.3).
- At the Landing_Camera, District_Overlays fade in over 500 ms, then the Pin and Pin_Tag scale from 0.6 to 1 over 300 ms (Req 17.4). A polite live region says "Map moved to {address}, district {ED}" once (Req 17.13).
- No position: keep the camera, draw candidate overlays with geometry, fit them with the same Flight rules (Req 17.5).
- `found` and `found_unconfirmed` show the Record_Panel and the orchestrator sets the Record_URL (Req 17.7); `not_found` and `partial` show the answers in the Panel with the on-map overlays and an address-only Pin_Tag (Req 17.8); Not_Placed, not covered, Service_State and offline show that screen with no Pin or overlay (Req 17.9). Cancel restores the previous Panel content and keeps the field text (Req 17.10). A Search from a Map_Record flies from the current camera (Req 17.11). No Choice_Control in any state (Req 17.12).
- During and after a Search the map stays explorable (Req 17.15). Camera events from the visitor go only to the explore state of the controller; the search state has no subscriber on camera events, which a unit test asserts.

`camera.ts landingCamera(bboxes, pinTagBox, viewport, padding)` fits the outlines, the Pin and the Pin_Tag inside the visible map area (right of the Panel at 900 px and wider; above the `half` sheet below 900 px), clamped to zoom 16 to 17 (as built 26 Nov 2026: the aerial is served to zoom 18, drawn 1:1 at camera zoom 17 and upscaled above it), or down to 14 for several districts (section 5.1), north-up, no pitch (Req 17.6, 13.16).

### 7. The Record_Panel and year built in the panel (Req 18, 20)

`RecordPanel` renders, top to bottom (Req 18.1): Panel_Eyebrow, Summary_Heading, the fixed sub line, the Post_1950_Notice when Req 20 applies, the Household_Groups, the Line_Accounting statements, the Callback_Note, the facts list, the Enumerator_Foot, the Report_Link, and then the Landmarks_In_View at the foot (Q40).

- **Summary_Heading** (Req 18.2, 18.3): "{Count} people lived at {Address_Phrase}." with Count as a word from two to twenty, digits above, "One person lived at …" for one; `found_unconfirmed` reads "{Count} people were recorded at number {N}." with the experience Req 8.13 statement directly under it and the Household_Groups directly under that (Req 18.13). The coordinator's review saw an empty block between them on the old Record_Page; `RecordPanel` renders no reserved slot (it has no Then_And_Now_Map, Req 18.11), the executing task names the cause it finds, and an E2E layout check asserts the gap between the statement and the first Household_Group is at most the Panel paragraph spacing.
- **Person_Row** (Req 18.4): `L{n}` in the Data_Font, `Surname, Given` in the Display_Font, the meta line, the Evidence_Figure.
- **Person_Disclosure** (Req 18.5, 18.6): four rows, then "Show the other N on this sheet" with `aria-expanded`; all rows are in the server markup.
- **Captions** (Req 18.12): under each Line_Crop of an Unread_Line or a No_Person_Line, "Line {n} · not read" or "Line {n} · no person recorded" in the Data_Font at label size, from the `lineAccounting()` category.
- **Facts list** (Req 18.7): ED, Sides, sheet and line range per segment, `date_started`, and the year-built line of Req 20.6.
- The content rules of experience Req 8, 10 and 11 stay (Req 18.8, 30). `--paper` primary and `--smoke` secondary text (Req 18.10). No Then_And_Now_Map (Req 18.11).
- **Explore on a record** (Req 18.14): a tap on the map opens a Place_Card under section 17; the record stays as it is until the visitor leaves it.

**Year built.** `/api/lot?house=&street=` returns `{ year, approximate, conflict }` or `{ "lot": null }`, HTTP 400 for a missing or overlong parameter (house over 12, street over 80), with `Cache-Control: public, max-age=86400, s-maxage=86400` and `CDN-Cache-Control: public, max-age=86400` (Req 20.1). `lib/lot/postNotice.ts` holds the pure rules:

- A Post_1950_Building is a Lot_Match with `year` over 1950 and `conflict` false (Req 20.4). Its notice is the first sentence: "This building went up in {year}, after the census." then "In April 1950 the census found {Count} people at number {N}:" or "The census pages of April 1950 don't show number {N}; here is what they show nearby." (Req 20.2, 20.3).
- `conflict` true or no match: no year text (Req 20.5). A year from 1 to 1950 without conflict: the facts row "Built" with "{year} (NYC PLUTO)" (amended 1 Dec 2026; was "Building there today: built {year} (NYC PLUTO)"), "about {year}" for an Approximate_Year (Req 20.6).
- `placeYearText(entry)` gives the Place_Card text of Req 20.10: the after-1950 sentence, "Built {year} (NYC PLUTO)", "Built about {year} (NYC PLUTO)", or nothing. It shares the decision function with the notice, so the two can never disagree (Property 14).
- The Then_Layer stays `1951` and the notice claims nothing about what stood on the lot (Req 20.7). The Pin snaps to the Lot_Match centroid when its year is from 1 to 1950 and the centroid is within 150 m of the resolver point (Req 20.8). The Server_Rendered_Record reads the Lot_Index directly (Req 20.9).

### 8. Record_URLs, San Juan Hill, Boston (Req 23, 24, 25)

`(map)/record/manhattan/[slug]/page.tsx` keeps the `cachedRecord` path. A cached record is server-rendered with the Req 18 content and the Lot_Index read; the client hydrates with no resolve, lookup, scan or read request (Req 23.1). The island starts at the record's Landing_Camera with no Flight (Req 23.2), or at the Camera_URL camera when the URL carries one, with the Record_Panel unchanged (Req 23.7). An uncached record renders the heading and runs the Search, flying when the Resolve_Response arrives (Req 23.3). Record_URL format, Open Graph and Twitter metadata and the Share_Card are unchanged (Req 23.4). Boston records keep their layout (Req 23.5, 25.2). The Map_Chunk loads after the Panel LCP (Req 23.6).

`(map)/erased/san-juan-hill/page.tsx`: the Map_View framed on the Frame_Box of the 20 Showcase_EDs with their District_Overlays, a static camera, the Compare_Slider at 50 (Req 24.1); the Exhibition_Text, footnotes, "Further reading" and Street_Index in the Panel (Req 24.2); no Lamp_Glow, vignette, tile fade or Flight (Req 24.3); Street_Index links and Exhibition_Markers as before (Req 24.4 to 24.6); no person except through Record_URL links (Req 24.7); no model call and no network (Req 24.8).

**Explore on the exhibition (Req 24.9, 24.10).** Pan, zoom and tap work as on Map_Home. The Street_Labels, the Vanished_Streets of the San Juan Hill blocks, the Neighbourhood_Label "San Juan Hill" (when the Landmark_Table holds it) and the Landmark_Layer are drawn. A tap opens a Place_Card or Landmark_Card in the Panel with a "Back to San Juan Hill" link that restores the Exhibition_Text and its scroll position. On this page every camera move for a card is instant (no eased move, no Flight), the Landmark_Card shows only Landmark_Set text plus the fixed strings, and nothing animates except the visitor's own actions.

Boston stays, unfeatured (Req 25.1 to 25.4).

### 9. Carry-over from experience group 12 (Req 1 to 6)

**R1, Line_Accounting.** `lib/ui/lineAccounting.ts` (`lineAccounting`, `segmentAccounting`, `nearbyAccounting`) partitions every line from first to last into `person`, `withheld`, `no_person`, `unread` and `cannot_show`, and `NearbyHouseholds` and `RecordPanel` render one statement per non-empty category with the line numbers (Req 1.1 to 1.3). For the `found` scenario lines 1 to 10 are Person_Rows, line 12 is withheld, and lines 11, 13 and 14 carry the statement their coverage supports; in Fixture_Mode that coverage comes from the Household_Fixture's `transcribed_lines` through `payloadCoverage()` (Req 1.4, 1.7). No "No one at home" text (Req 1.5).

**R2, `also_on` counts only written numbers.** A run enters `also_on` only when its first line's house number was written on that line (`EffectiveLine.written`) (Req 2.1). The answers list "Also written in district {ED}, image {n}, line {line}" for at most 5 entries, then "and {k} more" (Req 2.2, 2.3). Property 2 and a page-break example (Req 2.4); page-reader tests and the Reader_Harness baseline unchanged (Req 2.5).

**R3, partial answer says each number once.** `report.message` is the lead; `pages_read`, `total_pages` and per-cause counts in that message are not repeated (Req 3.1); Pages_Read_List, budget statement and Partial_Retry kept (Req 3.2, with the de-duplication of Req 55.2 in section 22); a test counts each figure once (Req 3.3).

**R4, short, calm ledger.** `ledgerLines(l)` returns `{ primary, detail }`: primary "District {ED} · sheet {k} of {n}" for one ED or "District {ED} · {i} of {m} districts" for several; before the first finished sheet of a one-ED Lookup, "District {ED} · {n} sheets" (for example "District 31-533 · 34 sheets"), so it never reads "sheet 0 of {n}" (Req 4.1, 4.6). Detail: page count with total for several EDs, the Duration_Estimate, "· {k} couldn't be read" (Req 4.2). Caps 40 and 48 characters (Req 4.4, `LEDGER_PRIMARY_MAX`, `LEDGER_DETAIL_MAX`). Text changes only on an API response, with a 300 ms opacity fade (Req 4.5).

**R5, Record_Page headroom.** The answer, state, Reading_Screen and Page_Viewer components load with `next/dynamic` only when reached (Req 5.1); the Budget_Check lists the Record_Page first-load chunks and fails on `LAZY_SCREEN_MARKERS` (Req 5.2); Req 5.3 is waived as a gate (coordinator answer 1); the Server_Rendered_Record keeps its markup and hydration (Req 5.4).

**R6, faster regression.** Fixture_Mode seeds the Page_Geometry of ED 31-533 sheet 7 from the committed Fixture_Geometry_Snapshot (`lib/fixtures/geometrySnapshot.ts`) (Req 6.1); one test recomputes it and compares (Req 6.2); at most 42 s after group 1 and at most 45 s from group 2 on, with 50 s as the hard cap (Req 6.3, 6.5); this feature's later tests add at most 5 s with `PROPERTY_QUICK=1` (Req 6.4).

### 10. Then-and-now slider and year switch (Req 21, 22, 28)

**[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's request]** The owner, after using the live site: "remove today. if they want today ppl can go to google maps." The product is a map of 1950, so the map now shows one aerial at a time and nothing of today's imagery:

- One MapLibre instance. `lib/map/today.ts`, `lib/map/sync.ts` and `lib/map/divider.ts` are deleted, with the `today` container in the MapIsland. The second WebGL context, its drawing buffer (about 47 MB of phone buffers for the pair, see the table at the top) and the per-frame camera copy go with it.
- The Year_Switch is two native radios, `1924` and `1951` (default `1951`), writing `MapState.then` through `setThen`. `MapState.yearView`, `MapState.divider`, `setYearView`, `setDivider` and `DIVIDER_START` are removed; `setThen` and `createMapController` turn anything but `1924` into `1951`, so a stale caller asking for `today` draws 1951. Nothing about the year was ever in the URL or in storage (Req 22.5), so no old link can ask for Today.
- `lib/map/year.ts` (`attachYear`, in the live chunk) swaps the `aerial` source's tiles and sets `data-year` on the shell; the Attribution_Line names one survey ("Aerial survey 1951" or "Aerial survey 1924"), the region name ends in that one year ("Aerial map of Manhattan, 1951").
- `tileTemplate` and the `po-tile` protocol accept `1951` and `1924` only. The Tile_Proxy keeps its `today` Aerial_Layer and the Light_Grade (Req 8, 56.10) unchanged: no screen requests it, and the server side is left as built.
- The Landmark_Card's Compare_Action and `compareView` are removed; the Landmark_Fixture camera stays in the Tile_Recorder plan (the Landmark_Card screens open there), for `1951` only. The `today` tiles leave the Fixture_Tile_Set (371 files); the plan's layers are `1951` at the home, explore and screen cameras and `1924`, `1951` at the landings.
- The rest of this section is history.

**Technique: two stacked MapLibre instances (second coordinator round, answer 6, 25 Nov 2026).** `MapIsland` creates two `Map` objects in two absolutely positioned containers of the same size:

| Order | Instance | Content | Input | Clip |
|---|---|---|---|---|
| bottom | `then` | Then_Layer raster (`1951` or `1924`), then every vector, circle and symbol layer of section 5 | all pointer, wheel, touch and keyboard | none |
| top | `today` | `today` raster, then the same vector, circle and symbol layers | none (`interactive: false`, `pointer-events: none`) | `clip-path: inset(0 0 0 <p>%)`, so only the part right of the Divider shows |

The `then` map is the camera leader. `lib/map/sync.ts` listens to its `move` event and, in the same handler, calls `jumpTo({ center, zoom })` on the follower and then `redraw()`, which renders a MapLibre map synchronously. Both therefore draw the same camera in the same animation frame, so a point on the Divider is at the same screen position in the Then_Layer and in `today` to within 1 px during pan, zoom and Flight (Req 21.2). The follower shares the leader's `padding` and size; a `ResizeObserver` on the parent resizes both in one callback.

**Why two, with labels on both.** Both styles carry identical label layers (section 1). With the same camera, viewport size, style layers and glyphs, MapLibre's collision placement is deterministic, so each label is placed at the same pixel on both maps and the halves meet at the Divider with no seam (Req 13.10, 40.5). The `then` map also positions every DOM element (Pin_Tag, Lamp_Glow) with its `project()`. Each map parses its own copy of the loaded Map_Data in its own worker, and placement runs once per map per frame. Two WebGL contexts on a 390 × 844 phone at DPR 3 take about 47 MB of drawing buffers (about 24 MB each, 1170 × 2532 × 8 B), against about 71 MB for the earlier three-instance design. When the Year_Switch is on `TODAY`, the `today` clip is removed (`inset(0)`) and the `then` map's raster layer is set to `visibility: none`, so no Then_Layer tile is requested while the `then` map keeps leading. If a low-memory device loses a context (`webglcontextlost`), the island falls back to the WebGL failure path of Req 14.5 and the Panel keeps working (N1).

**Seam check and fallback.** Group 13 takes a screenshot of a label straddling the Divider at both Viewports and compares the two halves. Only if a seam is visible does the executing task add a third, raster-free `overlay` map on top that alone draws the vector and label layers (and owns input), and it reports that change.

*Other options rejected:* (a) one map with a reduced-opacity `today` raster gives a blend, not a split; (b) a compare plugin adds a dependency and usually a style URL or sprite (Req 7.3); (c) one map with a scissor test in custom layers relies on GL state that MapLibre's painter resets between layers, which is fragile across versions; (d) labels on one map only would be cut off by the clip on one side of the Divider.

`CompareSlider`: handle `role="slider"`, name "Compare {Then year} with today", `aria-valuemin` 0, `aria-valuemax` 100, `aria-valuenow` rounded, `aria-orientation="horizontal"`, `aria-valuetext` "{year} on the left, {p}% of the map" (Req 21.3); Arrow ±2, Page Up/Down ±10, Home 0, End 100 (Req 21.4); pointer and touch drag with a 44 × 44 px handle (Req 21.5); Layer_Tags move to 100 or 0 (Req 21.6); starts at 78 on Home and records, 50 on the Exhibition (Req 21.7); width = `p × visibleWidth / 100` (Req 21.8, Property 16); no layout shift and no transition (Req 21.9); shown only after the engine loads (Req 21.10).

**Compare_Action (Req 21.11).** `camera.ts compareView(landmark, viewport, yearView)` returns `{ yearView, camera, divider }`: `yearView` becomes `1951` when it was `TODAY` and is otherwise kept; the camera centres the Landmark's Point, or the midpoint of the in-view part of its Landmark_Line, in the visible map area at `max(current zoom, min_zoom + 1)`; the Divider is the target's screen x as a percentage of the visible width, clamped to 10 to 90. Because the target is centred, the Divider usually lands near 50; an example test covers the clamp at both ends.

`YearSwitch`: three native radios "1924", "1951", "TODAY" in a fieldset named "Aerial year" (Req 22.1); `1924` or `1951` sets the `then` source (Req 22.2); `TODAY` hides the slider and removes it from the focus order (Req 22.3); `--lamp` underline, default `1951` (Req 22.4); kept in the controller for the tab, stored nowhere (Req 22.5); the Attribution_Line names the years (Req 22.6); no Search or Panel change (Req 22.7).

**Motion (Req 28).** Reduced motion: instant camera moves, no fades, instant sheet, `dragPan` inertia off (Req 28.1). `--ease` for the Flight, cross-fade, tile develop, overlay entrances and sheet (Req 28.2). The Flight is the one transition over 700 ms (Req 28.3). No information only through motion, no flicker (Req 28.4). **Card camera moves (Req 28.5):** `camera.ts cardMove(target, visibleBounds, reducedMotion)` returns `jump` under reduced motion, `ease` (at most 600 ms, `easeTo`) when the target is inside the visible area, and `fly` (the Flight rules of Req 17.2) when it is outside.

### 11. Loading and error states (Req 14)

- Before the Map_Chunk: the Hero_Image on Map_Home, the `--ink` ground with grain elsewhere (Req 14.1).
- First frame with the visible Then_Layer tiles: 300 ms cross-fade, at once under reduced motion (Req 14.2).
- Tile "develop": `raster-fade-duration` 300 to 600 ms, 0 under reduced motion and on the Map_Exhibition (Req 14.3).
- Half or more of the requested Then_Layer tiles are Fallback_Tiles: the raster sources use a custom protocol registered with `maplibregl.addProtocol("po-tile", …)` that fetches the same `/api/tiles/...` URL from our origin, reads the `X-Tile-Fallback` header, counts fallbacks per view and returns the bytes to MapLibre. When the share of the current view reaches half, the Map_Notice "The {year} aerial isn't loading right now. The census record is not affected." shows, until the share drops below half (Req 14.4).
- Map_Chunk failure or no WebGL: keep the backdrop, Map_Notice "The map couldn't start in this browser. The census record is below." ("…is in the panel" at 900 px and wider), Panel keeps working (Req 14.5).
- No error page, stack trace or HTTP status; a map failure never changes the Search or the Panel (Req 14.6).
- **Map_Data or glyph failure (Req 14.7).** The `error` event of either map carries the source id (or a glyph URL). The controller marks the layers that need it as `unavailable`; the Layers_Control shows "not loading right now" beside each such layer, its checkbox stays operable, and no retry is made until the next page load. Every other layer keeps working. A glyph failure marks every layer that uses that stack.
- **No placeholders (Req 14.8).** Label layers are added with their source; nothing is drawn until the source's first tile is parsed, and the set appears with the 300 ms `text-opacity` transition (0 under reduced motion).

### 12. Accessibility (Req 27, 45)

The Panel states in text everything the map shows: the address, each shown ED with its Sides, an estimated Pin ("The position is estimated from the 1950 district description."), the Vanished_Label, the Post_1950_Notice, the aerial years, the open card and the Landmarks_In_View (Req 27.1). The Map_View is a region named "Aerial map of {district or Manhattan}, {years in view}" with a visually hidden description that names the layers that are on and the number of Landmarks in view (Req 27.2, 27.12). Street names are never only in the map: the Place_Card states the Name_1950 of its street when it differs (Req 27.12, 44.1).

**Focus order (Req 27.3):** skip link, brand link, Map_Search_Field, search button, Panel content (including an open card and the Landmarks_In_View), Year_Switch, Layers_Control, What_Is_Here_Control, Compare_Slider, Layer_Tags, map canvas, zoom buttons, Attribution_Line links. "Skip to the record" or "Skip to the panel" moves focus to the Panel `h1` (Req 27.4).

**Map canvas keys (Req 45.4, 27.9).** MapLibre's keyboard handler pans 100 px per arrow and zooms one level on `+` and `-` (its defaults, `panStep` 100, `zoomStep` 1). A `keydown` handler on the canvas container opens the Place_Card of the visible-area centre on Enter. While the canvas or the What_Is_Here_Control has focus, a DOM crosshair (`aria-hidden="true"`) marks that centre (Req 45.3).

**What_Is_Here_Control (Req 45.1, 45.2).** A visible button "What's here?", 44 × 44 px or larger. `camera.ts visibleCentre(viewport, padding)` gives the centre of the map area outside the Panel (900 px and wider) or above the sheet; the button runs the same `openPlaceAt(lngLat)` as a tap.

**Cards (Req 27.10, 27.11).** Opening a card moves focus to its heading (`tabIndex=-1`) and announces the heading once in the polite live region. Close or Escape returns focus to the control or Landmarks_In_View link that opened it, or to the map canvas after a tap. Landmarks_In_View links are named "{name}, 1950 landmark".

WCAG 2.2 AA contrast for all Panel and map text (Req 27.5); a visible `--lamp` focus ring at 3:1 or more on every focusable element, including the Layers_Control and its checkboxes, the What_Is_Here_Control, the Card_Actions and the Landmarks_In_View links (Req 27.6); axe on every Screenshot_Set state at both Viewports with zero violations (Req 27.7); Exhibition_Markers named "{house number} {street}, record" in Street_Index order (Req 27.8).

### 13. Attribution and credits (Req 31)

`AttributionLine` at the Map_View bottom-right (above the sheet on mobile), Data_Font, at 4.5:1 or more (Req 31.1): "Aerial survey <years> · © City of New York, CC BY 4.0 · Streets: U.S. Census Bureau TIGER/Line · Building years: NYC PLUTO, NYC Open Data · Census: National Archives", plus "· Landmarks: sources on each card" while the Landmark_Layer is on. "CC BY 4.0" and "NYC PLUTO" are links named for their targets (Req 31.2). Before the engine loads, Map_Home shows the Hero_Image line (Req 31.3).

How_It_Works (Req 31.4, 31.7) credits the 1924, 1951 and 2024 aerials, NYC PLUTO 26v3, MapLibre GL JS (BSD-3-Clause), TIGER/Line 2024, the Landmark_Table sources, IBM Plex Mono and Inter Tight by name under the SIL Open Font License, and explains in plain words how the year built is used, that old-building years are often estimates, how the 1950 street names were chosen (the 1950 district descriptions and the cited Street_Name_Table), that streets whose 1950 existence the data cannot show are unlabelled, and that a tap finds the nearest lot centre and can miss on large buildings. The Municipal Archives link "See this lot in 1940 at the Municipal Archives" is built from the BBL and nothing from it is embedded, proxied, cached or thumbnailed (Req 31.5). Footer credits sit at the Panel foot (Req 31.6). The Landmark_Card lists sources as links named by their titles (Req 31.8), with "Route drawn along today's streets from the 1950 description; approximate." when the line came from a Route (Req 31.9).

### 14. Changes to other specs (Req 32, 33)

**census-mcp (Req 32).** `get_year_built` as before: a fifth Read_Only_Tool over the committed Lot_Index through the same `lotMatch()`, tested for 74 E 7th St (1897), 92 E 7th St (2009), 331 E 6th St (2012) and a no-lot address; the smoke test lists five Tools. The coordinator edits `.kiro/settings/mcp.json`.

**experience (Req 33).** The amendment notes of Req 33.1 are applied. The old-Home-only code is removed in the Map_Home group (Req 33.3). Experience Property 16 and this feature's Property 18 exclude, by role and accessible name, the Map_Controls (Year_Switch, Compare_Slider and Layer_Tags, zoom buttons, Layers_Control, What_Is_Here_Control, sheet handle), the Card_Actions, the Layers_Control checkboxes and the Landmarks_In_View links, and still fail on any control that selects, ranks or offers a district, Candidate or neighbourhood as a Search answer (Req 33.4, 33.5). The coordinator updates the `design-system.md` Maps bullet and the experience glossary notes for Street_Label and Vanished_Street (Req 33.6).

### 15. Map_Data: format, builders and loading (Req 38, 39, 41, 54)

#### 15.1 Format: GeoJSON, weighed against vector tiles

| Option | What it needs | Size and speed | Verdict |
|---|---|---|---|
| **GeoJSON files, loaded by URL into GeoJSON sources** | Nothing new: MapLibre's worker fetches, parses and tiles them (geojson-vt) off the main thread | Street_Label_Set capped at 200 KB gzip; the unmerged, unsimplified edges measured 174 KB gzip, and merging runs plus 2 m simplification makes it smaller. One request per set, cached a year. | **Chosen** |
| PMTiles archive served from our origin | The `pmtiles` runtime package (a second runtime dependency, against Req 7.7) and a tile build tool such as tippecanoe (native, not in the toolchain) | Range requests per view; smaller first view at high zoom | Rejected: new runtime package and native tool for a data set that already fits one small file |
| Static MVT directory (`/map-data/streets/{z}/{x}/{y}.pbf`) | An MVT encoder in the pipeline (the venv has none; `mapbox-vector-tile` would bring `shapely`) | Many small immutable files; good at whole-city scale | Rejected for now: thousands of committed files and a new Python dependency for no measured gain |

The cost of GeoJSON is worker memory: the parsed Street_Label_Set is a few MB inside one worker of each of the two maps. Parsing happens in the worker, so it adds no main-thread task (Req 29.15). If a later city-wide data set outgrows one file, static MVT is the next step (recorded as N7).

Each source is created with `maxzoom: 16` (geojson-vt tiles up to 16 and overzooms above), `buffer: 64` and `tolerance: 0.375`, and only once its gate opens (section 15.6).

#### 15.2 Street_Name_Table and the Street_Label_Builder (Req 38, 39, 40)

`data/ref/street_names_1950.json` is compiled by the coordinator in the form of Req 38.1. `pipeline/street_name_table.py` loads it and runs the checks of Req 38.2 before any build, naming each failing entry: a `renames.name_1950` that matches no Manhattan Side under the outline builder's Side matcher (`build_outlines.py`) and no Alias_Table name; a `today`, `tiger`, `from` or `to` that is not a TIGER 2024 Manhattan edge name (edges FULLNAME or featnames FULLNAME); a `today_label` that is not null or a non-empty string different from `today`, or holds a character outside U+0020 to U+00FF (Req 38.11); an entry with no `https://` source; two entries over the same TIGER name and stretch. Until the coordinator commits the file, the builder runs on an empty table and reports `street_name_table_missing`, so labels show Display_Names with no renames.

`pipeline/build_street_labels.py` (`.venv/bin/python pipeline/build_street_labels.py`):

1. **Read** `data/tiger/tl_2024_36061_edges.zip` and `..._featnames.zip` with `tiger_test.read_shp/read_dbf`, the committed `data/outlines/manhattan.geojson`, `data/ref/aliases.json` and the Street_Name_Table. No network (Req 38.9).
2. **Select** edges with MTFCC `S1100`, `S1200` or `S1400` and a non-empty FULLNAME, minus `exclude` names. Ramps (S1630), service drives (S1640), walkways and paths (S1710, S1720, S1730, S1740) are never read (Req 38.5).
3. **Eligibility** per edge, first reason that holds: `side_match` (its Street_Key matches a Side of a Manhattan outline under the Side matcher, aliases included); `rename` (it is the `today` name of a `renames` entry); `inside_outlines` (the edge midpoint lies inside an outline, tested with `polygon.py` over a bbox index of the 2,072 outlines with geometry). Edges with no reason are dropped (A13, Req 38.5).
4. **Names.** Display_Name = the `display` entry for the FULLNAME, else the FULLNAME. Name_1950 = the `renames` entry whose TIGER name is the FULLNAME and whose `extent` covers the edge, else the Display_Name (Req 38.4). Today_Name = that covering entry's `today_label` when it is not null, else the Display_Name (Req 38.1, 40.4; second coordinator round, answer 3). An `extent` `{ from, to }` is turned into a stretch by finding the two corners (`corners.py`, the TIGER node shared by edges of both streets within 15 m) and walking the `today` street's edges between them. The Alias_Table is used only for eligibility, never for a name.
5. **Class.** `avenue` when the Street_Key type is `ave`, `blvd` or `dr`, the name is Broadway, Bowery or Park Row, or the key is in `major`; else `street`.
6. **Runs.** Edges with the same (Name_1950, Today_Name, class) are joined at shared TIGER nodes (TNIDF, TNIDT) into maximal LineStrings. Each walk starts at the end node with the lowest node id, so the result does not depend on input order.
7. **Simplify** with Douglas-Peucker on the ground (local equirectangular metres at the line's mean latitude): 8 m for the Avenue_Label_Set, 2 m for the Street_Label_Set; coordinates rounded to 5 decimal places (Req 39.2).
8. **Write** two FeatureCollections, `avenues.<sha8>.json` (the `avenue` runs) and `streets.<sha8>.json` (every run), with only the properties `n` (Name_1950), `t` (the Today_Name, only when it differs from `n`) and `c` (Req 39.1). The builder exits 1 and writes neither when the avenue file is over 40 KB or the street file over 200 KB gzip, or when a label text holds a character outside U+0020 to U+00FF (Req 39.3, 38.9).
9. **Server copy** `data/ref/rename_extents.json`: for each `renames` entry its `today` Street_Key, its `name_1950` and its stretch as one simplified line (8 m), so the Here_Route can state "In 1950 this street was …" (Req 44.1).
10. **Report** `tests/results/tmp/street-labels-report.json`: counts per eligibility reason, the names eligible only by `inside_outlines` (for the coordinator, Q26), and every excluded name with its reason (Req 38.6).

Expected results on the committed data, checked by tests on the committed files (Req 38.10): TIGER Lenox Ave (its edges FULLNAME; "Malcolm X Blvd" is only a featnames alternate) gives `n: "Lenox Ave", t: "Malcolm X Blvd"` through the entry `{ today: "Lenox Ave", name_1950: "Lenox Ave", today_label: "Malcolm X Blvd", … }`; W End Ave gives `n: "West End Ave"` with no `t`; 6th Ave and Ave of the Americas give `n: "Avenue of the Americas"` with no `t` (Q25: both TIGER names have `display` "Avenue of the Americas", which is also today's official name); Park Ave S at E 20th St gives `n: "4th Ave", t: "Park Ave S"`; no run is named N End Ave or S End Ave. Battery Park City lies outside the 1950 outlines and has no Side, so those two streets fail every eligibility reason; if the report shows otherwise, the coordinator adds `exclude` entries.

#### 15.3 The Vanished_Street_Builder (Req 41)

`pipeline/build_vanished_streets.py` reads `data/ref/manhattan_block_rule.json` (through `block_rule.py`), its `intersections`, the TIGER edges and the committed outlines:

1. For each rule, each numbered street in its range and each block between two consecutive avenues, find the two corners: from `intersections`, or, when one is missing, the crossing of the straight line through the street's two nearest existing corners with the avenue's TIGER line; when the street has fewer than two corners of its own, interpolation by street number between the nearest existing corners of the streets below and above it at that avenue (at most 4 numbers apart). A block with no corner is reported `corner_unresolved` (Req 41.2).
2. A block is a Vanished_Street when no TIGER 2024 edge with the street's Street_Key lies within 20 m of the block midpoint, and an outline whose Sides name the street (Side matcher) has its boundary within 30 m of the block's middle half, its points from 25 % to 75 % of its length (Req 41.1). The middle half keeps an outline that only touches the block at an avenue corner from counting, so a street that ended at an avenue in 1950 is not continued across a superblock that already stood (Stuyvesant Town). The committed outlines keep the polygon and the Side texts, not a polyline per Side, so "a Side within 30 m names the street" is tested as "the boundary of an outline whose Sides name the street passes within 30 m of the block"; this can only be looser where an outline names the street on a far edge, which the San Juan Hill review catches (Q32).
3. Consecutive vanished blocks of one street are merged into one line (Req 41.3). Each line carries `n` (the 1950 name in Display form, for example "W 63rd St") and `e` (the sorted ED ids whose Sides name it) in the public file `vanished.<sha8>.json`; the server copy `data/ref/vanished_streets.json` adds `from` and `to` (the avenue names at the ends) for the Place_Card statement of Req 44.6.
4. A Side naming a street with no TIGER edge that is not a numbered Block_Rule street is reported `no_geometry_source` with no line (Req 41.4, Q31).
5. The report lists every line that touches a San Juan Hill Showcase_ED (31-323 to 31-345) for the checkpoint, and a test asserts no line lies inside ED 31-949 (Req 41.8).
6. Limit: 20 KB gzip (Req 54.1).

#### 15.4 The District_Set (Req 13.14, 54.1)

`pipeline/build_district_set.py` writes `districts.<sha8>.json`: every Manhattan outline with a geometry, the single property `ed`, coordinates at 5 decimal places, simplified at 2 m. The 2,072 outlines measured 49 KB gzip with only their ids; the limit is 60 KB. Label points for the explore District_Labels are computed in the client (`camera.ts labelPoint()`), so the file holds nothing else.

#### 15.5 Shared writing rules

`pipeline/map_data.py` holds what all four builders and the Landmark_Builder share: compact JSON with sorted keys and no timestamp; `sha8` = the first 8 hex digits of the SHA-256 of the bytes; removal of the previous hashed file of the same set; and a merge into `app/src/lib/map/dataManifest.json` (sorted keys) that the Map_Chunk imports, so no manifest request is needed. Exit codes follow `build_map_tiles.py`: 0 ok, 2 a missing input, 1 a failed check or limit with nothing written. A test recomputes each committed file's hash and compares it with its name (Req 54.5).

`next.config.ts` gains `{ source: "/map-data/:file([a-z_-]+\\.[0-9a-f]{8}\\.json)", headers: [Cache-Control: public, max-age=31536000, immutable] }` and the same for `/map-glyphs/:stack([a-z0-9-]+\\.[0-9a-f]{8})/:range(0-255\\.pbf)` (Req 39.5). Fixture_Mode and the E2E_Suite use the same committed files, except the Landmark_Set fixture of section 18.4 (Req 39.6).

#### 15.6 The data gate (Req 39.4, 54.2)

`lib/map/dataGate.ts` exports `filesToRequest(state): MapDataFile[]`, a pure function of `{ firstFrame, zoom, toggles, requested }`. It returns nothing before the first live frame, nothing for a layer that is off, and a file only once its first zoom is reached: Landmark_Set at 11 ("Landmarks" or "Neighbourhoods" on), Avenue_Label_Set at 13, District_Set at 13.5 ("1950 districts" on), Vanished_Street_Set at 14 and Street_Label_Set at 14.5 ("Street names" on). The island calls it on `moveend` and on a toggle change and adds each returned source once. Property 32 covers it.

### 16. Reverse lookup and the Here_Route (Req 19.12 to 19.14, 43)

#### 16.1 Lot_Points and Display_Address (`lib/lot/lotPoints.ts`, pure)

The Lot_Index is unchanged in shape (Req 19.3, 19.12). On load the server groups its keys by `bbl` into Lot_Points:

- **Centroid:** the mean `lat` and `lon` of the entries (entries of one BBL come from one PLUTO record, so they are equal; the mean guards against rounding).
- **Street:** every Lot_Key of one BBL comes from one PLUTO address, so it carries one Street_Key. If a BBL ever holds two (a PLUTO data change), the Street_Key with the most keys wins, then the lexically lowest; a test pins this.
- **Display_Address:** the house number (or, for a range, the lowest and highest numbers joined by an en dash), a space, and the Display_Name of the Street_Key: `format()` of the key with the ordinal suffix restored on a numeric core (`7` becomes `7th`, by the rule `lib/ui/suggest.ts` uses for Suggestions), the street type in title case (`St`, `Ave`), the direction in capitals (`E`), then the Street_Name_Table `display` replacement. Example: `74|e 7 st` becomes "74 E 7th St".
- **Search_Address:** the Display_Address with the lowest house number of a range, and the city `Manhattan`.
- **Lot_Key round trip (Req 19.14, Property 20):** for a single-number Lot_Point, `lotKey(house, street)` of its Display_Address, computed with `keyOf()`, is one of its Lot_Keys. Ordinal removal in `keyOf()` makes "E 7th St" and PLUTO's "EAST 7 STREET" give the same key.

Measured at the data checkpoint (Lot_Index_Builder report, Req 19.13): the 42,550 PLUTO lots give 39,903 Lot_Points, one per BBL written (39,954 Lot_Keys; 15 range records expand into 66 keys). Left out, each lot counted under the first reason it meets in the builder's order: no house number 894, no Street_Key 0, no year 1,651, no position 42, a range wider than the limit 5, a lower-priority duplicate key 55. Of the Lot_Points, 5,572 are Post_1950_Buildings (5,590 keys) and 19,473 carry an Approximate_Year (19,487 keys); 30 keys are conflicts.

#### 16.2 The Reverse_Grid (`lib/lot/reverseGrid.ts`, pure)

- **Projection.** Local metres: `x = (lon − lon0) × 111,320 × cos(lat0)`, `y = (lat − lat0) × 110,574`, with `lon0`, `lat0` the south-west corner of the Manhattan_Tile_Bounds and `cos(lat0)` fixed at the bounds' mid-latitude (40.79°). Over 50 m this differs from the haversine distance by far less than a metre; both the grid and the brute-force reference use the same `groundDistanceM`, so Property 19 compares like with like.
- **Cells.** 100 m squares over the bounds: about 11.2 km × 21.5 km, so 112 × 215 = 24,080 cells. Stored in compressed sparse row form: `cellStart: Int32Array(24,081)` and `pointIdx: Int32Array(N)`, built by a counting sort over the cell ids, plus `x, y: Float64Array(N)` and the BBLs in sorted order. Memory: about 0.1 MB for the cell table and 0.9 MB for 39,000 points.
- **Query.** For a position, read the 3 × 3 cells around its cell (a 50 m radius never reaches further than one cell from the 100 m cell that holds the position), keep points with distance at most 50 m, return the nearest; on equal distance the lowest BBL (Req 43.2). None within 50 m gives `null` (Req 43.3).
- **Cost on Vercel (Node runtime).** Built on the first request of a function instance and kept in module scope. JSON-parsing the about 3 MB Lot_Index takes tens of milliseconds and the counting sort a few more; the budget is 300 ms for the build and 20 ms for a query on the owner's machine (Req 43.7), checked by a timed test on the committed index (measured in task 2.18: a cold grid build of 61 to 63 ms and one warm query of about 0.004 ms). The parsed index takes on the order of 10 to 15 MB of heap, well inside a Hobby function's memory. The Lot_Route and the Here_Route share the same loader, so an instance that serves both parses the file once.

#### 16.3 The Here_Route (`app/src/app/api/here/route.ts`, `lib/here/here.ts`)

`GET /api/here?lat=<lat>&lon=<lon>` or `GET /api/here?bbl=<BBL>`, Node runtime.

- **Validation (Req 43.5).** `lat` and `lon` must match `^-?\d{1,3}(\.\d{1,6})?$` and lie inside the Manhattan_Tile_Bounds; `bbl` must match `^1\d{9}$` (borough 1 is Manhattan); no other key; `bbl` never with `lat` or `lon`. Otherwise HTTP 400 `{"error":"bad_request"}`. Property 33 covers it.
- **Rounding (Req 43.6).** The position is rounded to 5 decimal places before the lookup. The client rounds the same way before it builds the URL, so the same tap spot gives the same URL and a CDN hit.
- **Answer (Req 43.1).**

```json
{
  "lot": { "bbl": "1004340012", "address": "74 E 7th St", "search_address": "74 E 7th St, Manhattan",
           "year": 1897, "approximate": false, "conflict": false, "lat": 40.72716, "lon": -73.98672,
           "name_1950": null },
  "districts": [ { "ed": "31-533", "sides": ["E 7th St", "1st Ave", "E 6th St", "2nd Ave"] } ],
  "neighbourhood": { "name": "Lower East Side", "name_today": "East Village" },
  "landmark": { "id": "…", "name": "…", "distance_m": 120 },
  "vanished": null
}
```

  The values above are illustrative except the 74 E 7th St year, district and centroid, which come from the committed data. `districts` lists every Manhattan outline that contains the Lot_Point centroid, or the position when `lot` is null, sorted by ED, using the resolver dataset's Flatbush index and point-in-polygon (`lib/resolver/dataset.ts`). `neighbourhood` and `landmark` come from `lib/here/nearest.ts` over the server Landmark_Set (1,500 m and 300 m, distance rounded to 10 m). `vanished` is the Vanished_Street of the server copy within 20 m of the position (point-to-segment distance), as `{ name, from, to }`. `name_1950` is set when the lot's Street_Key is the `today` key of a `rename_extents` entry and the centroid lies within 40 m of its stretch.
- **By BBL (Req 43.4).** The same object for that Lot_Point, or HTTP 404 `{"error":"not_found"}`.
- **Headers (Req 43.6).** `Cache-Control: public, max-age=86400, s-maxage=86400` and `CDN-Cache-Control: public, max-age=86400` on 200 and 404; `Cache-Control: no-store` on 400.
- **No network, no model call (Req 43.6).** It reads only `data/lot_index.json`, `data/manhattan.geojson`, `data/landmarks.json`, `data/vanished_streets.json`, `data/rename_extents.json`, `data/street_names_1950.json` (display names) and `data/aliases.json`, all listed in `outputFileTracingIncludes` for this route and copied by `copy-data.mjs`.
- **Logging (Req 30.10).** One line per request: `here_ok` with `found: true|false` and the elapsed ms, `here_bad_request`, `here_not_found` or `here_error`. No position, BBL, address or client address.

**Pin placement (Req 43.9).** With a lot, the Place_Pin sits at the Lot_Point centroid (a solid Pin style); with none, a hollow dashed ring at the tap position.

**No-lot cases.** A tap in the Hudson or the East River lies outside every 1950 outline and has no lot within 50 m: "Outside the 1950 districts" (Req 44.7). A tap deep inside Central Park lies inside the park's 1950 district but usually more than 50 m from any lot centre: "No building lot here" (Req 44.5). A tap on a large post-1950 superblock may find today's lot (Q28).

### 17. The Place_Card and What's here (Req 44, 45)

#### 17.1 State machine (`PlaceCard.tsx`, `MapController.card`)

```mermaid
stateDiagram-v2
  [*] --> closed
  closed --> pending: tap (tap.ts says tap) or What's here or Enter on canvas or place= in URL
  pending --> lot: /api/here 200, lot not null
  pending --> noLot: 200, lot null, districts not empty
  pending --> outside: 200, lot null, districts empty
  pending --> error: failure or 8 s timeout
  lot --> searching: Place_Action
  searching --> [*]: Panel shows the Reading_Screen (card closes)
  lot --> closed: close or Escape
  noLot --> closed: close or Escape
  outside --> closed: close or Escape
  error --> closed: close or Escape
  lot --> pending: another tap
  noLot --> pending: another tap
  outside --> pending: another tap
```

- **Pending (Req 44.11).** The card's heading area is rendered at its final height with "Looking up this spot" in it, so the answer replaces text in place and moves no other element.
- **Lot (Req 44.1, 44.4).** Top to bottom: heading with the Address_Phrase of the Display_Address (a range shows "242–248 West 64th Street"); the year text of `placeYearText()` (Req 20.10); "In 1950 this street was {Name_1950}." when `name_1950` is set; the districts with their Sides as text, "In 1950: district 31-533" or "In 1950: districts 31-549 and 31-551" (Req 44.2); "Neighbourhood in 1950: {name} (nearest named area)" with "today: {name_today}" when it differs; "Nearest 1950 landmark: {name}, {distance} m" as a button that opens the Landmark_Card; the Vanished_Street statement when present; for a range "The search reads number {lowest}." above the action; the **Place_Action** "See who lived here in April 1950"; the text link "See this lot in 1940 at the Municipal Archives"; the close button.
- **No lot (Req 44.5).** "No building lot here", "No lot centre lies within 50 m of this spot.", the districts, neighbourhood and landmark; no Place_Action, no archives link.
- **Outside (Req 44.7).** "Outside the 1950 districts" with the neighbourhood and landmark when present; no Place_Action.
- **Vanished (Req 44.6).** "{name} between {from} and {to} ran here in 1950 and is no longer on the map." in `--paper`, with a short dashed `--oxblood` rule beside it as the key to the map line.
- **Error (Req 44.8).** "This spot couldn't be looked up right now." with the close button; the map keeps working.
- **Close (Req 44.10, 15.8).** The Panel shows what it showed before; the Place_Pin is removed.

#### 17.2 One action, handed to the existing Search (Req 17.14, 44.2, 44.3, 30.11)

The card has exactly one primary action, and only in the `lot` state. Several districts are stated as one sentence with no control per district, because the Search reads every candidate itself (owner rule, no picker). Activating the action sets the field text to the Search_Address ("74 E 7th St, Manhattan") and calls `submitSearch(splitSearchField(text))`, the same two functions the Map_Search_Field's submit calls. From there the Lookup_Orchestrator, its limits, caching and cost are the unchanged experience path. Before the action the card has made one request, `/api/here`, and no resolve, lookup, scan or read request; the E2E_Suite checks the request log (Req 35.11).

#### 17.3 Tap detection (`lib/map/tap.ts`)

The `then` map is created with `clickTolerance: 6`. `tap.ts` keeps the `pointerdown` position and time and classifies the `pointerup` as a tap when it is within 6 px and 500 ms and not on a Map_Control (Req 37.3). A tap is acted on after 300 ms unless a `dblclick` (or MapLibre's double-tap zoom) arrives first, so a double-tap or double-click only zooms (Req 37.4). Drags, pinches and wheels never reach `tap.ts`. A tap first tests the `landmarks` layer (44 × 44 px box on touch, 24 × 24 px with a mouse), then `landmark-line` within 12 px, and otherwise calls `openPlaceAt(lngLat)`.

#### 17.4 Opening a card from a record (Req 44.9, A15)

On a Map_Record, opening a card calls `router.push("/?at=…&place=…")` (or `landmark=`), one history entry. The `(map)` layout keeps the map mounted, so the camera does not move. The card shows "Back to {address}", which calls `router.back()`; the browser's Back does the same. The record route is restored from the App Router cache with its Record_Panel unchanged. On Map_Home and the Map_Exhibition, opening a card only updates the Camera_URL with `replaceState` (section 19).

On the Map_Exhibition, the card shows "Back to San Juan Hill", which closes the card and restores the Exhibition_Text (Req 24.9).

### 18. Neighbourhoods and landmarks (Req 46 to 51)

#### 18.1 The Landmark_Validator (`pipeline/landmark_table.py`, Req 47)

A plain-Python validator (no schema library), used by the Landmark_Builder, by `tests/test_landmark_table.py` on the committed Landmark_Table and the Landmark_Fixture, and offline only (Req 47.6). It returns a sorted list of `(json_path, rule)` violations; an empty list means valid. Rules, each with its path such as `$.landmarks[3].sources[0].url`:

- Top level: exactly `version` (integer 1), `compiled` (ISO date `YYYY-MM-DD`), `landmarks`, `neighborhoods` (Req 47.1).
- Landmark fields exactly as Req 47.2, types and enums checked, with the added `route`: null or a non-empty list of legs `{ along, from, to }`, three non-empty strings each. `min_zoom` a number from 11 to 18.
- Neighbourhood fields exactly as Req 47.3; `point` null or `[lon, lat]`.
- `id` unique within its list and matching `^[a-z0-9]+(-[a-z0-9]+)*$`.
- At least one source; each source has non-empty `title` and `evidence` and a `url` starting with `https://`.
- A Point or `point` inside the Manhattan_Tile_Bounds.
- `note` at most 160 characters; `name`, `name_1950` and `fate` at most 60.
- `kind` `el` or `highway` needs a `route` and a null `geometry`; any other `kind` must have no `route`.
- `built` null or a string of at most 80 characters, kept exactly as the source states it ("1906–1908", "1890; rebuilt after a 1911 fire"); `built_year` null or an integer equal to the first four-digit year (`\b\d{4}\b`, first match) that `built` states, and null when `built` is null or states none (Req 47.2, 47.4; second coordinator round, answer 17).
- `built_year` later than 1950 needs `status_1950: under_construction`.
- A non-null `geometry` or `point` needs a non-empty `coord_source` or `point_source`.
- Every name drawn on the map (`name`, `name_1950`, `name_today`) uses only U+0020 to U+00FF.
- Any unknown field is a violation, which also keeps person data out by construction (Req 30.9, Q38).

#### 18.2 The Landmark_Builder (`pipeline/build_landmarks.py`, Req 48)

1. Validate; stop with exit 1 and the violation list on any violation.
2. **Place by corner (Req 48.1, 48.2).** A Landmark with null `geometry`, no `route`, and a `location_text` matching `^(?P<a>.+?)\s+(?:&|and)\s+(?P<b>.+)$` is placed at the corner of streets `a` and `b`: the Block_Rule `intersections` entry, else the TIGER node shared by edges of both streets within 15 m (`corners.py`). Its `coord_source` becomes "corner of {a} and {b}, TIGER/Line 2024". Anything else is left out and reported `unplaced`.
3. **Lines from routes (Req 48.3, 48.4).** For each leg, find the `from` and `to` corners on the `along` street as above, take the shortest path along that street's TIGER edges between them (Dijkstra on edge length, ties by lower TLID), join the legs in order, simplify at 5 m, round to 5 decimal places. A leg that cannot be followed leaves the Landmark out, reported `route_unresolved` with the leg index.
4. **Neighbourhoods.** A null `point` is reported `no_point` and not drawn (Req 46.5).
5. **Write (Req 48.5).** `landmarks.<sha8>.json`: one FeatureCollection with Point and LineString features holding only `id`, `name`, `name_today`, `kind`, `status_1950`, `fate`, `fate_kind`, `built`, `note`, `sources`, `confidence`, `min_zoom`, `from_route`, and neighbourhood Point features holding only `id`, `name_1950`, `name_today` and a `nb: true` flag. The same content goes to `data/ref/landmarks.json` for the Here_Route. Limit 40 KB gzip (Req 54.1).
6. **Report** `tests/results/tmp/landmarks-report.json` with `unplaced`, `route_unresolved` and `no_point` entries.
7. **No table (Req 48.8).** While `data/ref/landmarks_1950.json` is absent, the builder writes an empty FeatureCollection and reports `landmark_table_missing`; the Landmark_Layer and Neighbourhood_Labels draw nothing, and the Landmarks_In_View says "No 1950 landmarks in view."

#### 18.3 On the map and in the Panel (Req 46, 49, 51)

- **Neighbourhood_Labels** (Req 46.1 to 46.3): `neighbourhoods` layer, zoom 11 to below 15, Inter Tight SemiBold capitals at `text-letter-spacing: 0.3`, `--paper` on an `--ink` halo, second line "today: {name_today}" at 0.7 scale when it differs. Collision as in 5.1.
- **Landmark_Markers** (Req 49.1 to 49.3): `landmarks` layer filtered by `min_zoom` (`["<=", ["get", "min_zoom"], ["zoom"]]`), icon `lm-<kind>-<fate>` and name, `text-optional: true`.
- **Landmark_Lines** (Req 49.4): zoom 12 and up.
- **Landmarks_In_View** (`lib/map/landmarksInView.ts`, pure; Req 51): from the Landmark_Set features whose Point, or any vertex or segment of whose line, is inside the visible bounds: sort by ground distance from the visible-area centre (ties by `id`), take 12, each a link "{name}" (accessible name "{name}, 1950 landmark") followed by its `fate` as text; more than 12 ends with "and {k} more; zoom in to see them"; none gives "No 1950 landmarks in view."; "Landmarks" off gives "Landmarks are switched off." Updated on `moveend` at most once per 300 ms, with no live region, at the bottom of the Panel so that no element above it moves (Req 51.5, Q40). Neighbourhood features are not listed.

#### 18.4 The Landmark_Card (Req 50)

Top to bottom: `name` as the heading; "Today: {name_today}"; the state line from `status_1950` ("Standing in April 1950", "Operating in April 1950", "Under construction in April 1950"); "Built {built}"; the `fate`; the `note`; "Some details are less certain; see the sources." for `confidence: medium`; the route line of Req 31.9 when `from_route`; the sources as links named by their titles; the Compare_Action "Compare with today"; the close button (Req 50.1, 50.3, 31.8). It renders only Landmark_Set text plus those fixed strings (Req 50.2). The Compare_Action applies `compareView()` (Req 50.4, 21.11). A card opened for a Landmark outside the view (Landmarks_In_View, Nearest_Landmark, Camera_URL) moves the camera with `cardMove()` (Req 50.5). Close restores the previous Panel content (Req 50.6).

#### 18.5 The Landmark_Fixture

`app/tests/fixtures/map/landmarks_fixture.json` is a valid Landmark_Table holding entries copied unchanged from the committed table for the two Demo_Areas, including one Landmark whose Compare_Action camera the E2E_Suite uses. It can only be written once the committed `data/ref/landmarks_1950.json` (`ab6daf9`) passes the validator, after the coordinator adds the `route` legs, the corner `location_text` values and `built_year` (Q33); until then the landmark E2E flows are skipped with a stated reason, and the validator and builder are tested on generated tables only. Generated tables give `built` as a source-style string (a year, a range with an en dash, or a year with a clause) or null, with the matching `built_year`; violations include an over-long `built`, a `built_year` that differs from the first year in `built`, and a `built_year` after 1950 without `under_construction`. Its built set is committed as `landmarks_fixture.<sha8>.json` and named in `dataManifest.json`; a Fixture_Mode build (decided at build time, like the badge) reads that file in the client and its server copy in the Here_Route, so the E2E results do not change when the real table grows.

### 19. The Camera_URL (Req 52, 30.8)

**Grammar** (`lib/map/cameraUrl.ts`):

```
camera-query = at-param [ "&" card-param ]          ; written in this order; read in any order
at-param     = "at=" lat "," lon "," zoom "z"
lat          = [ "-" ] 1*2DIGIT "." 5DIGIT           ; exactly 5 decimals
lon          = [ "-" ] 1*3DIGIT "." 5DIGIT           ; exactly 5 decimals
zoom         = 1*2DIGIT [ "." ( NZDIGIT / DIGIT NZDIGIT ) ]   ; up to 2 decimals, no trailing zero
card-param   = "place=" "1" 9DIGIT                   ; a Manhattan BBL
             / "landmark=" id                        ; id = ^[a-z0-9]+(-[a-z0-9]+)*$
NZDIGIT      = %x31-39
```

Example: `/?at=40.72680,-73.98620,17z&place=1004340012`.

- **Format.** `lat` and `lon`: round to 1e-5 with `Math.round(v × 1e5) / 1e5`, then `toFixed(5)`; `zoom`: `toFixed(2)` with trailing zeros and a bare point removed. The string is built by hand so the commas stay unescaped (commas are allowed in a query; `URLSearchParams.toString()` would write `%2C`).
- **Parse.** `URLSearchParams` (so `%2C` is also read), then the grammar above, then the checks: inside the Manhattan_Tile_Bounds, zoom from 11 to 19.5, not both `place` and `landmark`. A failing `at` is ignored (the page uses the Home_Camera or the Landing_Camera); a failing or doubled card parameter is ignored (no card). An unknown BBL (Here_Route 404) or Landmark id opens no card. Nothing shows an error, and the next write puts the canonical form back (Req 52.4).
- **Round trip (Req 52.3, Property 21).** `parse(format(c))` equals `c` rounded to the precision above, and `format(parse(s))` equals `s` for every canonical `s`.
- **Writing (Req 52.2).** On `moveend` and on a card opening or closing, a trailing 500 ms debounce writes `history.replaceState(history.state, "", path + "?" + query)`. The App Router of Next.js 14.1 and later syncs native `replaceState` with `useSearchParams`; the executing task confirms this in the installed version's docs. The only `pushState` is the record-to-card navigation of section 17.4 (A15).
- **Reading (Req 52.5, 52.6, 23.7).** `place=` fetches `/api/here?bbl=` and opens the Place_Card with its Place_Pin, at the `at` camera or centred on the Lot_Point at zoom 17. `landmark=` opens the Landmark_Card at the `at` camera or centred on the Landmark at `min_zoom + 1`. Map_Home with a Camera_URL loads the Map_Chunk after its LCP (Req 29.5); the Hero_Image still paints first and the live map cross-fades over it, and the alignment check of Req 29.4 applies only at the Home_Camera.
- **What the URL may hold (Req 30.8, 52.8).** The path (the Record_URL path on a Map_Record) plus `at` and at most one of `place` or `landmark`. Every other query parameter is dropped at the next write, except the parameters of the experience Record_URL format (read from the experience code's own list, `RECORD_URL_PARAMS`). No person value, typed text, Divider, Year_Switch or Layers_Control state is written, and nothing goes to `localStorage`, `sessionStorage` or cookies (Req 30.5, 22.5, 53.2). Property 22 covers it.
- **Static HTML (Req 52.7).** The page never reads `searchParams` on the server, so the prerendered HTML is the same for every Camera_URL.
- **Share (Req 52.9, 52.10; second coordinator round, answer 14).** `components/map/ShareButton.tsx`, a native `<button>` named "Share", sits in the Card_Actions of the Place_Card and the Landmark_Card and in the Record_Panel's action row. On activation it flushes the pending 500 ms Camera_URL write, builds `location.origin + path + "?" + format(camera, card)` and calls `navigator.clipboard.writeText`. On success a visually quiet `role="status"` (`aria-live="polite"`) region beside the button says "Link copied" and is cleared after 4 s. When `navigator.clipboard` is missing or the promise rejects, a `<input type="text" readonly>` named "Link to this view" appears beside the button holding the same URL, is focused and has its whole text selected. The button is not a Choice_Control and is excluded from Property 18 by role and name (Req 33.7). It writes nothing to storage and sends nothing to the server.

### 20. The Layers_Control (Req 53)

`LayersControl.tsx`: a button named "Layers" with `aria-expanded` and `aria-controls`, at least 44 × 44 px, opening a `fieldset` named "Map layers" (its `legend`) with four native checkboxes "1950 districts", "Landmarks", "Street names" and "Neighbourhoods" (Req 53.1). All four are on at every page load; the state lives in the controller for the tab and is stored nowhere (Req 53.2, Q39). Space toggles a checkbox (native), Tab moves through them, and Escape or a click outside closes the group and returns focus to the button (Req 53.4). The open group is at most 240 px wide and absolutely positioned over the Map_View (Req 53.5).

`lib/map/layerVisibility.ts` (pure) maps the toggles to layer visibility:

| Toggle | Layers |
|---|---|
| 1950 districts | `districts-explore`, `districts-explore-label` |
| Landmarks | `landmarks`, `landmark-line-casing`, `landmark-line` |
| Street names | `streets`, `avenues`, `streets-sides`, `vanished-casing`, `vanished-line`, `vanished-label` |
| Neighbourhoods | `neighbourhoods` |
| (none, always visible while a Search or record shows them) | `search-district-fill`, `search-district-line`, `search-district-label`, `search-vanished-*`, `pin-halo`, `pin`, `place-pin`, `pin-blocker` |

A change calls `setLayoutProperty(id, "visibility", …)` at once (Req 53.3). The only Panel text a toggle can change is the Landmarks_In_View statement (Req 51.4, 53.3). The Search overlays have no toggle (Req 13.14, 53.6, Property 28). A layer whose data failed shows "not loading right now" beside its checkbox (Req 14.7). The Layers_Control is a Map_Control and its checkboxes are excluded from the no-choice property by role and name (Req 33.5, Property 18).

### 21. Budgets and performance (Req 29, 54)

| Measure | Limit | Expected | How it is kept |
|---|---|---|---|
| First-load JS of Map_Home, Map_Record, Map_Exhibition | 170 KB gzip each, no Map_Engine code (Req 29.6) | unchanged from today, the map is lazy | `next/dynamic` island; Budget_Check reads the `(map)` route keys of the build manifest |
| Map_Chunk JS | 300 KB gzip (Req 29.7) | MapLibre about 210 to 250 KB plus our map code and icons about 25 to 35 KB | No other runtime package; icons as inline SVG paths of at most 1.5 KB; if over, trim our code first, then fall back to `5.24.1` and report (Req 7.1) |
| Map_Chunk CSS | 12 KB gzip | about 4 KB (MapLibre's CSS) | Only `maplibre-gl.css` and our module CSS |
| Map_Engine worker | 160 KB gzip, separate from the Map_Chunk (task 5.9) | 147.1 KB measured (`maplibre-gl-worker.mjs` of 6.18.0, task 5.9) | A static copy in `public/map-engine/maplibre-gl-worker-<version>.js`, fetched by the map's worker thread only after the Map_Chunk starts the map, so it is in neither the Map_Chunk sum nor any first-load JS. The Budget_Check prints it with its limit (`MAP_WORKER_LIMIT_KB`) and fails above it; no worker file copied yet prints an info line |
| District_Set | 60 KB gzip | 49 KB measured | 2 m simplification, ids only |
| Avenue_Label_Set | 40 KB gzip | about 20 to 30 KB | 8 m simplification, merged runs |
| Street_Label_Set | 200 KB gzip | below the 174 KB measured raw | 2 m simplification, merged runs; builder fails above the limit |
| Vanished_Street_Set | 20 KB gzip | a few KB | merged blocks |
| Landmark_Set | 40 KB gzip | 0 until the table is committed | fields limited by Req 48.5 |
| Map_Glyphs | 120 KB uncompressed each, at most four | two files of 50 to 90 KB | Latin-1 only |
| Map_Data + glyphs at the Home_Camera before any move | 250 KB gzip (Req 54.3) | Landmark_Set + Avenue_Label_Set + two glyph files, about 100 to 170 KB | data gate: nothing below its first zoom |
| CLS on every Map_App page | exactly 0 (Req 29.12) | 0 | backdrop reserves the viewport; every control, notice, card and the Layers_Control absolutely positioned or at its final height; Landmarks_In_View at the Panel foot; pending card at final height |
| First Map_Intent to first live frame | 1.5 s at 1440 × 900 (Req 29.13) | | first frame needs only Then_Layer tiles, no Map_Data or glyphs |
| First live frame to Avenue_Labels and Neighbourhood_Labels drawn | 1.0 s (Req 29.14) | | gate opens on the first frame; files are small and on our origin; parse in the worker |
| Longest main-thread task while panning at zoom 15+ | 100 ms (Req 29.15) | | GeoJSON parsing and tiling in the worker; MapLibre's placement is time-sliced across frames; the `move` handler only syncs the one follower map and writes one DOM transform; Landmarks_In_View (300 ms), Camera_URL (500 ms) and the longest-edge District_Label run on `moveend` only |

The Lighthouse floors of Req 29.8 to 29.10 are unchanged. The E2E_Suite measures the Home_Camera transfer by summing `transferSize` of `/map-data/` and `/map-glyphs/` resource entries, the label timing with a `sourcedata` plus `idle` probe exposed only in Fixture_Mode builds, and long tasks with a `PerformanceObserver` of type `longtask` during a scripted two-second pan.

### 22. The answer screens re-hosted in the Panel (Req 55, 13.16, 18.13, 4.6)

- **Fonts (Req 55.1).** The Offline demo screen and the Fixture_Mode miss screen (`components/FixtureMiss`) set their body text in `var(--font-text)` and only the heading in `var(--font-display)`. A component test checks the computed classes.
- **One limit statement (Req 55.2).** When the Search_Report `message` already states that the reading limit was reached (the reader's budget stop), the Partial_Answer leaves out the separate budget sentence of experience Req 38.8; otherwise it shows that sentence. `answer.ts partialStatements(report)` is pure and a test checks the limit is stated once in the `partial` scenario.
- **Retry button (Req 55.3).** "Search again" gets `margin-block-start: var(--space-block)`, `min-height: 44px`, `min-inline-size: 44px`; an E2E bounding-box check asserts it touches no other element at both Viewports.
- **found_unconfirmed (Req 55.4, 18.13)** as in section 7; **several districts (Req 13.16)** as in section 5.1.
- **The ledger before the first sheet (Req 4.6)** as in section 9.
- **Review (Req 55.5).** The group 6 checkpoint reviews these screens at 390 and 1440 px.

### 23. The colour photo: Colour_Tone (Req 56, 57)

**[Added 26 Nov 2026, coordinator. Replaces the Duotone and the Muted_Tone of section 2 "Toning"; the No_Data detection of section 2 stays as it is.]**

#### 23.1 Why masks from vector data, and nothing from neighbouring pixels

The mock (`docs/design/colour-and-map-view/colour_mock.py`) read the photo's local texture to find water, piers and block brightness. A tile proxy sees one 256 × 256 tile at a time, so any step that reads a neighbourhood of photo pixels gives different answers on the two sides of a tile edge, and the seam shows. The product therefore splits the work:

- **From vector data, in world coordinates:** everything spatial. That means the water (Shoreline_1950, so the 1950 shoreline and piers are already in it), the parks and the streets. These become the Class_Masks.
- **From the pixel itself:** everything photographic. That means lightness, the stone and brick mix, and the water calm. Each is a fixed function of the one source pixel.
- **The one exception:** the No_Data detection of section 2. It already reads a neighbourhood. Its output is flat `--ink` with grain, so a disagreement at a tile edge falls between two ink areas and does not show. It is unchanged.

#### 23.2 Colour_Mask_Data

`pipeline/build_colour_masks.py` (offline, no network) writes `data/ref/colour_masks.json`. Its shape is `{ version, sha8, water: [Polygon...], park: [Polygon...], street: [{ w, line }] }`, with coordinates `[lon, lat]` at 6 decimals and sorted keys.

- **water:** Shoreline_1950 (section 24.2), clipped to the Manhattan_Tile_Bounds grown by 500 m, holes kept.
- **park:** TIGER 2024 AREALM, MTFCC K2180 to K2189, from the NY and NJ state files, clipped the same way.
- **street:** TIGER 2024 edges of MTFCC S1100 to S1400 from every county edges file in `data/tiger/` (Manhattan now; Brooklyn, Queens and the Bronx once `fetch_data.sh` has them). `w` is the drawn width in metres: 28 for an Avenue_Class line (the Street_Label_Builder's `is_avenue` rule), 16 otherwise.
- **land** (amended 29 Nov 2026, task 20): the Land_Mask, every polygon of the 1950 Manhattan district outlines (`data/outlines/manhattan.geojson`), clipped and simplified the same way (2,067 polygons, about 240 KB). `toneTileRaw` runs `keepLandPhotographed` after `noDataMask`: only when the mask has a pixel, it rasterises `landCoverage` for the tile and clears every No_Data pixel within `LAND_REACH` = 2 px of a pixel at least half covered (the outlines are simplified one by one, so hairline cracks open between neighbours). On the 880 recorded `1951` tiles this clears exactly the two East Harlem tiles where bright roofs were inked and changes no New Jersey or water No_Data; the Hero_Image is byte-identical. `TONE_ALGORITHM_VERSION` 4.
- **Simplification:** Douglas-Peucker at 1 m on the ground.
- **Limits and copies:**
  - The file is at most 3 MB.
  - `copy-data.mjs` copies it, and `outputFileTracingIncludes` adds it to `/api/tiles` only.
  - A test asserts that no `app/src` client module imports it and that it is absent from `public/`.

#### 23.3 The Class_Mask rasteriser

`app/src/lib/tiles/masks.ts` is pure, with no sharp. On first use it converts the Colour_Mask_Data to world units (Web Mercator 0..1) once per server instance and indexes each feature's bounding box on a zoom-12 grid.

For a tile `(z, x, y)` it returns three coverage arrays (water, park, street) of `(256 + 2m)²` bytes, 0 to 255, with margin `m` (0 in production, 1 in the seam test).

- **Sampling:** pixel `(i, j)` covers the world-pixel square `[256x − m + i, +1) × [256y − m + j, +1)` at zoom `z`. Coverage is the share of its 4 × 4 sub-sample points (at offsets `(a + 0.5)/4`) that fall inside. Sample positions and vertex coordinates are absolute world-pixel numbers, never offsets from a tile origin. Two tiles therefore compute bit-identical coverage for any world pixel they share (Property 34).
- **Polygons:** even-odd scanline fill per sub-sample row, over the edges whose y-range meets the tile.
- **Lines:** a sub-sample is inside when its distance to a segment is at most `w/2`. `w` is converted to world pixels at the segment midpoint's latitude, so it is the same for every tile.
- **Zoom:** the street mask is computed only at zoom 15 and above.

#### 23.4 Colouring a pixel

1. **Lightness:**
   - `g` is the gray value (integer weights 299, 587, 114).
   - `t = gamma(soft(levels(g)))` uses the existing per-layer `TONE.levels`, `softness` and `gamma`. Those constants were frozen from the Fixture_Tile_Set percentiles, so nothing is measured per tile.
2. **Ramps:**
   - Each class ramp is the steering's stops spaced evenly over `t` from 0 to 1, interpolated linearly in sRGB.
   - The ramps live in `TONE.ramps`, and a test compares them with `.kiro/steering/design-system.md`.
3. **Built:** `mix(stone(t), brick(t), wb)` with `wb = 0.65 × (1 − smoothstep(0.30, 0.75, t))`. Darker roofs lean to brick and bright ones to limestone, which uses the photograph's own light and dark and invents no colour.
4. **Layers, by coverage:**
   - `park(t)` over built, by park coverage.
   - `water(tw)` over that, by water coverage, with `tw = 0.30 + 0.45 × (t − 0.30)` clamped to [0, 1], which calms ripples and glare.
   - At zoom 15 and above, `street(t)` at `0.55 × street × (1 − water)`.
5. **No_Data:** No_Data pixels (section 2) are `--ink` with the fixed grain, last, over everything.
6. **Output:** round to integers. JPEG at the quality the 45 KB cap already uses (`mozjpeg`, fixed options), so the output is deterministic for one sharp version.

`TONE_ALGORITHM_VERSION` becomes 3. The Tone_Version hashes the constants, the algorithm version, the Upstream_Layer names and the Colour_Mask_Data `sha8`.

**Mock defects:**
- **Brown patches near the piers:** water now comes only from the vector mask, and no step looks for structures on the water. A ripple band is therefore water at a calmed lightness. Piers come from Shoreline_1950, so they are land.
- **The light line at the No_Data edge:** the No_Data grow step (section 2) takes the bright fringe. The fringe pixels that remain are water at `tw`, whose top colour is the ramp's `#7FA3AD`, not a light line.

The checkpoint looks at both on the recorded Hudson tiles.

#### 23.5 The Light_Grade for `today`

In HSL, the hue is kept, the saturation becomes `0.85 × s`, and the lightness goes through the levels `[16, 244]` and gamma 1.05. If integer rounding would raise the saturation above the source's, the neutral gray of the same lightness is used. This replaces the Muted_Tone, and Property 8 is restated as "saturation never rises and hue is kept within 2° for source saturation ≥ 0.1".

#### 23.6 The Original_View

- **Query:** `tone` is optional and its only value is `original`. Any other value, a repeated `tone` or `tone` on `today` is a 404, like any unknown query key; `tone=original` keeps the cache rules and the Tone_Version.
- **Output:** the gray value through `TONE.levels` only, as a single-channel JPEG within 45 KB.
- **On the map:** the island adds a second raster source and layer, `aerial-original`, above `aerial` on the first use of the toggle. It shows that layer while the toggle is pressed and hides it otherwise, so tiles already loaded stay loaded.
- **Press and hold:**
  - `pointerdown` starts a 250 ms timer.
  - A `pointerup` before the timer fires is a click, which toggles.
  - After the timer, the Original_View shows until `pointerup` or `pointercancel`, and the previous state then returns.
  - Enter and Space toggle.

#### 23.7 CPU budget

`app/tests/tiles/toneBudget.test.ts` colours a fixed, evenly spread sample of 20 recorded tiles, all zooms and both historic layers, three times each. It asserts a CPU time (`process.cpuUsage`) of at most 60 ms per tile at the 95th percentile.

Per tile the best of the three runs counts, and the test runs only with `TONE_BUDGET=1`, as its own step of `scripts/e2e.sh` (the full set, recorded in `tests/results/tmp/tone-budget.json`): under the regression check's parallel load the CPU time of a tile is not its own cost. **[As built 26 Nov 2026.]**

### 24. The drawn map and the 1950 shoreline (Req 58, 59, 60)

#### 24.1 The Shoreline_Tile_Set (coordinator step)

The Tile_Recorder gets a plan named `shoreline`: every zoom 15 tile of the `1951` layer that meets a 400 m buffer of the TIGER shoreline inside the Manhattan_Tile_Bounds, excluding tiles wholly in the No_Data area. That is about 350 tiles.

- The coordinator runs it with the key, as for the Fixture_Tile_Set (task 4.4); the key never enters a Kiro session.
- The raw tiles go to `data/shoreline-tiles/`, which is gitignored, with a committed `manifest.json` of their SHA-256 hashes.
- The builder runs from those files offline.

#### 24.2 The Shoreline_Builder

`pipeline/build_shoreline_1950.py` works at zoom 15, about 4.8 m per pixel.

1. **Seed:** rasterise TIGER water inside the 400 m band.
2. **Water rule:** a pixel is water when its gray value is at most `T_w` and its 5 × 5 standard deviation is at most `S_w`. Both constants are measured once from the recorded open water and land, then written in the file.
3. **Grow:** water grows from the seed through pixels that pass the rule, never past the band. Everything else in the band is land.
4. **Clean-up:** a 1 px morphological open and then close.
5. **Piers:** land components in the band that touch the shore and lie outside TIGER land are 1950 piers.
6. **No_Data:** No_Data pixels (section 2) keep TIGER water.
7. **Corrections:** `data/ref/shoreline_corrections.json` is applied last. It is sourced and holds Battery Park City as water at least.
8. **Output:** marching squares, then Douglas-Peucker at 2 m, then 6 decimals. It writes `data/ref/shoreline_1950.json` (water polygons and pier polygons).
   - The report goes to `tests/results/tmp/shoreline-report.json`: each difference from TIGER above 2,000 m², with its area and kind.
   - The review image goes to `tests/results/tmp/shoreline-review.png`: 1950 water in blue and piers in amber over the aerial, with the TIGER shore as a line.

Without the tile set, steps 1 to 6 are skipped and the report says `shoreline_tiles_missing`.

**As built (26 Nov 2026, coordinator).** The recorded set is 175 tiles (`app/scripts/record-shoreline.ts`: every zoom 15 tile whose water coverage is mixed, plus the all-water tiles beside them). In the 1951 photograph the pier sheds are darker than the water, so step 2 is replaced by a structure test: within TIGER water of a water body of at least 1 km² (rivers and harbour, not park lakes) and within 400 m of TIGER land, a pixel is a structure when it differs by more than 22 gray levels from the local water level (the mean of smooth water pixels over about 300 m) or its 5 × 5 gray range exceeds 34; pixels within 12 px of the blank survey area and of the TIGER bridge lines (carried 1.2 km on across the county line) are never structures. After a 1 px closing and opening, the components joined to TIGER land with at least 70 px (about 1,600 m²) are the 1950 piers, traced along pixel edges into one even-odd polygon and simplified at 2 m. No TIGER land is turned into water except by the sourced corrections. The Colour_Mask_Data carries the piers as `pier`, and the rasteriser subtracts their coverage from the water's.

#### 24.3 The Basemap_Set

`pipeline/build_basemap.py` writes `app/public/map-data/basemap.<sha8>.json`, at most 120 KB gzip. Each feature has one property `k`:

- `land`: Manhattan, TIGER cousub COUNTYFP 061;
- `pier`: from Shoreline_1950;
- `water`: Shoreline_1950, simplified at 4 m;
- `park`;
- `rail`: TIGER R1xxx edges of the Manhattan file.

Other land is the style's background colour. The Drawn_Map's streets are the Street_Label_Set lines (both classes), drawn as lines. **[As built 26 Nov 2026: in Map the data gate requests the Basemap_Set, the Avenue_Label_Set and the Street_Label_Set from zoom 11 and does not wait for a raster first frame; the island's first live frame in Map is the first frame with the Basemap_Set drawn. The style is built in the Base the Camera_URL names, so a page opened with `base=map` requests no tile at all.]** Req 40.7 ("no line under a Street_Label") applies to Photo only. While the Base is Map, the data gate requests the Avenue_Label_Set from zoom 11 and the Street_Label_Set from zoom 13. Other boroughs are drawn as plain land; this is a Manhattan map.

#### 24.4 Layers and the Base

The design 5.1 order gains, right above the raster layers and below `districts-explore`:

`map-land`, `map-pier`, `map-water`, `map-park`, `map-park-edge`, `map-avenue-casing`, `map-street-casing`, `map-street`, `map-avenue`, `map-rail`, `map-el`.

`map-el` takes the `el` and `highway` routes of the Landmark_Set once group 7 builds them; until then the layer has no data.

**Widths:**

| Line | Zoom 12 | Zoom 14 | Zoom 17 | Casing |
|---|---|---|---|---|
| Street | 0 px | 1 px | 8 px | +1.5 px |
| Avenue | 1 px | 3 px | 14 px | +1.5 px |
| Rail | 1.5 px | 1.5 px | 1.5 px | none |
| Els | 3 px | 3 px | 3 px | none |

**The Base:**
- `MapState.base` is `"photo" | "map"`, set by `setBase`. `MapState.original` is a boolean, set by `setOriginal`, and never in the URL.
- Base Map: the `aerial` and `aerial-original` layers are `visibility: none`, so MapLibre requests no tile for them, and the `map-*` layers are visible.
- The background is `#E6E0D5` in Map and `--ink` in Photo.
- The label paint becomes `--sepia` on a `--paper` halo in Map and `--paper` on `--ink` in Photo.
- The cross-fade animates `raster-opacity` and `fill-opacity` with 300 ms transitions, set to 0 under reduced motion.

#### 24.5 The Base_Switch

`components/map/BaseSwitch.tsx` is a `role="group"` labelled "Base map" holding two buttons, each with `aria-pressed`: "Photo" and "Map". In Photo it also holds the "Show original" toggle.

- **Placement:**
  - Desktop: on the map's top right, 16 px from the top and right edges.
  - Mobile: top right below the search band.
  - The ZoomButtons stay where they are.
- **Style:**
  - The chips are `--ink` at 88 % with `--paper` text in the Text_Font.
  - The pressed option is underlined in `--lamp`.
  - Focus rings are amber.
- **In the URL:** `cameraUrl.ts` (task 9.11) formats `base=map` after `at` and before `place` or `landmark`, and parses only `map`. Any other value is ignored.

#### 24.6 How it works

A short section, "Colour and the drawn map", says:
- where each colour comes from: water, parks and streets from public map files, roofs from the photograph's own light and dark;
- that no colour comes from a model;
- what "Show original" shows;
- that the drawn map has no buildings, and why;
- that the 1950 shoreline was traced from the 1951 photograph.

### 25. The Lot_Photo (Req 62)

**[Added 30 Nov 2026]** The owner asked for the map-app gesture: tap a building, see its picture. New York has one for nearly every lot of the time: the 1940s Tax Department photographs, taken 1939–41 by WPA photographers for the tax department, about 720,000 negatives filed by borough, block and lot. The Municipal Archives moved them from Luna to a Preservica portal in 2024; non-commercial use is exempt from licensing, with the credit "Item Name, Collection, Courtesy of the Municipal Archives, City of New York".

- **Finding a photo:** the lot's BBL (the Lot_Index's, from PLUTO) gives the file name `nynyma_rec0040_1_<block5>_<lot4>`; the portal search `/?s=<name>` lists one `result-item` per record (link `/uncategorized/IO_<uuid>/`, title, "Block 448 Lot 21", identifier). `lib/photos/search.ts` takes only the item whose identifier is the name (or the name and a letter). `/download/file/IO_<uuid>` is the scan, about 2800 × 4200 greyscale and 3 MB, with the film's black edge.
- **The Photo_Route** (`lib/photos/photoRoute.ts`, wired by `app/api/photo/route.ts`): validation and the Lot_Index check first; Fixture_Mode next; then the Photo_Store (Upstash `ph:v1:` keys or memory), the daily cap and the per-instance Gate; one shared job per lot; search, download, `resizePhoto` (`lib/photos/resize.ts`: `filmEdges` on a 400 px sample, then a 900 px mozjpeg q70 greyscale JPEG, about 100 KB). The CDN keeps the resized answer for a year, so the Archives see each lot about once.
- **Measured 30 Nov 2026** (local server, the real portal, 20 random Lot_Index lots, one a second): 17 found; the 3 misses were condominium billing lots (7501 and up), which have no 1940 number; search about 0.65 s, download about 0.9 s, resize about 0.26 s, 1.7 to 2.1 s in all; 36 to 112 KB.
- **The card:** `components/map/LotPhoto.tsx`. A `<figure>` with a 4:3 button frame (`object-fit: cover`, `object-position: 50% 24%`: the building fills the upper half of a tax photo, the lot sign and sidewalk the lower), the image at opacity 0 until it loads, a breathing --paper tint before (none under reduced motion), and the caption. An `<img>` error can't tell 404 from a failure, so the component asks the route once more with `cache: "force-cache"` (a 404 comes from the HTTP cache). The dialog is a native `<dialog>` opened with `showModal()`; its keydown handler takes Escape so the Place_Card's window listener doesn't close the card.
- **Where:** the Place_Card (its own chunk) and the Place_Facts put the photo slot after the heading in the DOM: in the Bottom_Sheet the name shows first at half height; from 900 px `order` puts the photo above the heading, across the top of the card. `LotPhotoSkeleton` holds the frame while the spot is looked up. The Record_Panel takes the BBL from its LotYear (`lot.bbl`: the server's Lot_Match on a Map_Record, the Lot_Route's `bbl` after a client Search) and renders `LotPhoto` (imported statically: 1.4 KB gzip; Map_Record first-load 167.8 of 170 KB), so on a Map_Record the `<img>` is in the server HTML; after a client Search it holds the frame while the Lot_Route answers (`useLotYearState`). A `next/dynamic` import here was tried first: inside the lazily loaded SearchApp it left a chunk named in the loadable manifests unwritten. Lighthouse on the Map_Record stays 100 (LCP 0.78 s).
- **Fixtures:** `scripts/record-photos.ts --from http://127.0.0.1:<port>` asks a local server outside Fixture_Mode, so the Fixture_Photo_Set is byte for byte what the live route serves: 74 E 7th St, 331 E 6th St (the post-1950 lot: the photo shows the building that stood there) and 180 Orchard St (a condominium lot, recorded as none).

- **[Added 1 Dec 2026] Photos in all five boroughs** (owner: "add photos for all boroughs"; Req 62.1 amended, 62.11, 62.12). The archive files every borough alike (`nynyma_rec0040_<boro>_…`), but the app holds a lot list for Manhattan only. A tap in another borough therefore asks NYC Planning Labs GeoSearch (`lib/here/geosearch.ts`, ~50–110 ms) for the nearest address's BBL (within 50 m, same borough digit), and the Here_Route signs it (`lib/photos/token.ts`: 16 hex of HMAC-SHA256, the key `PHOTO_TOKEN_SECRET` else `REMOVAL_HASH_SECRET`, a fixed key in Fixture_Mode only). The Photo_Route answers a lot outside Manhattan only with its token: stateless, valid across instances, and nobody can walk Brooklyn's BBLs to spend the shared 800 lookups a day. The card asks `&meta=1` first (the search only; the record and its 1940 title are kept as `IO_…<tab>title` under `ph:v2:io:`), then the photo, whose request finds the record kept and only downloads: one search per lot. The heading is the Archives' title through `archiveTitlePhrase`, never GeoSearch's label ("58 ANNA BLINN AVENUE" is a co-name of 58 Brooklyn Avenue).
- **Measured 1 Dec 2026** (local server outside Fixture_Mode, the real GeoSearch and portal, 15 taps one a second): Brooklyn 4 of 4, Queens 3 of 4 (a Ridgewood lot has no photo under its number), the Bronx 4 of 4, Staten Island 3 of 3; GeoSearch 41–109 ms, meta (search) 623–845 ms, photo (download and resize) 700–1,795 ms, 20–129 KB.

### 26. The whole city (Req 63)

**[Added 1 Dec 2026]** The owner: "it doesn't load the full map. even if I zoom out". The 1951 aerial is drawn for all five boroughs; the 1924 one stays Manhattan's ("do it only for 1951 for now").

- **Data** (`pipeline/build_city_coverage.py`, offline): the five boroughs from TIGER 2024 `tl_2024_36_cousub` (COUNTYFP 005, 047, 061, 081, 085), water to the legal line. `data/ref/nyc_boroughs.json` (10 m) names the borough of a tap; the `coverage` Map_Data set holds, per year, an `outside` polygon (a box with the city's outline as holes: the boroughs dissolved by cancelling the directed edges they share, which TIGER's topology makes exact) and `edge` lines on the same rings. For 1951 it also covers the open sea the survey's flight lines only partly photographed (TIGER AREAWATER "Atlantic Ocean", "Lower New York Bay", "Long Island Sound", islands kept as holes), so the city ends at its beaches instead of at straight photo edges in the water. 8.4 KB gzip.
- **Why a client layer, not the Tone_Map:** the Drawn_Map needs the same edge, a fill plus a blurred line is soft in screen px at every zoom, the tiles and their CDN cache stay as they are, and the server pays no CPU. `coverage-outside` (fill, `--ink`) and `coverage-edge` (line, `--ink`, `line-blur` = half its width, 3 px at zoom 9 to 10 px at 14) sit above the rasters and the Drawn_Map and below every label; `attachYear` swaps their `y` filter with the year. The source is loaded with the style, so the edge is in the first frame.
- **Tiles:** `CITY_TILE_BOUNDS` for validation and the raster sources, Proxied_Zoom_Range 10 to 18. `outsideSurvey(addr)`: a 1924 tile wholly outside the Manhattan_Tile_Bounds is `inkTile()` (the No_Data grain, encoded once per instance), with no upstream or fixture read.
- **Camera:** `surveyBounds(year)` and `surveyMinZoom(year, viewport)` (`fitZoom` of the bounds into the viewport less the `peek` padding and 16 px a side). The island keeps `limits` that `transformConstrain` reads and `setMinZoom` mirrors, updated on a year change and on resize. Measured with the margin: 1951 desktop 9.97, phone 8.75; 1924 desktop 11.22, phone 10.70.
- **Colour:** `build_colour_masks.py` adds TIGER AREAWATER of 36005, 36047, 36081, 36085 outside the Manhattan box (the city box cut into four strips, each a convex clip) and parks over the city box; 1.80 MB. No Land_Mask outside Manhattan: the survey has true gaps there (a Staten Island shore near Great Kills, the island's south-west tip), which must stay `--ink`.
- **Here_Route:** positions inside the City_Tile_Bounds; outside Manhattan the answer is `{ borough, lot: null, districts: [], neighbourhood: null, landmark: null, vanished: null }` (no nearest Manhattan neighbourhood for a Brooklyn spot); the Place_Card's `outside` state names the borough or "Outside New York City".
- **Hero_Image:** built from the City_Tile_Bounds' fixture tiles with the City_Coverage drawn over the stitched frame (SVG: the fill, and the edge line with a Gaussian of a third of the fade), so the crossfade to the live map changes nothing at the Hudson.
- **Missing images:** MapLibre 6 fires `styleimagemissing` after it has answered the layout that asked, so the Map_Icons were missing for one layout and the console warned for each. `lib/map/imageResolver.ts` registers the island's and the explore chunk's handlers as one `setMissingStyleImageResolver`, which runs first.
- **Warm-up:** `scripts/warm-tiles.mjs <origin>` (Req 63.9), 240 tiles at the committed cameras.

### 27. The Label_Hierarchy (Req 64)

- **Data.** `pipeline/fetch_place_names.py` (online, free, about a dozen cached requests) writes the committed Place_Name_Table `data/ref/place_names_1950.json`: boroughs, water and big places by hand (Wikipedia source, hand-placed label point); neighbourhoods from a curated list, each checked against the OCR text of the 1939 WPA Guide (Internet Archive `newyorkcityguide00federich`, whitespace and line-break hyphens normalised) or kept with a dated `basis`, pointed by the Wikipedia article coordinate when it lies in the named borough; places from one Wikidata query (wikibase:box over the city, P31 in the kinds, P1619 or P571 opening, P3999 or P576 closing). `pipeline/build_place_names.py` (offline, byte-identical rebuild) writes `names` (Points with `c` class `b`/`w`/`p`/`n`, `n`, `z` first zoom, `r` rank, `s` second line), `places` (`n`, `k`, `r`) and `numbers` (one MultiPoint per house number, `n`): grouping by number keeps 34,301 lots in 2,741 features, 195 KB gzip instead of about 245.
- **Layers** (bottom to top, so higher ones win a collision): `house-numbers` (mono 10 px, from 17.5) just above the District_Labels; `place-dots` (2 to 3.5 px `--paper` dot, `--ink` ring) and `place-labels` (text stack 10.5 px, left of the dot, from 15) above the Vanished_Labels; `names-nb` (set like the Neighbourhood_Labels, 12 to below 15) under `neighbourhoods`; above the Landmarks `names-places` (text stack 11 to 13 px, sentence case), `names-water` (mono, spaced, in the drawn map's water colour on the photograph) and `names-borough` (text stack capitals, 0.32 em, 12 to 18 px, to 12.5). Each `names` layer filters on its class and `[">=", ["zoom"], ["get", "z"]]`; `symbol-sort-key` is `r`. A square, circle or center among the neighbourhoods is set as a big place (rank 3, from 13).
- **Gate.** `names` from zoom 0 with "Neighbourhoods" on, `places` from 14.5 with "Landmarks", `numbers` from 17 with "Street names"; each fades in with its set (explore.ts) and takes the Base's label paint (base.ts).
- **Not done:** no street names outside Manhattan (only today's names exist in the street data); a place of 1950 is a label, not a card (a tap still opens the Place_Card of the lot below).

### 28. Block_Walk (Req 67)

**[Added 2 Dec 2026]** The owner's map-app test: "a map app lets you look along the street". Block and lot numbers run around the block. From any building's photo the visitor can step lot by lot as the photographer walked it, including demolished buildings.

- **Block_Route** (`lib/photos/blockRoute.ts`, wired by `app/api/block/route.ts`, Node runtime): `GET ?bbl=<BBL>[&t=<Photo_Token>]`. Validation: Manhattan BBL in `lotBbls` (Lot_Index or Landmark_Photo) or any borough with a valid Photo_Token; else 404 (cached a day), as the Photo_Route. With no Photo_Token secret (`photoTokenSecret` null) no listing can be signed: 404. The route reads the Lot_Index and the Landmark_Set server copy, so `next.config.ts` traces `./data/lot_index.json` and `./data/landmarks.json` into `/api/block` (without it production answers 404 for every lot). Fixture_Mode serves a recorded listing or 503 `fixture_refused`. The Photo_Store key `blk:v1:<boro><block5>` (one per block, never per lot: every lot of a block shares one listing) caches the listing for 30 days; on a cache hit answer it. Otherwise fetch search pages at `https://nycrecords.access.preservica.com/?s=nynyma_rec0040_<boro>_<block5>_%2A` and `?pg=<N>&s=…`, `lib/photos/search.ts` `parseSearchPage`, until a page has fewer than 24 results (at most 12 pages); each fetch under the Photo_Route's search timeout (8 s) and size cap (512 KB), user agent `ARCHIVE_USER_AGENT` (the Photo_Route's), concurrency through the Gate, and each counts as one lookup against DAILY_FETCH_CAP. Keep only identifiers matching `^nynyma_rec0040_<boro>_<block5>_\d{4}[a-z]?$`; take one entry per lot (plain file over lettered, then first letter: the same rule as `findRecord`), sorted by lot. For each lot: BBL, lot number, title or null, `t` = `signPhotoToken(bbl)`, `thumb` = `/api/photo/thumb?io=<uuid>&t=<Thumb_Token>`. Seed each lot's Photo_Store record with the store's existing call, `store.putRecord(bbl, recordValue(io, title))` (no new key), so a later Photo_Route request for that lot skips its search. Answer 200 JSON `{ boro, block, lots: [...] }`, CDN cache 30 days, store cache 30 days. Errors: 404 not admitted, 503 capped or busy (Retry-After), 502 upstream error (1 h cache). Logs: `block_ok` with count and timings, `block_bad_request`, `block_not_admitted`, `block_capped`, `block_upstream_error`.
- **Thumb_Route** (`app/api/photo/thumb/route.ts`): `GET ?io=<IO_uuid>&t=<Thumb_Token>`. Token: `verifyThumbToken(io, t)` with the Photo_Token secret, first 16 hex of HMAC-SHA256(`lot-thumb:v1:` + io). Fixture_Mode serves `app/tests/fixtures/thumbs/<io>.png`. Fetch `https://nycrecords.access.preservica.com/download/thumbnail/IO_<uuid>?fallback-thumbnail=1`, 8 s, 256 KB cap, image/png or image/jpeg only, answer unchanged, CDN 1 year. Daily cap DAILY_THUMB_CAP = 6,000, the Gate. Errors: 404 (bad io or token, cached a day), 503 (cap or busy, Retry-After), 502 (upstream). Logs: `thumb_ok` (ms), `thumb_bad_request`, `thumb_capped`, `thumb_upstream_error`.
- **Photo_Route admission** (Req 67.2): a Manhattan BBL with a valid Photo_Token is admitted when it is not in `lotBbls`, so Block_Route lots (including those that no longer exist) show their photo.
- **Block_Walk viewer** (`components/map/BlockWalk.tsx`, lazy-loaded): `data-walk-open` button under a Lot_Photo caption (Place_Card and Landmark_Card). `<dialog>` opened with `showModal()`, full screen on mobile. Content: current lot's photo (Photo_Route URL with its `t`), 1940 heading (`archiveTitlePhrase(title)` else `lotName(bbl)`), position ("Lot 15 · 12 of 47 on block 1134"), caption and credit (PHOTO_TEXT), Previous / Next buttons (← / → keys, horizontal touch swipe on `<img>`), thumbnail filmstrip (horizontal row of `<button>`, current outlined and `scrollIntoView`, tap jumps). Wraps from last to first. Prefetch next and previous. A step is never blank: the lot's thumbnail shows, scaled up and softened, at once, and the full photo replaces it when it loads; if the full photo answers 404 or fails, the thumbnail stays with the note `WALK_TEXT.thumbOnly` ("Only a small copy of this photo could be shown"). Polite announcement per step. Focus returns to the button on close. WALK_TEXT for loading, "no other photos", error. No slide animation under reduced motion. Lazy import keeps Map_Home first-load JS under budget (Req 29).
- **Fixtures:** `app/tests/fixtures/blocks/1-01016.json` (borough 1, block 1016, the Hotel Astor), thumbnails under `app/tests/fixtures/thumbs/`. Recorder `app/scripts/record-photos.ts --block <bbl>` (the coordinator runs it, needs network).
- **Coordinator review, 2 Dec 2026 (as built):** the stored listing (the Photo_Store's `ph:v2:blk:v1:<boro><block5>` and the fixture `blocks/<boro>-<block5>.json`) holds each lot's number, record (`io`) and title only; the Photo_Token and Thumb_Token are signed on every answer with the environment's key (`signListing`). A fixture recorded anywhere so verifies under the E2E run's `REMOVAL_HASH_SECRET`, and a changed key leaves no stale tokens in the store. The pure part (`blockLots`, `blockSearchUrl`, `readListing`) is `lib/photos/blockList.ts`, shared with the recorder, which reads the portal directly (no server, no key). "Walk the block" is also offered under "No 1940 photo for this lot": a lot with no photo of its own can stand on a photographed block. Next has focus when the walk opens and is `aria-disabled` (inert) until the block is listed, so focus never jumps. Thumbnails count under their own day key (`ph:v2:day:thumb:<date>`), never the Photo_Route's.
- **Decision N1:** Daily cap. Block_Route uses DAILY_FETCH_CAP (the same 800 as the Photo_Route); Thumb_Route has DAILY_THUMB_CAP = 6,000 (a block of 50 lots = 1 block fetch + 50 thumbnails; 100 blocks a day).

### 29. Place search (Req 68)

As built by the coordinator, 3 Dec 2026, directly (deadline night; see docs/kiro-workflow.md).

- `lib/ui/placeSuggest.ts` (pure): `buildPlaceIndex(landmarks, names, places)` gives entries `{hit, keys, rank, today?}`; `hit` is a `PlaceHit {name, kind, detail, also, lon, lat, zoom, landmarkId?, href?}`. Kinds and ranks: erased 0, landmark 1, neighbourhood 2, borough 3, park (named area) 4, place 5, station 6. Keys are `foldPlace` names (lower case, no accents, "&" as "and", apostrophes dropped, other punctuation as spaces). `queryPlaces(index, text)` scores 0 whole key, 1 prefix, 2 word prefix (three letters or more). `placeForEnter(index, text)` returns the first entry by rank whose keys include the whole folded text, skipping stations and places. `areaLabel(name)` names a `c: "p"` label by its words (Airfield, Ballpark, Park, Island, Square, Fort, Place).
- Zooms: a Landmark by its kind (`landmarkZoom`: a building, hotel, theatre, station or arena 17, the zoom a tapped lot opens at; housing, a market, piers, a stadium or an institution 16; an island or a line 14; found on the live site: at `min_zoom + 1` the Hotel Astor was one marker among dozens at zoom 14), a Neighbourhood 15, a borough 12, a named area its label zoom + 1 (at least 14), a place or station 17, San Juan Hill's page.
- `lib/ui/placeLoad.ts`: fetches the three Map_Data files once (a failure is forgotten so the next focus retries) and builds the index; imported by the Combobox with `import()` on first focus.
- `Combobox`: props `places`, `onPickPlace`, `onPlaceIndex`; `mergeItems(streets, places)` gives the rows; a place row carries `data-place-kind`; `placeOptionName` is its accessible name. `suggest.ts` skips Manhattan rows matching `MANHATTAN_MISREAD` (`^[NSEW]\.\s`).
- `MapSearchField`: `onPlace` turns places on; Enter first asks `placeForEnter`. `MapSearch.tsx` `goToPlace(p)`: `href` → `location.assign`; else `controller.flyTo` with the announcement, `openCard({kind: "landmark", id, openedBy: "list"})` and a `po:card` event (the live map forwards card changes only once it is attached). The `?q=` handler starts an address Search at once and asks the Place_Index first for anything else.
- `BlockWalk` `StripThumb`: one retry after `THUMB_RETRY_MS` (1,500) with `retryThumbPath(src)` (`&r=1`; `parseThumbQuery` reads only `io` and `t`).

## Data Models

```ts
// lib/tiles/validate.ts
export type AerialLayer = "1951" | "1924" | "today";
export interface TileAddress { layer: AerialLayer; z: number; x: number; y: number; }
export type TileReject =
  | { ok: false; reason: "bad_layer" | "bad_coord" | "bad_query"; http: 404 }
  | { ok: false; reason: "out_of_bounds"; http: 404 };
export type TileValidation = { ok: true; addr: TileAddress } | TileReject;
export function validateTileRequest(raw: { layer: string; z: string; x: string; y: string; searchKeys: string[] }): TileValidation;
export function tileExtent(z: number, x: number, y: number): [number, number, number, number];
export const MANHATTAN_TILE_BOUNDS: readonly [number, number, number, number] =
  [-74.028207, 40.693425, -73.895365, 40.886811];
export const PROXIED_ZOOM = { min: 11, max: 18 } as const;

// lib/tiles/tms.ts
export const UPSTREAM_ROOT = "https://api.nyc.gov/geoserver/gwc/service/tms/1.0.0/";
export const UPSTREAM_LAYER: Record<AerialLayer, string> = { "1951": "photo%3A1951", "1924": "photo%3A1924", today: "photo%3A2024" };
export const tmsY = (z: number, y: number): number => 2 ** z - 1 - y;
export function upstreamUrl(a: TileAddress): string;

// lib/tiles/tone.ts
export interface ToneConstants { shadow: string; highlight: string; levels: Record<AerialLayer, [number, number]>; gamma: Record<AerialLayer, number>; softness: number; /* gray weights, Muted_Tone and noData constants: see tone.ts */ }
export const TONE: ToneConstants;
export function toneVersion(): string;
export function toneTile(bytes: Uint8Array, layer: AerialLayer): Promise<Uint8Array>;
export type TileLogCode =
  | "tile_upstream_error" | "tile_upstream_rate_limited" | "tile_upstream_timeout"
  | "tile_upstream_no_imagery" | "tile_decode_failed" | "tiles_unconfigured"
  | "tile_fixture_missing" | "fixture_refused";

// lib/lot/lotIndex.ts
export type Bbl = string;                                   // 10 digits, starts with 1 in Manhattan
export interface LotEntry { bbl: Bbl; year: number; approximate: boolean; conflict: boolean; lat: number; lon: number; }
export type LotKey = string;                                // `${houseUpperTrimmed}|${keyOf(street) formatted}`
export type LotIndex = Record<LotKey, LotEntry>;
export function lotKey(house: string, street: string): LotKey | null;   // uses reader keyOf(): ordinal removal
export function lotMatch(index: LotIndex, house: string, street: string, aliases: AliasIndex): LotEntry | null;
// On disk (data/ref/lot_index.json) each value is the tuple [bbl, year, approximate, conflict, lat, lon]
// (LOT_ENTRY_ORDER): the object form measured 4,812,334 bytes on the PLUTO_Extract, over the 4 MB cap of Req 19.9;
// the tuple form is 2,814,634 bytes. parseLotIndex (lib/lot/loadLotIndex.ts) expands it into LotEntry objects.

// lib/lot/lotPoints.ts
export interface LotPoint {
  bbl: Bbl; lat: number; lon: number;
  keys: LotKey[];                                          // sorted
  address: string;                                         // Display_Address, e.g. "74 E 7th St" or "242–248 W 64th St"
  searchAddress: string;                                   // "74 E 7th St, Manhattan" (lowest number of a range)
  isRange: boolean; lowest: string;
  entry: LotEntry;
}
export function lotPoints(index: LotIndex, display: DisplayTable): LotPoint[];   // sorted by bbl
export function displayAddress(keys: readonly LotKey[], display: DisplayTable): string;

// lib/lot/reverseGrid.ts
export const REVERSE_RADIUS_M = 50;
export const CELL_M = 100;
export interface ReverseGrid { cellStart: Int32Array; pointIdx: Int32Array; x: Float64Array; y: Float64Array; points: readonly LotPoint[]; cols: number; rows: number; }
export function buildGrid(points: readonly LotPoint[]): ReverseGrid;
export function nearestLot(g: ReverseGrid, lat: number, lon: number): LotPoint | null;
export function nearestLotBrute(points: readonly LotPoint[], lat: number, lon: number): LotPoint | null;  // test reference
export function groundDistanceM(aLat: number, aLon: number, bLat: number, bLon: number): number;

// lib/lot/postNotice.ts
export interface YearBuilt { year: number; approximate: boolean; conflict: boolean; }
export function isPost1950(m: YearBuilt | null): boolean;
export function postNotice(m: YearBuilt, kind: "record" | "not_found", n: string, count: number): string;
export function factsYearLine(m: YearBuilt): string | null;
export function placeYearText(m: YearBuilt | null): string | null;     // Req 20.10

// lib/here/here.ts (the Here_Route body)
export interface HereResponse {
  lot: null | { bbl: Bbl; address: string; search_address: string; year: number; approximate: boolean;
                conflict: boolean; lat: number; lon: number; name_1950: string | null; range_lowest: string | null };
  districts: { ed: string; sides: string[] }[];             // sorted by ed
  neighbourhood: { name: string; name_today: string | null } | null;
  landmark: { id: string; name: string; distance_m: number } | null;
  vanished: { name: string; from: string; to: string } | null;
}
export type HereQuery = { kind: "point"; lat: number; lon: number } | { kind: "bbl"; bbl: Bbl };
export function parseHereQuery(params: URLSearchParams): HereQuery | { error: "bad_request" };
export type HereLogCode = "here_ok" | "here_bad_request" | "here_not_found" | "here_error";

// lib/map/cameraUrl.ts
export interface CameraUrlState { at: { lat: number; lon: number; zoom: number } | null; place: Bbl | null; landmark: string | null; }
export function parseCameraUrl(search: string): CameraUrlState;       // never throws; invalid parts become null
export function formatCameraUrl(s: CameraUrlState): string;           // "" when at is null
export function mapAppUrl(path: string, s: CameraUrlState, keep: URLSearchParams): string;  // Req 30.8, 52.8

// lib/map/controller.ts
export type SheetState = "peek" | "half" | "full";
export interface Camera { lon: number; lat: number; zoom: number; }
export interface LayerToggles { districts: boolean; landmarks: boolean; streets: boolean; neighbourhoods: boolean; }
export type LayerHealth = Record<keyof LayerToggles, "ok" | "unavailable">;
export interface SearchOverlay {
  districts: { ed: string; sides: string[]; geometry: Candidate["geometry"] }[];
  pin: { lon: number; lat: number; estimated: boolean; tag: string } | null;
  vanished: { geometry: unknown; label: string } | null;
}
export type Card =
  | { kind: "none" }
  | { kind: "place"; state: "pending" | "lot" | "no_lot" | "outside" | "error"; at: { lat: number; lon: number };
      answer: HereResponse | null; openedBy: "tap" | "whats_here" | "enter" | "url" | "link" }
  | { kind: "landmark"; id: string; openedBy: "tap" | "list" | "nearest" | "url" };
export interface MapState {
  camera: Camera; flying: boolean;
  then: "1951" | "1924"; yearView: "1924" | "1951" | "today"; divider: number; sheet: SheetState;
  overlay: SearchOverlay; notice: string | null;
  toggles: LayerToggles; health: LayerHealth; card: Card; firstFrame: boolean;
}
export interface MapController {
  getState(): MapState; subscribe(fn: (s: MapState) => void): () => void;
  flyTo(c: Camera, o: { reducedMotion: boolean }): void; setOverlay(o: SearchOverlay): void;
  setThen(l: "1951" | "1924"): void; setYearView(y: MapState["yearView"]): void; setDivider(p: number): void;
  setSheet(s: SheetState): void; setNotice(n: string | null): void;
  setToggle(k: keyof LayerToggles, on: boolean): void; openCard(c: Card): void; closeCard(): void;
}

// lib/map/dataGate.ts
export type MapDataFile = "landmarks" | "avenues" | "districts" | "vanished" | "streets";
export const FIRST_ZOOM: Record<MapDataFile, number> = { landmarks: 11, avenues: 13, districts: 13.5, vanished: 14, streets: 14.5 };
export function filesToRequest(s: { firstFrame: boolean; zoom: number; toggles: LayerToggles; requested: ReadonlySet<MapDataFile> }): MapDataFile[];

// lib/map/landmarksInView.ts
export interface InViewList { items: { id: string; name: string; fate: string }[]; more: number; state: "list" | "none" | "off"; }
export function landmarksInView(set: LandmarkFeature[], bounds: [number, number, number, number], centre: [number, number], on: boolean): InViewList;

// lib/map/layerVisibility.ts
export function layerVisibility(t: LayerToggles, overlayShown: boolean): Record<LayerId, "visible" | "none">;
```

**Map_Data feature properties.**

```ts
// avenues.<sha8>.json, streets.<sha8>.json
type StreetLabelProps = { n: string; t?: string; c: "avenue" | "street" };      // LineString or MultiLineString
// vanished.<sha8>.json (public) and data/ref/vanished_streets.json (server adds from, to)
type VanishedProps = { n: string; e: string[] };
// districts.<sha8>.json
type DistrictProps = { ed: string };
// landmarks.<sha8>.json and data/ref/landmarks.json
type LandmarkFeature = { id: string; name: string; name_today: string | null; kind: LandmarkKind;
  status_1950: "standing" | "under_construction" | "operating"; fate: string;
  fate_kind: "demolished" | "standing" | "renamed" | "closed" | "moved"; built: string | null; note: string;
  sources: { title: string; url: string; evidence: string }[]; confidence: "high" | "medium"; min_zoom: number;
  from_route: boolean };                                                        // Point or LineString
type NeighbourhoodFeature = { id: string; name_1950: string; name_today: string | null; nb: true };   // Point
// app/src/lib/map/dataManifest.json
type DataManifest = { districts: string; avenues: string; streets: string; vanished: string;
  landmarks: string; landmarks_fixture: string | null; glyphs: { mono: string; text: string } };
// Committed as `{}` until group 6: the Map_Data writer (task 6.1) adds each key when its set is first built,
// and every reader treats a missing key as "set not built" (today only `style.ts`: no `glyphs` key, no `glyphs`).
```

**Landmark_Table (input, `data/ref/landmarks_1950.json`).** As Req 47.1 to 47.3, with `route: null | { along: string; from: string; to: string }[]`.

**Street_Name_Table (input, `data/ref/street_names_1950.json`).** As Req 38.1.

**Lot_Index size and build.** Measured by the Lot_Index_Builder report at the data checkpoint (Req 19.13). The PLUTO_Extract holds 42,550 Manhattan lots; 39,903 are written, one Lot_Point per BBL. Dropped, each under the first reason it meets: no house number 894, no Street_Key 0, no year 1,651, no position 42, range too wide 5, lower-priority duplicate key 55. With 15 ranges expanded into 66 keys, the index has 39,954 Lot_Keys. Post_1950_Buildings: 5,572 lots (5,590 keys). Approximate_Years: 19,473 lots (19,487 keys). Conflicts: 30 keys on 30 lots. The file is 2,814,634 bytes in the tuple form, under the 4 MB cap (Req 19.9). The Lot_Index is read only on the server (Req 19.11).

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system, essentially a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Properties 1 to 18 keep their numbers. Properties 19 to 33 are added by the amendment. TypeScript properties use `fast-check`, tagged `// Feature: nyc-map, Property N: <title>`, with `numRuns: QUICK ? 20 : 100` and the repository's `PROPERTY_QUICK` and `PROPERTY_SEED` pattern (Req 34.5). Python properties (the pipeline builders and the Landmark_Validator) use Hypothesis under pytest, tagged `# Feature: nyc-map, Property N: <title>`, with `max_examples=100`, or 20 when `PROPERTY_QUICK=1`. None touches the network, calls a model or runs the Map_Engine (Req 34.4).

### Property 1: Line_Accounting partitions every shown line exactly once

*For any* shown Line_Match segment or Nearby_Household (any line range, person lines, suppressed lines, Line_Status, Geometry_Source and coverage), every line from the first to the last is placed in exactly one Line_Accounting category, and no Line_Crop is emitted without a Person_Row or a statement beside it.

**Validates: Requirements 1.1, 1.2, 1.6, 18.12**

### Property 2: `also_on` entries start at a written house number

*For any* sequence of Address_Lines across pages, every `also_on` entry begins at a line whose house number was written on that line, and a run whose house number comes only from Carry_Forward produces no entry.

**Validates: Requirements 2.1, 2.4**

### Property 3: The calm ledger fits its length caps and never says "sheet 0"

*For any* Ledger value, the primary line is at most 40 characters and the detail line at most 48; and *for any* one-ED Ledger with no finished sheet, the primary line is "District {ED} · {n} sheets".

**Validates: Requirements 4.1, 4.2, 4.4, 4.6**

### Property 4: The tile proxy accepts exactly the valid, in-bounds addresses and otherwise makes no upstream request

*For any* request tuple (layer string, z, x, y strings, query keys), `validateTileRequest` returns `ok` if and only if the layer is an Aerial_Layer, z, x and y are Canonical_Integers in range, the only key is `v`, and the tile extent intersects the Manhattan_Tile_Bounds; and for every rejected tuple a fetch spy records zero upstream requests.

**Validates: Requirements 8.1, 8.2, 8.3**

### Property 5: TMS conversion is an involution and the upstream URL carries only validated integers

*For any* z in 11 to 18 and y in 0 to 2^z − 1, `tmsY(z, tmsY(z, y)) === y`; and *for any* validated Tile_Address, the upstream URL holds only the fixed root, the allowlisted layer string and the decimal z, x and `tmsY(z, y)`.

**Validates: Requirements 8.4**

### Property 6: The tone map is a pure per-pixel function with no seam

*For any* two equal source gray values outside the No_Data area, in the same or different tiles, the toned output pixels are equal, computed with no tile statistic.

**Validates: Requirements 9.3**

### Property 7: Duotone output lies on the shadow-to-highlight line

*For any* Duotone output pixel outside the No_Data area, its colour lies within 3 per channel of the line from `#2E241B` to `#F3EDE1` before JPEG encoding.

**Validates: Requirements 9.4**

### Property 8: The muted tone at most halves saturation

*For any* source pixel, the HSL saturation of its Muted_Tone output is at most half the source saturation.

**Validates: Requirements 9.5**

### Property 9: A toned tile is a 256 × 256 JPEG within the size cap

*For any* decodable source tile of an Aerial_Layer, the toned output is a 256 × 256 `image/jpeg` of at most 45 KB.

**Validates: Requirements 9.1, 9.2**

### Property 10: The key never leaves the server

*For any* Tile_Proxy response, including failing, rate-limited, slow, oversized and erroring upstream responses whose bodies, headers or error messages contain the key, no response header, response body byte sequence or log line contains the `NYC_API_KEY` value.

**Validates: Requirements 10.8**

### Property 11: The Lot_Index build is total over its input

*For any* set of PLUTO records, each record either gets at least one Lot_Key or is listed in the report with exactly one reason, and the per-reason counts plus the written records equal the input count.

**Validates: Requirements 19.4, 19.6**

### Property 12: The Lot_Index build is deterministic

*For any* ordering of the same PLUTO records, the Lot_Index_Builder writes a byte-identical Lot_Index with sorted keys and no timestamp.

**Validates: Requirements 19.7**

### Property 13: Lot_Index round trip

*For any* Lot_Key in the built Lot_Index, looking up the house number and street of its PLUTO record returns that Lot_Entry.

**Validates: Requirements 19.8**

### Property 14: Year-built text shows "after the census" if and only if the building is after 1950

*For any* Lot_Match year-built value (including 1950, 1951, Approximate_Years and conflicts), the Post_1950_Notice and the Place_Card's after-1950 sentence are shown if and only if `year` is greater than 1950 and `conflict` is false, always with the exact year; the Place_Card shows "Built {year}" or "Built about {year}" exactly when the year is from 1 to 1950 with no conflict (about only for an Approximate_Year), and no year text otherwise.

**Validates: Requirements 20.3, 20.4, 20.5, 20.6, 20.10**

### Property 15: The Summary_Heading and Address_Phrase follow their rules

*For any* displayed-person count, the Summary_Heading writes the count as a word from two to twenty and as digits above (and "One person" for one); and *for any* submitted address, the Address_Phrase spells out only a leading direction letter and a trailing street type.

**Validates: Requirements 18.2**

### Property 16: The Divider width is proportional and monotonic

**[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's request]** Withdrawn with the Divider; its test file `tests/map/divider.property.test.ts` is deleted.

*For any* Divider position from 0 to 100 and visible map width, the Then_Layer area width equals position × width / 100 to within 1 px and never decreases as the position increases.

**Validates: Requirements 21.8**

### Property 17: The Hero_Image and the live map align

*For any* Viewport size in the two classes, the Home_Camera placement arithmetic maps each committed reference point to the same screen position in the Hero_Image and in the live map to within 2 px.

**Validates: Requirements 29.4**

### Property 18: No Map_App state renders a choice control other than the excluded controls

*For any* Search_Flow state and any open card on the Map_App, the rendered output contains no radio group, select, button list or selectable outline that selects, ranks or offers a district, Candidate or neighbourhood, except the Map_Controls (including the Base_Switch and the "Show original" toggle, Req 60.4), the Card_Actions, the Layers_Control checkboxes, the Landmarks_In_View links and the "Share" button with its read-only link field (Place_Card, Landmark_Card and Record_Panel), identified by role and accessible name.

**Validates: Requirements 17.12, 33.4, 33.5, 33.7**

### Property 19: Reverse lookup finds the nearest lot within 50 m, or none, exactly as brute force does

*For any* set of Lot_Points (including points on cell borders, coincident points with different BBLs and empty cells) and any position inside the Manhattan_Tile_Bounds, `nearestLot(grid, p)` equals `nearestLotBrute(points, p)`: the Lot_Point with the smallest ground distance at most 50 m, the lowest BBL on a tie, and null when no centroid lies within 50 m; and a returned Lot_Point is never farther than 50 m.

**Validates: Requirements 43.2, 43.3, 43.8**

### Property 20: Lot_Points and the Display_Address round trip

*For any* Lot_Index, every BBL with at least one Lot_Key forms exactly one Lot_Point whose centroid is the mean of its entries; and *for any* single-number Lot_Point, computing the Lot_Key of its Display_Address gives one of its Lot_Keys, and its Search_Address uses the lowest house number.

**Validates: Requirements 19.12, 19.14**

### Property 21: The Camera_URL round-trips, and malformed values are ignored

*For any* camera inside the Manhattan_Tile_Bounds with a zoom from 11 to 19.5 and any card (none, a 10-digit Manhattan BBL or a valid Landmark id), `parseCameraUrl(formatCameraUrl(s))` equals `s` rounded to 5 decimals and 2 zoom decimals, and *for any* canonical string `q`, `formatCameraUrl(parseCameraUrl(q)) === q`; and *for any* string with a malformed, out-of-bounds or out-of-range value, or with both `place` and `landmark`, parsing never throws and yields null for each failing part.

**Validates: Requirements 52.1, 52.3, 52.4**

### Property 22: The URL holds only the path, the camera and one card

*For any* Map_App state (camera, open card, Divider, Year_Switch, layer toggles, typed but unsubmitted search text, shown record) and any incoming query, the URL the Map_App writes is the page path followed by at most `at` and one of `place` or `landmark` (plus the experience Record_URL parameters), and contains no person value, no typed text, no Divider, year or toggle value.

**Validates: Requirements 30.5, 30.8, 52.8, 22.5, 53.2**

### Property 23: The Landmark_Validator accepts exactly the valid tables

*For any* generated valid Landmark_Table the validator returns no violation, and *for any* valid table with exactly one generated violation of a rule of Requirement 47.4 (duplicate or malformed id, missing source, non-https url, empty title or evidence, Point outside the bounds, overlong note, name or fate, `el` or `highway` without a route or with a geometry, a route on another kind, `built` after 1950 without `under_construction`, missing coordinate source, missing, mistyped or unknown field, a character outside U+0020 to U+00FF), it returns at least one violation whose path points at the changed field.

**Validates: Requirements 47.1, 47.2, 47.3, 47.4, 47.5**

### Property 24: Every landmark shown comes from a valid, sourced entry and carries only allowed fields

*For any* valid Landmark_Table and street data, every feature of the built Landmark_Set comes from one table entry, has at least one source, and holds only the fields of Requirement 48.5; and *for any* Landmark_Set feature, every text the Landmark_Card renders is a field value of that feature or one of the card's fixed strings.

**Validates: Requirements 48.5, 48.7, 49.6, 50.2, 30.9**

### Property 25: A label never shows a name the data does not hold

*For any* synthetic TIGER edge set, Street_Name_Table, outline set and Landmark_Table: every Street_Label `n` is the Name_1950 of a Label_Eligible input edge of class S1100, S1200 or S1400 (its `renames` name when an entry covers it, else its Display_Name, never an Alias_Table name), every `t` is that edge's Today_Name (the covering `renames` entry's `today_label` when not null, else its Display_Name) and is present only when it differs from `n`; every Vanished_Street name is a Side name of an ED the line lists; every Neighbourhood_Label text is the `name_1950` and `name_today` of a table Neighbourhood; and every label text uses only U+0020 to U+00FF, or the builder exits non-zero.

**Validates: Requirements 38.4, 38.5, 38.7, 38.9, 41.6, 42.4, 46.4**

### Property 26: The map data builders are deterministic

*For any* input to the Street_Label_Builder, the Vanished_Street_Builder or the Landmark_Builder, any permutation of its edges, Sides and entries gives byte-identical output files and report, with sorted keys and no timestamp.

**Validates: Requirements 38.8, 41.7, 48.6**

### Property 27: Nearest neighbourhood and nearest landmark are the nearest within their radius, or none

*For any* set of Neighbourhood points and Landmark Points and any position, `nearest(points, p, 1500)` and `nearest(points, p, 300)` return the entry with the smallest ground distance within the radius (lowest id on a tie) and none when nothing lies within it, equal to a linear scan; the landmark distance is rounded to 10 m.

**Validates: Requirements 46.6, 43.1, 44.1**

### Property 28: The layer toggles never change the searched district outlines or the answer

*For any* sequence of Layers_Control toggles and any Search overlay, `layerVisibility` keeps every Search layer (district fill, line and label, the record's Vanished_Segment, Pin, Place_Pin, pin blocker) visible while the overlay is shown, changes only the layers mapped to the toggled box, and the search state and Panel content (other than the Landmarks_In_View statement) are unchanged.

**Validates: Requirements 13.14, 53.3, 53.6, 22.7**

### Property 29: A Place_Card offers exactly one action, and that action is the typed Search

*For any* Here_Route answer, the Place_Card renders exactly one Place_Action when `lot` is not null and none otherwise, renders no control per district however many districts it lists, and renders no Municipal Archives link without a lot; and *for any* Lot_Point, the Search request the Place_Action starts equals the request started by submitting its Search_Address in the Map_Search_Field, and no lookup, scan or read request is made before the action.

**Validates: Requirements 17.14, 44.2, 44.3, 44.5, 44.7, 30.11**

### Property 30: A block is drawn as vanished exactly when the rule says so

*For any* synthetic Block_Rule block, TIGER edge set and outline set, the Vanished_Street_Builder draws the block if and only if no TIGER edge with the street's Street_Key lies within 20 m of the block midpoint and the boundary of an outline whose Sides name the street lies within 30 m of the block's middle half.

**Validates: Requirements 41.1**

### Property 31: Landmarks_In_View lists at most 12, nearest first, and counts the rest

*For any* Landmark_Set, visible bounds and centre, with the layer on, the list holds exactly the in-view Landmarks up to 12, ordered by ground distance from the centre (lowest id on a tie), `more` equals the in-view count minus 12 when positive and 0 otherwise, and the state is `none` exactly when no Landmark is in view; with the layer off the state is `off` and the list is empty.

**Validates: Requirements 51.1, 51.2, 51.3, 51.4**

### Property 32: Map_Data is requested only when its layer is on and its zoom is reached

*For any* gate state (first frame drawn or not, zoom from 11 to 19.5, any toggles, any already-requested set), `filesToRequest` returns no file before the first live frame, no file whose layer is off, no file below its first zoom, and no file already requested, and returns every other file whose conditions hold.

**Validates: Requirements 39.4, 54.2, 37.7**

### Property 33: The Here_Route accepts exactly well-formed queries

*For any* query string, `parseHereQuery` returns a point query if and only if it holds exactly `lat` and `lon`, each a decimal with at most 6 decimal places inside the Manhattan_Tile_Bounds, a BBL query if and only if it holds exactly `bbl` with 10 digits starting with 1, and `bad_request` otherwise, including any mix of `bbl` with `lat` or `lon`; a point query's position is rounded to 5 decimal places.

**Validates: Requirements 43.5, 43.6**

### Property 34: The Class_Masks agree across a tile edge

*For any* zoom from 11 to 19, any tile of the Manhattan_Tile_Bounds and any synthetic Colour_Mask_Data, the coverage of each world pixel in the 1 px margin of a tile equals the coverage the neighbouring tile computes for that pixel inside its own extent.

**Validates: Requirements 56.3, 56.4**

### Property 35: The Colour_Tone stays in the palette

*For any* source pixel, Map_Class coverages and historic layer, the output colour before JPEG encoding lies within the per-channel span of the palette ramps (or is `--ink` with grain for No_Data). With every coverage 0 or 1, it lies within 3 per channel of its class ramp at the pixel's lightness (for `built`, the stone and brick mix).

**Validates: Requirements 56.2, 56.5, 56.6**

### Property 36: The Colour_Tone is deterministic

*For any* raw tile bytes, address and layer, two runs give byte-identical JPEG output. Changing a Colour_Tone constant, `TONE_ALGORITHM_VERSION` or the Colour_Mask_Data `sha8` changes the Tone_Version.

**Validates: Requirements 56.7**

### Property 37: The Base round-trips in the Camera_URL

*For any* valid camera and Base, formatting then parsing the Camera_URL gives the same Base (`base=map` present exactly when the Base is Map), and any other `base` value is ignored as the default Photo.

**Validates: Requirements 60.3**

### Property 38: The Drawn_Map requests no tile

*For any* camera and Layers_Control state while the Base is Map, every raster layer of both styles is `visibility: none`, and the E2E_Suite records no `/api/tiles` request after the switch to Map.

**Validates: Requirements 58.1**

### Property 39: The Shoreline_Builder is deterministic

*For any* permutation of its input polygons and recorded tiles, the Shoreline_Builder writes byte-identical `shoreline_1950.json` and report.

**Validates: Requirements 59.5**

## Error Handling

| Surface | Condition | Behaviour |
|---|---|---|
| Tile_Proxy | invalid layer, coordinate or query | HTTP 404 `{"error":"not_found"}`, no upstream request (Req 8.2) |
| Tile_Proxy | tile outside Manhattan_Tile_Bounds | HTTP 404 `not_found`, no upstream request (Req 8.3) |
| Tile_Proxy | wrong method | HTTP 405 (Req 8.5) |
| Tile_Proxy | upstream error, non-200/404/429, over 1 MB, undecodable | 200 Fallback_Tile, `max-age=60`, log `tile_upstream_error` or `tile_decode_failed` (Req 10.1) |
| Tile_Proxy | upstream 429 | 200 Fallback_Tile, `max-age=60`, `tile_upstream_rate_limited`, no retry (Req 10.2) |
| Tile_Proxy | upstream 404 | 200 Fallback_Tile, `max-age=86400`, `tile_upstream_no_imagery` (Req 10.3) |
| Tile_Proxy | timeout over 8 s | 200 Fallback_Tile, `max-age=60`, `tile_upstream_timeout` (Req 10.4) |
| Tile_Proxy | key unset, fixtures off | 200 Fallback_Tile, `no-store`, `tiles_unconfigured` (Req 10.5) |
| Tile_Proxy | fixtures on, tile missing | 200 Fallback_Tile, `tile_fixture_missing` (Req 11.2) |
| Tile_Proxy | `READER_FIXTURES=1` and `VERCEL_ENV=production` | HTTP 503, `fixture_refused` (Req 11.3) |
| Lot_Route | missing or overlong parameter | HTTP 400, no network, no model (Req 20.1) |
| Lot_Route | no lot | HTTP 200 `{"lot":null}`, cached a day (Req 20.1) |
| Here_Route | malformed, out-of-bounds or mixed parameters | HTTP 400 `{"error":"bad_request"}`, `no-store`, log `here_bad_request` (Req 43.5) |
| Here_Route | `bbl` with no Lot_Point | HTTP 404 `{"error":"not_found"}`, cached a day, `here_not_found` (Req 43.4) |
| Here_Route | no lot within 50 m | HTTP 200 with `lot: null` and the other fields (Req 43.3) |
| Here_Route | a server data file missing or unreadable | HTTP 503 `{"error":"unavailable"}`, `no-store`, `here_error`; the card shows its error text |
| Place_Card | Here_Route fails or takes over 8 s | "This spot couldn't be looked up right now.", close button, map keeps working (Req 44.8) |
| Camera_URL | malformed, out of bounds, both cards, unknown BBL or id | value ignored, no error, canonical URL at next write (Req 52.4) |
| MapIsland | Map_Chunk fails, no WebGL, or `webglcontextlost` | keep backdrop, Map_Notice, Panel keeps working (Req 14.5, 14.6) |
| MapIsland | half or more Then_Layer tiles are Fallback_Tiles | tile Map_Notice until below half (Req 14.4) |
| MapIsland | a Map_Data or glyph file fails | its layers marked unavailable, "not loading right now" in the Layers_Control, no retry this page load, the rest works (Req 14.7) |
| Lot_Index_Builder | index over 4 MB | exit non-zero, no Lot_Index (Req 19.9) |
| Street_Label_Builder | Street_Name_Table check fails | exit 1 naming each entry, nothing written (Req 38.2) |
| Street_Label_Builder | a set over its gzip limit, or a character outside Latin-1 | exit 1, neither file written (Req 39.3, 38.9) |
| Vanished_Street_Builder | corner cannot be made; non-numbered street | reported `corner_unresolved` or `no_geometry_source`, no line (Req 41.2, 41.4) |
| Landmark_Builder | validator violation | exit 1 with the violation list (Req 47.4) |
| Landmark_Builder | corner or route cannot be found | entry left out, reported `unplaced` or `route_unresolved` (Req 48.2, 48.4) |
| Landmark_Builder | no Landmark_Table committed | empty Landmark_Set, reported `landmark_table_missing` (Req 48.8) |
| Glyph_Builder | a file over 120 KB, more than four stacks, or a label character the font lacks | exit non-zero, nothing written (Req 42.3) |
| Tile_Recorder | over 900 tiles or 12 MB | exit non-zero, nothing written (Req 11.5) |
| Hero_Builder | a size cap unreachable | fail with a clear message (Req 29.1) |

A map failure never changes the Search, its Lookup_Outcome or the Panel content (Req 14.6). A Tile_Proxy lifetime `max-age=N` means `Cache-Control: public, max-age=N, s-maxage=N` plus `CDN-Cache-Control: public, max-age=N`.

## Testing Strategy

**Dual approach.** Property-based tests cover the 33 properties above; example tests cover concrete texts, fixtures, committed-data facts and error cases; the E2E_Suite covers the browser, the map engine, timing and screenshots. Property-based testing fits because the validation, conversion, toning, index building, reverse lookup, URL grammar, label building, landmark validation, list and gate rules are pure functions over large input spaces. It is not used for the Map_Engine itself, camera animation, symbol placement, CDN behaviour, Lighthouse scores, axe or gestures.

**Libraries and runs.** TypeScript: `fast-check` 4.11.0 (already a dev dependency), `numRuns: QUICK ? 20 : 100`. Python: Hypothesis (already in `requirements.txt` and the venv), `max_examples=100`, 20 under `PROPERTY_QUICK=1` through a `quick` profile registered in `tests/conftest.py` if it does not exist yet. Each property is one test, tagged with its number and title.

**Where each property runs.**

| Properties | Runner | Notes |
|---|---|---|
| 1 to 22, 27 to 29, 31 to 33 | vitest (`app/`) | Property 24's card half renders `LandmarkCard` in jsdom; Property 29 renders `PlaceCard` and spies on the orchestrator |
| 23, 25, 26, 30, Property 24's builder half | pytest + Hypothesis (`tests/`) | small synthetic inputs (at most about 40 edges, 10 outlines, 15 table entries), never the full TIGER files (Q37) |

Properties 11 to 13 run in vitest because the Lot_Index_Builder is TypeScript.

Sharp-backed properties (6 to 9) and the Python builder properties stay at 20 runs or fewer under `PROPERTY_QUICK=1`, so the feature's later tests add at most 5 s and the Regression_Check stays at 45 s or less, with 50 s as the hard cap (Req 6.4, 6.5, 36.1).

**Example and unit tests (Req 34.3, 34.8).**

- Tile_Proxy: each failure case of Req 10.1 to 10.5, Fixture_Mode rules, 405, query rejection, fixture manifest SHA and secret-string checks, `api.nyc.gov` fetch guard.
- Lot and place: Lot_Route 200, 400 and headers; committed Lot_Index lookups (74 E 7th St 1897, 92 E 7th St 2009, 331 E 6th St 2012, Req 19.10); a timed Reverse_Grid build (at most 300 ms) and query (at most 20 ms) on the committed index (Req 43.7); Here_Route lot, no lot, outside, by BBL, 404, 400 and cache headers; the log spy (Req 30.10).
- Texts: Post_1950_Notice, Place_Card year cases, Summary_Heading, Address_Phrase, Person_Disclosure, captions, ledger before the first sheet, partial limit stated once, retry button spacing.
- Place_Card: every state, a range lot, several districts, the Vanished_Street statement, close and focus return, the Back link from a record (Req 44).
- Landmark_Card: every line, medium confidence, the route line, sources as links, Compare_Action with the 10 and 90 clamps (Req 50, 21.11).
- Layers_Control: markup, keys, Escape and outside click, "not loading right now" (Req 53, 14.7).
- Share button: with a stubbed `navigator.clipboard.writeText`, activation copies the absolute URL with the canonical Camera_URL of the current camera and card and the polite status says "Link copied"; with no clipboard API or a rejected write, the read-only field holds the same URL, is focused and fully selected (Req 52.9, 52.10).
- What_Is_Here_Control and Enter on the canvas reach `openPlaceAt` with the visible-area centre (Req 45, 27.9).
- Tap classifier boundaries: 5, 6 and 7 px; 499, 500 and 501 ms; a double-click opens nothing (Req 37.3, 37.4).
- Style and layers: layer order of section 5.1, zoom ranges, the street label layout, no line layer under labels, `glyphs` on our origin and no `sprite` in any style (Req 7.2, 7.3, 40, 42.2); the `then` and `today` styles hold identical vector and label layer lists and set `glyphs` both or neither (second coordinator round, answer 6).
- Committed data: the Street_Name_Table required entries (Req 38.3); the label cases of Req 38.10; no Vanished_Street inside ED 31-949 (Req 41.8); every committed Map_Data file's hash matches its name (Req 54.5); every label text in U+0020 to U+00FF and both `@fontsource` packages pinned exactly with an SIL Open Font License licence file (Req 42.4); at most 16 icons of at most 1.5 KB (Req 42.5); the committed Landmark_Fixture passes the validator (Req 34.8), skipped with a reason while it does not exist.
- Carry-over examples: lines 11 to 14 of the `found` fixture (Req 1.4), a page-break run with no `also_on` (Req 2.4), partial figures once (Req 3.3), the geometry snapshot (Req 6.2).

**MCP tests (Req 32.4).** `get_year_built` for 74 E 7th St, 92 E 7th St, 331 E 6th St and a no-lot address; five Tools listed.

**End-to-end (Playwright, Fixture_Mode with the Fixture_Tile_Set, Viewports 390 and 1440, Req 35).**

- The flows and states of Req 35.1 to 35.8, as before.
- Explore flows (Req 35.9): pan and zoom by pointer and keyboard with Avenue_Labels and Neighbourhood_Labels at zoom 13 and Street_Labels at zoom 16 in the East Village (checked with `queryRenderedFeatures` on the `then` map, exposed only in Fixture_Mode builds); a tap on the 74 E 7th St lot gives "Built 1897 (NYC PLUTO)" and district 31-533, then the Place_Action gives "Ten people lived at 74 East 7th Street."; What's here and Enter reach the same card; a tap with no lot within 50 m gives the no-lot card with no Place_Action; Landmark_Card and Compare_Action (skipped until the Landmark_Fixture exists); `place=` and `landmark=` restored on a fresh load; each layer switched off and on.
- At 390 px (Req 35.10): tap, Place_Card in the sheet at `half`, Place_Action, Record_Panel in the sheet.
- Requests (Req 35.11, 35.5, 35.6): no request leaves the local server; every `/map-data/` and `/map-glyphs/` request is HTTP 200 from our origin; no lookup, scan or read before the Place_Action; no Map_Chunk before the first Map_Intent; no Tile_Proxy 404.
- Measurements (Req 29.12 to 29.15, 54.3): CLS exactly 0 with the shifting element reported; Map_Intent to first frame at most 1.5 s; first frame to labels at most 1.0 s; no long task over 100 ms during a two-second pan at zoom 15 or more; Map_Data and glyph transfer at the Home_Camera at most 250 KB.
- Seam check (group 13, second coordinator round, answer 6): a screenshot at both Viewports with the Divider through a Street_Label, compared left and right of the Divider; a visible seam leads to the third-map fallback of section 10, reported.
- Screenshot_Set: the names of Req 35.7 and 35.12, every camera inside the Fixture_Tile_Set coverage or the Landmark_Fixture camera (Req 11.9).

**Fixture sizes.** Fixture_Tile_Set at most 900 tiles and 12 MB (about 552 planned), plus only the Landmark_Fixture camera tiles not already held. The Landmark_Fixture holds only the Demo_Area entries (expected under 10 KB). No Map_Data fixture is added: the E2E_Suite uses the committed production files, except the fixture Landmark_Set.

**Tooling checks (Req 29, 54).** The Budget_Check adds the three `(map)` routes at 170 KB, the Map_Chunk at 300 KB JS and 12 KB CSS, the Map_Engine worker at 160 KB, each Map_Data file at its Req 54.1 limit, the glyph files at 120 KB uncompressed and at most four, prints each size with its limit, and fails when a first-load chunk holds Map_Engine code or a Map_Data or glyph file. The Lighthouse_Check keeps the floors of Req 29.8 to 29.10 and prints Total Blocking Time and Map_Chunk main-thread time.

**Checkpoints (Req 36).** Each group: `bash scripts/regression-check.sh` (at most 42 s after group 1, at most 45 s from group 2, 50 s hard cap, which a session may use without asking; every checkpoint reports the measured time); `bash scripts/e2e.sh` with the Budget_Check, Lighthouse_Check and screenshots reviewed once at both Viewports; `.venv/bin/pytest -q` and the Reader_Harness baseline when the reader changed. Groups that add builders also re-run them and check the committed outputs are byte-identical (Req 36.5): `.venv/bin/python pipeline/build_street_labels.py`, `build_vanished_streets.py`, `build_district_set.py`, `build_landmarks.py` and `npm --prefix app run glyphs:build`. Landmark checks on the committed Landmark_Table (the Landmark_Validator test, the Landmark_Builder re-run) start in the group that builds them (tasks group 7); the checkpoints of groups 2 to 4 do not run them, so a committed table that does not yet validate never blocks those groups (second coordinator round, answer 1). No checkpoint calls the Anthropic API or the Upstream_Tile_Service.

## Requirement traceability

| Requirement | Design sections | Properties |
|---|---|---|
| 1 Line_Accounting | 9 | 1 |
| 2 `also_on` | 9 | 2 |
| 3 Partial once | 9, 22 | (example) |
| 4 Ledger | 9 | 3 |
| 5 Record headroom | 9, 21 | (Budget_Check) |
| 6 Regression time | 9, Testing Strategy | (timing) |
| 7 Map engine | 1, 10 | (examples, E2E) |
| 8 Tile requests | 2 | 4, 5 |
| 9 Toning, caching | 2 | 6, 7, 8, 9 |
| 10 Failures, key | 2, Error Handling | 10 |
| 11 Fixture tiles | 2, 3 | (examples) |
| 12 Map view | 4, 5 | (E2E) |
| 13 Overlays | 5, 20 | 28 |
| 14 Loading and errors | 11 | (examples, E2E) |
| 15 Map_Home | 6 | (examples) |
| 16 Search field | 6 | (examples) |
| 17 Search on the map | 6, 17.2 | 18, 29 |
| 18 Record_Panel | 7 | 1, 15 |
| 19 Lot_Index | 16.1, Data Models | 11, 12, 13, 20 |
| 20 Year built | 7 | 14 |
| 21 Then and now | 10 | 16 |
| 22 Year switch | 10 | 22, 28 |
| 23 Record_URLs | 8, 19 | 21 |
| 24 San Juan Hill | 8 | (examples, E2E) |
| 25 Boston | 8 | (existing tests) |
| 26 Bottom sheet | 4 | (examples, E2E) |
| 27 Accessibility | 12 | 18 |
| 28 Motion | 10 | (examples) |
| 29 Performance | 3, 21 | 17 |
| 30 Privacy | 16.3, 17.2, 19 | 22, 24, 29 |
| 31 Attribution | 13 | (examples) |
| 32 MCP tool | 14 | (MCP tests) |
| 33 Experience changes | 14 | 18 |
| 34 Component tests | Testing Strategy | all |
| 35 E2E and screenshots | Testing Strategy, 3 | (E2E) |
| 36 Checkpoints | Implementation groups, Testing Strategy | (checkpoints) |
| 37 Explore | Architecture, 17.3 | 32 |
| 38 1950 street names | 15.2 | 25, 26 |
| 39 Street line data | 15.1, 15.2, 15.5, 15.6 | 32 |
| 40 Street labels | 5.1, 5.2 | 25 |
| 41 Vanished streets | 15.3, 5.1 | 25, 26, 30 |
| 42 Glyphs and icons | 5.3, 5.4 | 25 |
| 43 Reverse lookup | 16 | 19, 27, 33 |
| 44 Place_Card | 17 | 29 |
| 45 What's here | 12 | (examples) |
| 46 Neighbourhoods | 18.3, 5.1 | 25, 27 |
| 47 Landmark_Table validator | 18.1 | 23 |
| 48 Landmark_Builder | 18.2 | 24, 26 |
| 49 Landmarks on the map | 5.4, 18.3 | 24 |
| 50 Landmark_Card | 18.4, 10 | 24 |
| 51 Landmarks_In_View | 18.3 | 31 |
| 52 Camera_URL | 19 | 21, 22 |
| 53 Layers_Control | 20 | 28, 18 |
| 54 Map data budgets | 15.6, 21 | 32 |
| 55 Answer screens | 22, 5.1, 7 | (examples, screenshots) |
| 56 Colour photo | 23.1 to 23.5, 23.7 | 34, 35, 36, 6, 8 |
| 57 Original photograph | 23.6 | (examples, screenshots) |
| 58 Drawn map | 24.3, 24.4, 24.6 | 38 |
| 59 1950 shoreline | 24.1, 24.2 | 39 |
| 60 Base_Switch | 24.4, 24.5 | 37, 18 |

## Open questions raised by this design

Each has the default this design applies until the owner or coordinator decides.

1. **N1. Map instances on low-memory phones. Decided (second coordinator round, answer 6).** Two instances with identical label layers and `fadeDuration: 0` (about 47 MB of drawing buffers at 390 × 844, DPR 3, against about 71 MB for three); on `webglcontextlost` the WebGL failure path applies. A third, raster-free `overlay` map that alone draws the labels is added only if the group 13 straddling-label screenshot shows a seam, and that change is reported.
2. **N2. Glyph fonts. Decided (second coordinator round, answer 2).** No committed TTFs: the Glyph_Builder reads the latin-subset WOFF files at weights 500 and 600 of the exact-pinned, OFL-licensed `@fontsource/ibm-plex-mono` and `@fontsource/inter-tight` dev dependencies (section 5.3). This is group 6 work and waits on nothing from the coordinator.
3. **N3. Glyph generator.** Default: `app/scripts/build-glyphs.ts` with pinned `opentype.js` and `pbf` and an in-repo SDF step ported from `@mapbox/tiny-sdf`. If a maintained, pinned, pure-JS or WASM generator is available at build time, the task may use it instead and report the reason.
4. **N4. Python builders and Component_Tests.** Requirement 34 names the builder and validator properties as Component_Tests. Default: they run under pytest and Hypothesis inside the Regression_Check, because the builders are Python and share `pipeline/` code; the TS side tests only the committed outputs.
5. **N5. Route group and segment priority.** Default: `(map)` route group with static `manhattan` and `san-juan-hill` segments, checked against the installed Next.js 16.4.6 docs first; if it resolves differently, keep the dynamic pages and branch on the city inside them, with the map island in a client layout component shared by both.
6. **N6. Lot_Key ordinals.** PLUTO writes `EAST 7 STREET`; `normalize()` keeps `7` and `7th` apart. Default: the Lot_Key uses the reader's `keyOf()` (ordinal removal), which Req 19.2's "existing Street_Normalizer" is read to include, and the Display_Address restores the ordinal.
7. **N7. Vector tiles later.** Default: GeoJSON now; static MVT from our origin only if a future city-wide data set outgrows one file.
8. **N8. Tap delay.** Default: a single tap opens its card 300 ms after the pointer up, so a double-tap only zooms (Req 37.4). Shorter delays risk opening a card on the first tap of a double-tap.
