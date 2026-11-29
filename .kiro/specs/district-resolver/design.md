# Design Document: district-resolver

## Overview

The district resolver turns a modern Manhattan or Boston street address into the 1950 enumeration district(s) (EDs) that contained it. The work splits into an offline part and a runtime part:

- **Offline:** the Outline_Builder (Python) extends `pipeline/tiger2.py` and builds one polygon per ED. It commits the polygons as GeoJSON.
- **Runtime:** the Runtime_Resolver (TypeScript) geocodes the address with the Census geographies endpoint, runs point-in-polygon against the shipped outlines, breaks boundary-street ties with the census-block interior point (the Side_Point), and returns ranked Candidates.
- **Evaluation:** the Evaluation_Harness runs the 64 Fixture_Set addresses offline against the committed data and fails the build on regressions.

Design principles, in priority order:

1. **Honest over clever.** `confident` is returned only under the narrow rules of Requirement 15.1 and 16.5. A Status of `candidates` (2 to 4 EDs) is a normal, successful outcome: the page finder scans every candidate district and the handwritten house number decides.
2. **Simplest thing that meets the criteria.** No new geometry engine. The outline builder reuses `tiger2.py` (parser, normalizer, network index, corner assembly, hull). The runtime uses one small library (`flatbush`) and about 300 lines of hand-written planar geometry.
3. **All decisions are data.** Outlines, aliases, coverage, the block rule and both caches are committed JSON files, so every run is reproducible and free.

### Key research findings that shape the design

| Finding | Source | Design consequence |
|---|---|---|
| Building outlines per request takes 2 to 37 s in Manhattan, mostly corner geocoding | `docs/resolver-findings.md` | All outlines are precomputed offline. Runtime is geocode plus point-in-polygon |
| `tiger2.py` reaches Manhattan 15/17 and Boston 7/18 | `tests/baselines/resolver_tiger_nyc_boston.json` | Builder extends `tiger2.py` and keeps its fixes (direction-aware keys, flip rejection, split points, aliases, hull fallback) |
| `tiger2.py` builds outlines around a geocoded anchor (`local()` radius). There is no anchor when building all EDs offline | `pipeline/tiger2.py` | Duplicate street names are handled by city-wide clustering (Requirement 6), not by a search radius |
| `tiger2.nd()` drops a trailing direction (`Huntington Ave S` loses `s`) | `pipeline/tiger2.py` | Normalizer is fixed to read a trailing direction (Requirement 2.2) |
| `tests/fixtures/geocode_cache.json` exists, has 810 entries in the old `locations` shape (`[{lat, lon, matched, pre}]`, keyed by raw `"addr, City, ST"`), and holds mostly split-point corner lookups. It holds 35 of the 64 fixture addresses (no out-of-scope ones) and no side data | local inspection | Old entries are migrated into the new Corner_Cache. The Geocode_Cache is rebuilt in the new geographies shape by one explicit Geocode_Refresh_Command run |
| Manhattan has 2,445 EDs, 2,297 with `Bounded by`; Boston 1,308 metadata records (1,307 distinct EDs; 15-346 is listed twice), 1,215 with `Bounded by`. Boston has 69 descriptions with `limit`, 104 with `park` | local inspection of `data/nara/` | Non-street boundary support (Requirement 7) targets Boston. **Requirement 1.9 floors (2,298 and 1,217) are above the number of descriptions that contain `Bounded by`; see Risks** |
| Census batch endpoint takes up to 10,000 addresses per request and returns a CSV with matched address, coordinates, `tigerLineId` and side, but no separate pre-direction field | Census Geocoder documentation | Builder sends batches of 1,000 and reads the pre-direction from the matched address with the Street_Normalizer |
| TIGER edges carry start and end node IDs (`TNIDF`, `TNIDT`) | TIGER/Line technical documentation | Corners are TIGER node IDs, which gives the deterministic tie-break of Requirement 4.8 |
| Vercel Hobby functions run on Node with a 250 MB uncompressed bundle limit | Vercel limits documentation | The outline files (budget 5 MB each) are copied into the app at build time and traced into the route handler bundle |

## Architecture

```mermaid
flowchart LR
  subgraph Offline["Offline (developer machine, Python)"]
    NARA[(data/nara/ny.json, ma.json)]
    TIGER[(data/tiger/*.zip<br/>edges, featnames,<br/>cousub, arealm)]
    REF[(data/ref/aliases.json<br/>data/ref/corner_cache.json)]
    GC[(tests/fixtures/geocode_cache.json)]
    OB[Outline_Builder<br/>pipeline/build_outlines.py<br/>imports tiger2.py]
    BR[pipeline/block_rule.py<br/>fills intersections]
    NARA --> OB
    TIGER --> OB
    REF --> OB
    GC -->|Boston fixture count 8.8| OB
    OB -->|--geocode only| CB[[Census batch endpoint]]
    TIGER --> BR
  end
  subgraph Committed["Committed data"]
    OUT[(data/outlines/manhattan.geojson<br/>boston.geojson<br/>build_report.json)]
    COV[(data/ref/coverage.json)]
    BLK[(data/ref/manhattan_block_rule.json)]
  end
  OB --> OUT
  BR --> BLK
  subgraph Runtime["Vercel, Node runtime"]
    RH[POST /api/resolve<br/>route.ts]
    RR[Runtime_Resolver<br/>src/lib/resolver]
    KV[(Upstash Redis<br/>geocode cache)]
    RH --> RR
    RR <--> KV
    RR -->|cache miss| CG[[Census geographies endpoint]]
  end
  OUT --> RR
  COV --> RR
  BLK --> RR
  subgraph Eval["Evaluation (offline, TypeScript)"]
    EH[Evaluation_Harness<br/>app/scripts/eval-resolver.ts]
    FX[(tests/fixtures/resolver_addresses_*.json)]
    BL[(tests/baselines/resolver_runtime.json)]
    RES[(tests/results/resolver_eval.json)]
    EH --> RR
    FX --> EH
    GC --> EH
    BL --> EH
    EH --> RES
    REFRESH[Geocode_Refresh_Command<br/>only networked fixture command] --> GC
    REFRESH -->|64 requests| CG
  end
```

### Runtime request flow

```mermaid
sequenceDiagram
  participant UI as Client UI
  participant RH as POST /api/resolve
  participant RR as resolve()
  participant C as GeocodeCache
  participant G as Census geographies
  UI->>RH: {address, city?, zip?}
  RH->>RR: resolve(req, deps)
  RR->>RR: validate, coverage decision
  RR->>C: get(key)
  alt cache miss
    RR->>G: geographies/address (10 s, 2 attempts)
    G-->>RR: addressMatches + blocks
    RR->>C: put(key, entry)
  end
  RR->>RR: flip filter, bbox check, ZIP filter, disambiguation
  RR->>RR: point-in-polygon, side-point tie-break, status and confidence
  RR->>RR: vanished block rule / street-name fallback (no matches)
  RR-->>RH: ResolveResponse
  RH-->>UI: 200 / 400 / 503 / 500 JSON
```

### Repository layout added by this feature

| Path | Language | Purpose |
|---|---|---|
| `pipeline/tiger2.py` | Python | Extended in place: `nd()` delegates to `street_key.py`; `parse_sides()` gains keyword pairs and reason codes; `load()` gains TIGER node IDs and landmark layers; `build()` gains cluster selection and reason codes |
| `pipeline/street_key.py` | Python | Street_Normalizer (single source for Python) |
| `pipeline/corners.py` | Python | Corner_Cache read/write, Census batch client, flip check |
| `pipeline/landmarks.py` | Python | County-subdivision and area-landmark boundaries |
| `pipeline/build_outlines.py` | Python | Outline_Builder entry point; validation and writing of the Outline_Dataset and build report |
| `pipeline/block_rule.py` | Python | Fills the `intersections` member of the Block_Rule file from TIGER |
| `pipeline/migrate_corner_cache.py` | Python | One-time, offline: moves the old `tests/fixtures/geocode_cache.json` entries into `data/ref/corner_cache.json` |
| `data/outlines/` | data | `manhattan.geojson`, `boston.geojson`, `build_report.json` |
| `data/ref/` | data | `aliases.json`, `coverage.json`, `manhattan_block_rule.json`, `corner_cache.json` |
| `app/` | TypeScript | Next.js project root (`package.json`, `next.config.ts`, `vitest.config.ts`) |
| `app/src/app/api/resolve/route.ts` | TS | Route handler |
| `app/src/lib/resolver/` | TS | Runtime_Resolver modules (below) |
| `app/scripts/eval-resolver.ts` | TS | Evaluation_Harness |
| `app/scripts/refresh-geocode-cache.ts` | TS | Geocode_Refresh_Command |
| `app/scripts/copy-data.mjs` | JS | `prebuild` step: copies the runtime data files into `app/data/` (gitignored) |
| `tests/fixtures/street_keys_golden.json` | data | Golden file shared by Python and TS |
| `tests/baselines/resolver_runtime.json` | data | Baseline with fixture hashes |

The existing `tests/test_resolver_regression.py` (slow, prototype) keeps working by pointing `tiger2.GCACHE_PATH` at the legacy corner entries in `data/ref/corner_cache.json` through a small adapter in `corners.py`.

## Components and Interfaces

### 1. Outline_Builder (Python, offline)

Command:

```
.venv/bin/python pipeline/build_outlines.py [--city manhattan|boston|all] [--geocode [--retry-failed]] [--out data/outlines]
```

- Default is offline: no network, missing corners get `corner_not_cached` (Requirement 4.7).
- `--geocode` enables Census batch geocoding of uncached Split_Points and writes them to the Corner_Cache. It is free (Census) and is run explicitly by the developer, never by tests. It first runs a planning pass (the city is built once against a cache wrapper that records the keys the build asks for and does not find), geocodes only those keys, rewrites `data/ref/corner_cache.json` after each chunk, then builds as usual. `--retry-failed` (only with `--geocode`) also re-sends entries stored as `failed`; without it a `failed` entry is final, like any present entry.
- Writes go to a temporary directory first. Only after every check of Requirement 9.9 passes are the three files moved into `data/outlines/` (atomic `os.replace`). Any failure leaves the committed files unchanged.

#### Build pipeline

```mermaid
flowchart TD
  A[Preflight: 4 TIGER network files + 4 landmark files present and readable<br/>aliases.json valid] -->|fail: exit 2, name files| X[(no output)]
  A --> B[Load NARA EDs per city]
  B --> C[parse_sides per ED -> Sides + Reason_Code]
  C --> D[Load TIGER network: node-ID street index, rail, water<br/>+ cousub and arealm boundaries]
  D --> E[Collect Split_Points -> Corner_Cache lookup<br/>--geocode: batch-geocode misses]
  E --> F[Per ED: resolve Side geometry<br/>alias union, vanished, clusters, landmarks]
  F --> G[Per ED: corners: intersections / split points / boundary crossings]
  G --> H[Assemble polygon, Quality_Flag, Reason_Code, notes]
  H --> I[Round 6 dp, validate geometry 8.6]
  I --> J[Sort features, write GeoJSON + build_report to temp dir]
  J --> K[Validate outputs 9.1-9.4, 9.6, 9.7]
  K -->|ok| L[os.replace into data/outlines/]
  K -->|fail| X
```

#### 1.1 Boundary_Parser (extends `tiger2.parse_sides`)

Signature: `parse_sides(desc) -> ParseResult(sides: list[Side], reason: str | None)` where `Side = {name, from, to, from_kw, to_kw}` (`from_kw`/`to_kw` are `including` or `excluding`). The old list-returning call sites use `parse_sides(desc).sides`.

Algorithm (changes to the prototype are marked **new**):

1. **new:** If `desc` is not a `str`, or stripped is empty or `N/A` or `VOID` (case-insensitive): if no `Bounded by` and the text matches `\bcompris(ing|es)\b` → `institution_only`, else `no_boundary_text`. Return zero sides.
2. If no `Bounded by` (case-insensitive, `\s+` between words): `institution_only` when the text matches `\bcompris(ing|es)\b`, otherwise `no_boundary_text` (Requirement 1.7 precedes 1.6).
3. Take the text between `Bounded by` and `This Enumeration` (or end).
4. Split on `;` (sides), then on `,` (streets within a side). For each segment, as in the prototype:
   - find every split-point phrase with the regex `\b(from|to)\s+and\s+(including|excluding)\s+dwelling\s+at\s+house\s+number\s+(\d+[A-Za-z]?)` (case-insensitive); **new:** record the keyword pair as well as N;
   - remove the phrases, then a trailing compass word, then trailing punctuation;
   - discard empty segments and compass-only segments (`north`, `south`, `east`, `west`, `n w`, `n e`, `s w`, `s e`, and the key-level check `core in DIRS`).
5. Merge consecutive Sides with equal Street_Key and no Split_Points (keep the first name).
6. If more than 2 Sides, first and last share a Street_Key, first has no `from`, last has no `to`: drop the last.
7. **new:** If zero Sides remain → `no_streets_parsed`. Otherwise reason is `None`.

The parser never raises; the builder wraps it in `try/except` only to turn a bug into a failed build, not a silent skip.

#### 1.2 Street_Normalizer (`pipeline/street_key.py`, mirrored in `app/src/lib/resolver/streetKey.ts`)

One specification, two implementations, one golden file.

```
normalize(name) -> StreetKey(dir, core, type) | INVALID
```

1. If `name` is not a string, is empty, or is longer than 200 characters → `INVALID`.
2. Lowercase. Replace a leading `saint ` and a leading `st. ` with `st ` (so `Saint Nicholas` and `St. Nicholas` give the core `st nicholas`).
3. Replace every character outside `[a-z0-9 ]` with a space; split on whitespace. If no tokens → `INVALID`.
   Then replace every token `mt` with `mount` (`Mt. Morris Park West` and TIGER `Mount Morris Park W` give the same key).
4. Merge direction letter pairs: a token `n` or `s` followed by `e` or `w` becomes `ne`, `nw`, `se`, `sw` (handles `N.E.` and `N E`).
5. Strip suffixes, repeating while more than one token remains:
   - last token in `TYPES` → pop; set `type` to its canonical form if `type` is still empty;
   - **new:** last token in `DIRS` → pop; remember it as `trail_dir` if no `trail_dir` yet.
6. If more than one token remains and the first is in `DIRS` → pop it as `lead_dir`.
7. `dir = DIRMAP(lead_dir or trail_dir or "")`.
8. `core = " ".join(tokens)`. A single remaining direction word stays as the core (`West St` → `("", "west", "st")`).
9. Return `(dir, core, type)`.

`TYPES` is the existing table in `pipeline/resolver.py` (st, ave/av/avenue, blvd, pl, rd, dr, ct, ter, pkwy, sq, ln, hwy, way, cir). The TS module embeds the same table; a test asserts both tables equal the `types` member of the golden file.

`format(key) = " ".join(p for p in (dir, core, type) if p)`. Round trip: `normalize(format(k)) == k` (Requirement 2.5).

#### 1.3 TIGER network index (extends `tiger2.load`)

`load(county) -> Network`:

| Member | Content |
|---|---|
| `node_xy[tnid]` | `(lat, lon)` rounded to 6 dp, from the first or last shape point of each edge (`TNIDF`, `TNIDT`) |
| `street[key] -> set[tnid]` | every S-class edge under its `FULLNAME` and every featnames `FULLNAME` for the same `TLID`, keyed by Street_Key |
| `street_line[key] -> set[tnid]` | end nodes of R- and H-class edges whose `FULLNAME` or a featnames `FULLNAME` normalizes to a Street_Key with a non-empty street type (uptown Park Ave is `R1011` "Park Ave"), keyed by Street_Key |
| `edges[key] -> list[(tnid_a, tnid_b, polyline)]` | edge geometry per key, for clustering and segment tests |
| `rail -> list[(tnid_a, tnid_b, polyline, name_norm)]` | R-class edges, separate collection |
| `water -> list[(..., name_norm)]` | H-class edges, separate collection |

`street_nodes()` never consults the `rail` or `water` collections (Requirement 3.3). It reads `street[key] ∪ street_line[key]` for every matching key, so a street-named railroad or water edge (`Park Ave`, `R1011`) is found as a street, while a name with no street type (`New York Central R.R.`, `East River`) never is. Railroad and water lookups filter their collection by `name_norm` equality (Requirements 7.3, 7.4); `rail` and `water` still hold every R and H edge, street-named or not. The prototype's fuzzy `same()` fallback for long names is kept but only when an exact key lookup is empty, and its use is recorded in the ED notes.

#### 1.4 Alias_Table application

`lookup(side_name, city) -> SideGeometry | Vanished | Miss`:

1. `k = normalize(strip_extended(side_name))`, where `strip_extended` drops a trailing word `Extended`, `Ext` or `Ext.` (`Amsterdam Ave Extended` is the same street; the corner may then be a near miss, Requirement 4.12). The ED notes record `side '<name>': looked up as '<name without Extended>'`.
2. Find alias entries of the city where `k` equals `old` or `new`.
3. If an entry is `vanished` → return `Vanished` (Reason_Code `street_vanished`, recorded once per ED).
4. Union of the node sets of `k`, `old` and `new`, each looked up the way a Side is (the `street[key] ∪ street_line[key]` rule of 1.3 and the type rule of `street_nodes()`: equal direction and core name, equal street type or none on one side). A node is counted once. Vanished entries add nothing to the union; they are handled by step 3.

Implemented in `build_outlines.street_nodes(net, name, aliases)`, `alias_entries()` and `vanished_alias()`; `build()` reads the table through `LocalSources.aliases()` (`ref_data.load_aliases`) and passes the city's entries to `build_ed()`. An alias that matches a Side adds a `matched <keys>` note to the ED.

`lookup(net, name, aliases) -> SideLookup(outcome, nodes, keys, entry)` wraps steps 2 to 4 (`outcome` is `found`, `vanished` or `miss`); `build_ed()` uses it for every Side of kind `street`.
5. Empty (after the alias union) → `miss`. `build_ed()` reports one `(Side name, outcome)` per street Side; `build_city()` adds the ED and the name (whitespace collapsed).

Miss report (Requirement 5.5): `street_miss_report(records)` gives `{name, ed_count}` per city. A miss is a Side of kind `street` whose lookup yields no node, with or without an alias entry. City limits, railroad, water and landmark Sides have their own codes and are not listed. `ed_count` is the number of distinct EDs of that city whose Sides name it (twice in one ED counts once). The name is the Side name as written, so two spellings are two entries. Sorted by `(-ed_count, name)` (name by code point); a name an entry marks vanished is excluded. `build_report` copies it into `street_misses`; the report check (9.4) requires unique names, `ed_count` from 1 to the city's ED count, the sort order, and does not scan the names for timestamps or paths.

#### 1.5 Duplicate street clustering (Requirement 6)

Clusters are computed once per Street_Key per city:

- Single-linkage over the key's edges: two edges join when any vertex of one lies within **1,000 m** of any vertex of the other. Implemented with a 1,000 m grid hash, so it is close to linear. The distance is 1,000 m, not 100 m, because TIGER streets routinely have gaps of a few hundred metres; with a 100 m rule most Street_Keys split into several clusters and about 1,000 districts per city went through cluster selection and regressed. Real duplicates (Green St in Charlestown and in Jamaica Plain) are kilometres apart. A Street_Key is a *duplicate* only when it has 2 or more clusters under this rule.
- Per ED, each Side whose key has exactly one cluster is *single-cluster*.
- **Unambiguous corners** of the ED: cached matched Split_Point corners, plus the one shared node of any two consecutive Sides that share exactly one node of the city network. This holds whether or not either Side is single-cluster: the corner is a single node, so it is unambiguous even when a Side's street name is duplicated elsewhere in the city. Zero shared nodes, or two or more, give no corner. A district whose Sides all name duplicated streets therefore resolves when its consecutive Sides meet at single nodes.
- **Reference points** (a set, not a centroid, which a long street or two far corners can pull off every street): the unambiguous corners if there are any; else the nodes of the ED's other single-cluster Sides; else none.
- For each multi-cluster Side, the distance of a cluster is the **minimum**, over the reference points, of the distance from the point to the nearest point of any edge of the cluster. Sort ascending. If `d2 - d1 < 200 m`, or there is no reference point → ED `unresolved`, `ambiguous_street`, null geometry, with notes `ambiguous_street <key>: clusters=<n> d1=<m> d2=<m>` or `ambiguous_street <key>: clusters=<n> no reference point`. Otherwise select the nearest cluster and note `cluster <key>: clusters=<n> selected=<m>`.

#### 1.6 Non-street boundaries (Requirement 7)

Two extra layer types per state, read from `data/tiger/` and added to `data/fetch_data.sh`:

| File | Use |
|---|---|
| `tl_2024_25_cousub.zip`, `tl_2024_36_cousub.zip` | County subdivisions: Boston city and neighbouring towns (Brookline, Newton, Dedham, Milton, Quincy, Chelsea, Revere, Winthrop, Cambridge, Somerville, Everett); Manhattan borough |
| `tl_2024_25_arealm.zip`, `tl_2024_36_arealm.zip` | Area landmarks: parks, cemeteries |

Side classification (first rule that matches):

| Side text (normalized) | Kind | Geometry |
|---|---|---|
| `city limit(s)`, `borough limit(s)` | `city_limits` | outer ring of the city's own cousub polygon |
| `<town> line` where `<town>` equals one cousub `NAME` | `city_limits` | shared boundary between the city and that town (city ring vertices within 30 m of the town ring) |
| matches railroad regex (`railroad`, `railway`, `r r`) | `rail` | rail edges with equal `name_norm` (if the Side is unnamed, all rail edges, as the prototype does) |
| contains `river`, `creek`, `channel` | `water` | water edges with equal `name_norm` |
| `<name> [north|south|east|west] boundary line` or a name ending `park`, `cemetery`, `common`, `playground` | `landmark` | outer ring of the single arealm polygon whose `FULLNAME` equals `<name>` |
| otherwise | `street` | Street_Key lookup |

A boundary line matching zero or several distinct geometries is unresolved: `city_limits_unresolved` for `city_limits`, `non_street_boundary_unresolved` for the others. The Side is omitted and the ED is built from the rest (Requirements 7.5, 7.6).

Corners involving a boundary polyline: candidate nodes are the street's nodes within 15 m of the polyline (rail, water, cousub or landmark ring); the 4.8 rule picks one. Two consecutive boundary polylines: the vertices of one within 15 m of the other.

#### 1.7 Corner resolution (Requirement 4)

For Sides `a = seq[i]`, `b = seq[(i+1) % n]`:

```
if a.to is None and b.from is None:
    nodes = nodes(a) ∩ nodes(b)                  # shared TIGER node IDs (after cluster selection)
    if len(nodes) == 1:    corner = nodes[0]      (unambiguous)
    elif nodes:            deferred: choose later by 4.8
    else:
        (d, na, nb) = closest pair of nodes(a) x nodes(b)    # lowest ids on a tie
        if d <= 150 m:     corner = midpoint(na, nb); reason corner_near_miss     (4.12; not unambiguous)
        else:              corner unresolved: corner_no_intersection              (4.9)
else:
    for each split point (a.to on a, b.from on b):
        entry = corner_cache.get(key(hn, street, city, state))
        matched            -> corner point (unambiguous)
        direction_flip     -> unresolved: direction_flip
        no_match / failed  -> unresolved: corner_geocode_failed
        missing (offline)  -> unresolved: corner_not_cached
```

A `corner_near_miss` corner is a resolved point with a Reason_Code: its midpoint joins the ring, the code is recorded in Boundary_Text order like any other (note `corner <a> x <b>: corner_near_miss (<d> m)`), and `classify()` therefore returns `approximate` (convex hull) with the first recorded code, or `unresolved` with it when fewer than 3 distinct corners exist. It never gives `exact`. The midpoint is not an unambiguous corner, so it is not used for the centroid below or for cluster reference points. The closest pair is found with a 150 m grid hash over one node set, so a long street costs near-linear time.

Deferred multi-node corners: centroid `c` of the ED's unambiguous corners. If there are none → `corner_ambiguous` (Requirement 4.11). Else pick `argmin(haversine(node, c), tnid)` (Requirement 4.8).

Two-Side mid-block EDs (common in Manhattan): the prototype's handling is kept. With two Sides `a` (`from` N1, `to` N2) and `b` (`from` N3, `to` N4) the four Split_Points become the four corners.

#### 1.8 Split_Point geocoding and the Corner_Cache

- Corner_Cache key (Requirement 4.4): `f"{hn} {street}, {city}, {state}"`, uppercased, whitespace collapsed, trimmed. Example: `160 E. 103RD, NEW YORK, NY`.
- `--geocode` mode collects all uncached keys of a city, sorts them, and posts them to `https://geocoding.geo.census.gov/geocoder/locations/addressbatch` (`benchmark=Public_AR_Current`, multipart `addressFile` CSV `id,street,city,state,zip`) in chunks of 1,000. Each request: 300 s timeout, up to 3 retries (so up to 4 requests per chunk) with 10 s backoff before each retry (Requirement 4.10).
- Each CSV row becomes one cache entry:
  - `Match` → compute the matched address's pre-direction with the Street_Normalizer. If the input pre-direction is E or W and differs → `direction_flip` (Requirement 4.5). Else `matched` with lat/lon.
  - `No_Match` / `Tie` → `no_match`.
  - Chunk failed after retries → every key in the chunk gets `failed`; the build continues.
- The cache is written sorted by key, 1-space indented, LF, so diffs stay readable.
- With an entry present (any status) the builder makes 0 requests for it (Requirement 4.6).

#### 1.9 Outline assembly and quality

For each ED:

```
if parse.reason in {no_boundary_text, institution_only}:  unresolved, that reason          (8.5)
resolved_sides = sides with geometry; unresolved_codes = [code per unresolved side/corner, in Boundary_Text order]
corners = resolved corners after 4.8 choice; distinct = dedupe corners closer than 1 m
if any side or corner unresolved, or any corner is corner_near_miss:
    if ambiguous_street recorded: unresolved, ambiguous_street                              (6.2)
    elif len(distinct) >= 3: approximate, convex hull, reason = unresolved_codes[0]          (8.3)
    else: unresolved, reason = unresolved_codes[0] or too_few_corners                         (8.4)
else:
    if len(distinct) >= 3: exact, polygon in Boundary_Text corner order                      (8.2)
    else: unresolved, too_few_corners
round to 6 dp; validate (closed, >= 4 positions, finite, area >= 1 m^2, inside city bbox)
    fail -> unresolved, invalid_geometry, null geometry                                        (8.6)
```

An `exact` polygon whose ring self-intersects (corner order wrong) is not exact: it is replaced by its convex hull with Quality_Flag `approximate` and reason `invalid_geometry`. This keeps 8.7 (one reason for every non-exact outline) and avoids shipping a bow-tie.

City bounding boxes (used for 8.6 and as the runtime's in-scope check): Manhattan lon −74.05 … −73.90, lat 40.68 … 40.89; Boston lon −71.20 … −70.98, lat 42.22 … 42.40.

`house_number_ranges`: one entry per Side that has both a `from` and a `to` Split_Point on the same street: `{street, low, high}` with the numeric parts of the two numbers (letter suffixes dropped for comparison). A Side with only one Split_Point gives no range, because one number does not say which way the range runs.

Fixture check (Requirement 8.8): for each Boston fixture, take the first non-flip match point from the Geocode_Cache and test it against the true ED's outline (contains or within the 13.2/13.3 tolerance). Report `N of 18` plus the ids not counted, with `no_geocode` for fixtures missing from the cache.

ED count check (Requirement 8.9): expected 2,445 and 1,307 are constants (Boston's metadata has 1,308 records and lists ED 15-346 twice, so 1,307 distinct EDs). A difference is printed and the process exits 3 after writing.

#### 1.10 Street clusters, Place labels and House_Number_Anchors (Requirements 22, 24.1, 24.2)

**[Added 25 Nov 2026 (zero-choice lookup)]** New module `pipeline/street_places.py`, run by `build_outlines.py` after the TIGER index is loaded. It reads only inputs the builder already has (TIGER edges with `ZIPL`, `ZIPR`, `LFROMADD`, `LTOADD`, `RFROMADD`, `RTOADD`; the Block_Rule; the Corner_Cache) plus the new hand-made Place_Table. No network.

- **Edges per city.** Street edges (`MTFCC` `S*`) of the county file. Manhattan is the whole of county 36061. For Boston (county 25025, which also holds Chelsea, Revere and Winthrop) an edge belongs to Boston when its midpoint is inside the Boston polygon of `tl_2024_25_cousub`.
- **Clusters.** The same `cluster_edges(key)` and 1,000 m single-linkage rule as 1.5, computed for every Street_Key, not only for keys named in Sides. Clusters are ranked by (lon, lat) of their west-most vertex; rank `n` (from 1) gives Place_ID `<city>:<street key string>:<n>`.
- **Labels.** Dominant ZIP by length (half an edge to `ZIPL`, half to `ZIPR`), ties by ascending ZIP, mapped through the Place_Table. Equal labels inside one Street_Key get ` (<ZIP>)`, then ` (<n>)`. A cluster with no listed ZIP is labelled `Boston` or `Manhattan`, and the build report lists it under `place_table_missing`.
- **Display names.** The Street_Place_Index is keyed by the same display names as `app/data/street_names.json` (the suggestion list), mapped to their Street_Key, so the experience spec can join the two files by name.
- **Anchors.** For each cluster:
  1. TIGER ranges: `LFROMADD`/`RFROMADD` at the edge's first vertex, `LTOADD`/`RTOADD` at its last vertex, only values matching `^\d{1,6}$`.
  2. Block_Rule (Manhattan numbered streets): for every block `{from, avenues: [a0, a1]}` of the street's side and number range, if `intersections["<street>|<a0>"]` exists, anchor `(from, that point)`. `avenues[0]` is the low-number end of the block (for example `1–49` starts at 5th Ave). A missing intersection, such as `w 63rd st|amsterdam ave` (removed for Lincoln Center), gives no anchor; the anchors on each side bracket it instead.
  3. Corner_Cache Split_Points whose street normalizes to the key and whose point is within 150 m of the cluster.

  Same house number: keep Split_Point, then Block_Rule, then TIGER, then smaller longitude. Anchors are stored sorted by house number, coordinates at 6 dp.
- **Outputs.** `data/ref/street_places.json` (no geometry; safe to ship to the client) and `data/ref/street_lines.json` (server only: cluster polylines simplified with Douglas-Peucker at 5 m, plus anchors). Both are written with sorted keys and fixed float formatting for byte-identical rebuilds (22.7), copied into `app/data/` by the existing `prebuild` step and traced into the resolve route. Estimated sizes: under 0.3 MB and under 3 MB per city, against limits of 1 MB and 10 MB (22.8).

Worked example, `200 W 63rd St`: the W 63rd St cluster has Block_Rule anchors 1 at Central Park West, 100 at Columbus Ave and 300 at West End Ave (the Amsterdam Ave intersection is gone), plus TIGER range anchors on the surviving segments. House number 200 is bracketed by 100 and 300, so the estimate is the midpoint of Columbus–West End, close to where Amsterdam Ave crossed in 1950.

### 2. Block_Rule filler (`pipeline/block_rule.py`)

Reads the hand-written `rules` of `data/ref/manhattan_block_rule.json`, computes each needed `(numbered street, avenue)` intersection from the TIGER network (shared node of the two Street_Keys; nearest to the street's centroid when several), and rewrites only the `intersections` member. Runtime never needs TIGER.

### 3. Runtime_Resolver (TypeScript)

Modules in `app/src/lib/resolver/`:

| Module | Responsibility | Requirements |
|---|---|---|
| `types.ts` | Public types (below) | 10.13, 18 |
| `validate.ts` | Request validation | 10.1, 10.2 |
| `coverage.ts` | Coverage_Table load, alias normalization, Trailing_State removal (`stripTrailingState`, `geocoderCity`), coverage decision | 10.3–10.9, 10.14–10.18 |
| `streetKey.ts` | Street_Normalizer | 2 |
| `geocoder.ts` | URL builder, fetch with timeout/retry, response parsing, Side_Point extraction, flip filter | 10.12, 11, 14.1 |
| `geocodeCache.ts` | `GeocodeCache` interface, key function, bindings | 11.5–11.7 |
| `dataset.ts` | Outline_Dataset load (once per instance), schema check, Flatbush index, retry after failure | 9.8, 9.10, 19.3, 19.10 |
| `geometry.ts` | Local metric projection, point-in-polygon, point-to-boundary distance, haversine, segment-polygon intersection, simplification | 13, 18.3 |
| `search.ts` | Candidate search, ranking, nearby search | 13 |
| `disambiguate.ts` | ZIP filter, ED sets, match list, resolved-match choice | 12 |
| `places.ts` | **[Amended 25 Nov 2026 (zero-choice lookup)]** Place grouping, narrowing, Scan_Order, `multi_place` shaping (3.11) | 22.10, 23 |
| `streetPosition.ts` | **[Amended 25 Nov 2026 (zero-choice lookup)]** Position_Estimate and street-position search (3.12) | 24, 25 |
| `tieBreak.ts` | Side-point tie-break | 14 |
| `decide.ts` | Status, confidence, padding | 15 |
| `blockRule.ts` | Vanished-address block rule | 16 |
| `streetFallback.ts` | Street-name fallback | 17 |
| `shape.ts` | Response shaping, ordering, simplification, messages | 18 |
| `resolve.ts` | Orchestration: `resolve(req, deps)` | all |

`resolve.ts` separates I/O from logic:

```ts
export interface ResolverDeps {
  dataset: () => Promise<Dataset>;          // loaded once per instance (19.3)
  coverage: () => Promise<CoverageTable>;
  blockRule: () => Promise<BlockRule | null>; // null when missing/unparseable (16.8)
  cache: GeocodeCache;
  fetchGeocode: (url: string, signal: AbortSignal) => Promise<unknown>; // injected; harness binds to a thrower
}
export async function resolve(req: unknown, deps: ResolverDeps): Promise<ResolveResponse>;
export function decideFromGeocode(req: ValidRequest, cov: CoverageDecision,
  geo: GeographiesEntry, ds: Dataset, br: BlockRule | null): ResolveResponse; // pure; used by property tests
```

#### 3.1 Runtime pipeline

```
resolve(raw):
  v = validate(raw)                         -> invalid_request (no geocoder call)          10.1, 10.2
  cov = coverageDecision(v, coverageTable)  -> invalid_request (city/zip conflict) | not_covered   10.4–10.9, 10.15–10.17
  ds  = dataset()                            -> throws DatasetError -> route 500           19.10
  key = cacheKey(v, cov)
  entry = cache.get(key) ?? geocodeWithRetry(v, cov)   -> geocoder_unavailable on failure  11.1, 11.4
  if fetched: cache.put(key, entry)          (also for 0 matches)                           11.6
  return decideFromGeocode(v, cov, entry, ds, blockRule)

decideFromGeocode:
  ms = flipFilter(entry.matches, requestedDir)                                              11.2, 11.3
  if ms empty: return noMatchPath(...)                                                      16, 17
  ms = ms.filter(inCityBBox)            ; if empty -> not_covered                           10.11
  ms, zipMissed = zipFilter(ms, v.zip)                                                      12.6, 12.8
  sets = ms.map(m => edSet(search(m.point)))
  # [Amended 25 Nov 2026 (zero-choice lookup)] no needs_disambiguation: see 3.11
  if v.place: ms = keepPlace(ms, v.place)  ; if empty -> noMatchPath on that cluster only    23.1, 23.2
  if zipMissed or distinct(sets) > 1: return placeDecision(ms, sets, v)  # one Place or multi_place   23.3–23.8
  m = chooseResolved(ms)                                                                    12.7
  found = search(m.point)               # contains / within_tolerance, ranked 13.5          13.1–13.5
  tb = sidePointTieBreak(found, m)                                                          14
  if found empty and tb not conflict: found = nearby(m.point, 400 m)                         13.7
  if found empty: return not_placed (26.4 text)                                             13.11, 15.7, 26.4
  return shape(decide(found, tb, ds), m)                                                    15, 18
```

`requestedDir` is the direction of `normalize(street part of the address)`. The flip filter acts only when that direction is `e` or `w`; it keeps a match whose pre-direction equals it and drops one whose pre-direction is a different non-empty value. Matches with empty pre-direction are kept, as in the prototype.

City bounding box: the union bbox of all non-null Outlines of the Covered_City, computed at load. "Outside the bounding box of every Outline" (10.11) is read as outside this union bbox. The alternative reading (outside every single outline's bbox) would call an in-city address "not covered" when its ED is unresolved, which is a wrong message.

#### 3.1.1 City check and Trailing_State (Requirements 10.4, 10.15 to 10.18)

`normalizeCity(name)` is unchanged (10.4): lowercase, delete `[^\p{L}\p{N}\s]`, collapse whitespace, trim. The only change is how `coverageDecision` finds the alias match for `req.city`. A new pure, exported helper in `coverage.ts` runs first:

```ts
const TRAILING_STATE = /,\s*([A-Za-z]\.?){2}\s*$/;      // applied to the trimmed city

export type TrailingStateResult =
  | { kind: "absent" }                                   // no Trailing_State: use the city as typed
  | { kind: "accepted"; city: CoveredCity; name: string } // remaining name is an alias and the code matches its state
  | { kind: "rejected" };                                // Trailing_State present, criterion 15 not satisfied

export function stripTrailingState(city: string, table: CoverageTable): TrailingStateResult;
```

```
stripTrailingState(city, table):
  s = city.trim()
  m = TRAILING_STATE.exec(s)
  if m is null:                          return absent                      # 10.17: no comma, or not at the end
  name  = normalizeCity(s.slice(0, m.index))                                 # remove ONE suffix, then 10.4 normalization
  code  = m[0].replace(/[^A-Za-z]/g, "").toLowerCase()                       # "N.Y." -> "ny"
  match = table.aliasIndex.get(name)                                         # undefined when name is "" (no empty alias)
  if match !== undefined and code == table.cities[match].state.toLowerCase():
                                          return accepted(match, name)       # 10.15
  return rejected                                                            # 10.16

aliasCity(city, table):                  # used by coverageDecision for req.city
  r = stripTrailingState(city, table)
  absent   -> table.aliasIndex.get(normalizeCity(city))                      # exactly today's behaviour (10.4)
  accepted -> r.city
  rejected -> undefined                                                      # falls through to ZIP (10.6) and not_covered (10.9)
```

`coverageDecision` replaces `table.aliasIndex.get(normalizeCity(req.city))` with `aliasCity(req.city, table)`. Nothing else in the function changes, so the ZIP rules (10.6), the conflict (10.7, `New York, NY` with a Boston ZIP) and the unknown-ZIP rule (10.8) apply to a Trailing_State city exactly as to a plain alias.

Design points:

- **`absent` keeps today's behaviour.** A city with no comma suffix goes through the old path, so `NY`, `N.Y.C.` and ` NYC ` are unchanged, and `New York NY` (no comma) normalizes to `new york ny`, which matches no alias (10.17).
- **`rejected` is a result of its own, not a fallback to the unstripped name.** Falling back would break `, NY`: its unstripped normalization is `ny`, which is the Manhattan alias `NY`, but 10.16 requires no match. For the other rejected examples (`New York, CA`, `Boston, NY`, `Manhattan, MA`, `Chicago, IL`, `Springfield, MA`) the unstripped name (`new york ca`, ...) matches no alias either, so the explicit `rejected` changes only `, NY`-style cases (empty remaining name).
- **One suffix, end only (10.17).** The regex is anchored at the end and applied once. `New York, NY, NY` strips the last `, NY`, leaves `new york ny`, matches no alias and is `rejected`. `New York, NY, USA` has no Trailing_State (`USA` has 3 letters), so it is `absent` and matches no alias. `NYC` and `, NYC` do not match the 2-letter pattern.
- **The code only validates, it never selects (10.17).** The Covered_City comes from the alias; `CoverageDecision.state` is always `table.cities[city].state`, so the geocoder `state` parameter never comes from the typed city. The code is compared case-insensitively with periods ignored, so `ny`, `N.Y.` and `NY` are the same.
- **The geocoder city has no accepted Trailing_State.** `geocoderCity(city, table)` in `coverage.ts` returns `name` of an `accepted` result and the city as typed otherwise (`absent`, or `rejected`, which never reaches the geocoder because it is `not_covered`). `resolve.ts` uses it for the geocode request, so `New York, NY` is sent as city `New York` and the one-line address is `74 E 7th St, New York, NY`, not `..., New York, NY, NY`. `New York, NY` and `New York` therefore share one Geocode_Cache entry.
- **Aliases are not stripped.** `parseCoverageTable` still indexes aliases with `normalizeCity` only. `NY` is an alias; `NY, NY` is the alias `NY` plus a Trailing_State `NY`.
- **Complexity.** One regex and one `Map` lookup, no I/O. The helper is pure and takes the already-built `CoverageTable`, so property tests need no files.


**Census place name (10.19).** `parseCoverageTable` also builds `geocoderNames: Map<normalized alias, Census place name>` from each city's optional `geocoder_names`. `geocoderCity(city, table)` takes the name 10.17 gives (without an accepted Trailing_State, else as typed) and returns `geocoderNames.get(normalizeCity(name)) ?? name`, so `Manhattan`, `manhattan, ny` and `New York` all reach the Census_Geocoder, and the geocode cache, as `New York`. The Fixture_Mode geocode cache reads the committed recording with no key rewriting (the earlier `manhattanFallbackKey` wrapper hid this gap and is removed).

#### 3.2 Geocoding (Requirement 11)

URL (built with `URLSearchParams`, which percent-encodes every value, Requirement 10.12):

```
https://geocoding.geo.census.gov/geocoder/geographies/address
  ?street=<house number + street>
  &city=<geocoderCity(city, table)>     (omitted when coverage came from ZIP; the city without an accepted Trailing_State, otherwise as typed)
  &state=<NY|MA>                        (always the Coverage_Table state of the decided Covered_City, 10.17)
  &zip=<zip>                            (only when given)
  &benchmark=Public_AR_Current
  &vintage=Current_Current
  &layers=2020 Census Blocks
  &format=json
```

- Each attempt: `AbortSignal.timeout(10_000)`. Two attempts. A non-2xx status, timeout, network error or a body without `result.addressMatches` array counts as a failed attempt. Total ≤ 20 s.
- Parsing keeps only what the resolver needs (the trimmed Geographies_Response stored in the cache):

```ts
interface GeocodeMatch {
  matched: string;                 // matchedAddress
  zip: string;                     // addressComponents.zip (5 digits) or ""
  pre: string;                     // addressComponents.preDirection lowercased, or ""
  lat: number; lon: number;        // coordinates.y / coordinates.x (street-centerline point)
  side_point: { lat: number; lon: number } | null;   // 2020 Census Blocks[0].INTPTLAT/INTPTLON (14.1)
  tiger_side: "L" | "R" | null;    // tigerLine.side
  tiger_line_id: string | null;    // tigerLine.tigerLineId
  block_geoid: string | null;
}
```

`INTPTLAT` / `INTPTLON` are strings like `+40.7272955`; they are parsed with `/^[+-]?\d+(\.\d+)?$/` and range-checked (−90…90, −180…180). Anything else gives `side_point: null`.

#### 3.3 Geocode cache interface (Requirement 11.5–11.7)

```ts
export interface GeographiesEntry {
  kind: "geographies";            // discriminator checked by the harness (20.2)
  v: 1;
  request: { street: string; city: string | null; state: "NY" | "MA" | string; zip: string | null };
  matches: GeocodeMatch[];        // may be empty (cached "no match")
}
export interface GeocodeCache {
  get(key: string): Promise<GeographiesEntry | null>;
  put(key: string, entry: GeographiesEntry): Promise<void>;
}
export function cacheKey(r: { street: string; city: string | null; state: string; zip: string | null }): string;
// `${STREET}|${CITY}|${STATE}|${ZIP}` uppercased, inner whitespace collapsed, empty for nulls
// e.g. "74 E 7TH ST|NEW YORK|NY|"
```

| Binding | File | Used by | Behaviour |
|---|---|---|---|
| `UpstashGeocodeCache` | `cache/upstash.ts` | route handler | Upstash Redis REST API over `fetch` (free tier; no `@upstash/redis` package, since only GET and SET are needed and no network install is required). Key prefix `geo:v1:`. No expiry. Credentials: `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`, else `KV_REST_API_URL` + `KV_REST_API_TOKEN` (what Vercel's Upstash integration may inject); a pair counts only when both its URL and token are set. They are read only in `route.ts` (19.9). `get` errors are treated as a miss; `put` errors are logged without the key's value and ignored |
| `FileGeocodeCache` | `cache/file.ts` | harness, refresh command | Reads `tests/fixtures/geocode_cache.json` once; harness opens it read-only (`put` throws); refresh writes it |
| `MemoryGeocodeCache` | `cache/memory.ts` | unit tests, local dev without Upstash env | `Map` |

The Upstash store is shared with later features (page scans, household readings). This feature only defines the `geo:v1:` namespace.

#### 3.4 Disambiguation (Requirement 12)

- ZIP filter: if the request has a ZIP and at least one match has the same first 5 digits, drop matches with a different ZIP. If none matches, keep all and set `zipMissed` (12.8).
- ED set of a match = set of ED IDs of `search(point)` before the top-4 cut. If that is empty, the ED set is `nearby(point)` IDs, so that two empty-search matches in different neighbourhoods still differ.
- `needs_disambiguation` when `zipMissed`, or ED sets differ. (**[Amended 25 Nov 2026 (zero-choice lookup)]** superseded: this now enters `placeDecision`, 3.11.)
  - `matches`: `{id, matched, zip, lat, lon}` sorted by `(zip, matched, lat)`, first 10, `match_total` = all qualifying.
  - `id = "m_" + sha1(matched + "|" + lat6 + "|" + lon6).slice(0, 10)`: stable across calls, unique within a response (collision fallback appends `-2`, `-3`).
  - Candidates: the union of all matches' found Candidates (an ED keeps its best-ranked entry), ranked by 13.5. `candidate_total` is the size of the whole union (plus 1 when a one-ED union is padded). Confidence is `medium` or `low` only. The cut to 4 is done by `selectCandidates` in two steps, so that one neighbourhood with several `exact` districts cannot push out every district of another neighbourhood (bos25 "110 Warren St": three matches, and the true district is the only one of the 02135 match, an `approximate` Outline):
    1. Take the best-ranked Candidate (`list[0]`) of each match, an ED counted once if several matches share it. Sort by 13.5 and keep at most 4.
    2. Fill the free slots from the rest of the union in 13.5 order.
    3. Return the picked Candidates in 13.5 order.
    A union of exactly one ED is padded with the nearest other Outline per 15.6; a union of zero stays empty.
  - `side_point: null`, `tie_break: "none"`.
- Same ED set for all: `chooseResolved` takes the match with the smallest distance to any Outline of the set, ties by the 12.3 order.

**[Amended 25 Nov 2026 (zero-choice lookup)]** The UI no longer resolves anything: `needs_disambiguation` is retired. `disambiguation()` is replaced by `placeDecision()` (3.11), which reuses the ZIP filter, the ED sets, `chooseResolved` and the two-step `selectCandidates` above within one Place. The `matches` list is kept only as an internal value (sorted per 12.3) and is not serialized.

#### 3.5 Candidate search (Requirement 13)

Per city, `dataset.ts` holds a `Flatbush` index of the bounding boxes of non-null Outlines, each expanded by 60 m. Distances use a local equirectangular projection centred on the query point (metres), exactly like `tiger2.inside()`.

```
search(p):
  for o in index.search(bbox(p)):                       # unresolved outlines are not indexed (13.4)
    if pointInPolygon(p, o) or onBoundary(p, o):  cand(o, contains, 0)          13.1, 13.9
    else:
      d = distToBoundary(p, o)
      tol = o.quality == exact ? 20 : 60                                        13.2, 13.3
      if d <= tol: cand(o, within_tolerance, d)
  sort by (exact<approximate, contains<within_tolerance, distance, ed string)   13.5

nearby(p):   # only when search(p) is empty
  outlines with distToBoundary(p, o) <= 400 m, Basis nearby, Confidence low,
  sorted by (distance, ed); candidate_total = count                              13.7
```

The returned list is the full found list; the top-4 cut happens in `shape` after the tie-break (14.2 applies before the cut), and `candidate_total` is the full count (13.6).

#### 3.6 Side-point tie-break (Requirement 14)

```
sidePointTieBreak(found, m):            # found = contains/within_tolerance candidates, ranked by 13.5
  sp = m.side_point
  if sp is null:  return {found, tie_break: none, choice: null}                               14.5

  # 14.2: boundary-street tie
  if len(found) >= 2:
     hits = [c for c in found if containsOrOn(c.outline, sp)]
     if len(hits) == 1:
        h = hits[0]
        ranked = [h] + [c for c in found if c is not h]        # others keep 13.5 order
        choice = (h.quality == exact and haversine(sp, m.point) <= 150) ? h : null           14.3, 14.8
        return {found: ranked, tie_break: side_point, choice}
     return {found, tie_break: none, choice: null}                                            14.5

  # 14.4: point clearly in A, side point clearly in a different B
  if len(found) == 1 and found[0].basis == contains:
     A = found[0]
     if no other non-unresolved outline within tolerance of m.point:        # true when len(found)==1
        Bs = [o for o in nonUnresolved(city) if o != A and containsOrOn(o, sp)]
        if not containsOrOn(A, sp) and len(Bs) == 1:
           B = cand(Bs[0], nearby, low, distToBoundary(m.point, Bs[0]))
           return {found: [A, B], tie_break: side_point_conflict, choice: null, forceCandidates: true}
  return {found, tie_break: none, choice: null}                                               14.5
```

Notes:

- The side-point test uses the Outline geometry with zero tolerance (inside or on the boundary).
- Side-point lookups for 14.4 use the same Flatbush index (query the side point's bbox).
- The tie-break only reorders `found` (14.2) or appends one Candidate (14.4). It never removes a Candidate before the top-4 cut. This is what Property 18 checks.
- With `tie_break` `none`, `found` is returned unchanged, so the response equals the response for an entry whose matches have `side_point: null` (14.6 no-op).
- `side_point` in the response (14.7): `{lat, lon, tiger_side, tiger_line_id}` rounded to 6 dp when Status is not `multi_place` (**[Amended 25 Nov 2026 (zero-choice lookup)]**; each Place carries its own) and the resolved match has one; otherwise `null`.

#### 3.7 Status and confidence (Requirement 15)

```
decide(found, tb, cityOutlines):
  confidentCand =
      tb.choice                                                     # 14.3 side-point choice
   ?? (len(found)==1 and found[0].quality==exact and found[0].basis==contains
       and tb.tie_break != side_point_conflict
       and no other outline (any flag, non-null geometry) within tolerance of p) ? found[0] : null
  if confidentCand and not tb.forceCandidates:
       return {status: confident, candidates: [confidentCand with high], candidate_total: len(found)}   15.1, 15.2, 15.8
  for c in found:
       c.confidence = (c.quality==exact and c.basis in {contains, within_tolerance}) ? medium : low     15.3, 15.4
  if len(found) == 1:
       other = nearest other non-unresolved outline of the city by distToBoundary(p)
       if other: found.append(cand(other, nearby, low)); candidate_total += 1                         15.6
       else: return {status: candidates, candidates: found}   # single, no invention                    15.9
  return {status: candidates, candidates: top4(found)}                                                  15.5
```

`candidate_total` for a `confident` response is the number found by the search (13.6 counts before truncation); the page finder uses only `candidates`.

#### 3.8 Vanished addresses (Requirement 16)

Applies when the city is Manhattan, the street's key has `dir ∈ {e, w}`, `core` matches `^\d+(st|nd|rd|th)$` and `type ∈ {"", st}`, and the geocoder answered successfully with no matches after flip rejection. Implemented in `blockRule.ts` (`blockRuleResult`) and `resolve.ts` (`noMatchPath`).

```
noMatchPath(v, cov, ds, br):
  vanished = cov.city == manhattan and isNumberedStreet(key)
  if vanished and br:
     rule = br.lookup(key.dir, streetNumber(key), houseNumber(v))    # null when no covering entry or intersection
     if rule:
        seg = [br.intersections[street|avenueA], br.intersections[street|avenueB]]
        sel  = outlines (non-unresolved) whose boundary meets seg     # touching counts (within 1 m)
        sel += unresolved districts U where U.sides names key's street AND                       # [Amended in task 13.2]
               U has a house_number_range on that street admitting hn
        if sel:
           order: range admits hn  <  no range on this street  <  range excludes hn ('range_conflict')   16.4
                  (unresolved members are always in the first group); ED order inside each group
           all Basis block_rule; distance 0 for an Outline, null for an unresolved district
           if len(sel)==1 and sel[0].quality==exact and no range_conflict:
               return confident (high), address_exists_today=false, map_position=seg                    16.5
           confidence = range_conflict ? low : medium; return candidates (first 4, candidate_total=len(sel))   16.6
  sp = streetPositionSearch(key, hn, city, v.place)                    # Requirement 25 (3.12) [Amended 25 Nov 2026]
  if sp has candidates: return sp (or multi_place across clusters, 23.10)
  fb = streetNameFallback(key, city)                                   # Requirement 17 (task 13.4)
  ... address_exists_today=false, message per 16.7 when vanished (16.8)
```

House_Number_Range on the same street = range whose `street` normalizes to the requested key: equal direction and core name, and equal street type or no type on one side (the 1950 Side names carry no type: `W. 103rd`). Admits = `low ≤ hn ≤ high`. The house number is the digits of the number as written (`118A` → 118).

Why `unresolved` districts are selected by range (amended in task 13.2): an `unresolved` Feature has no geometry, so it can never meet the segment. `man10` (118 W 103rd St) is in ED 31-1102, an `unresolved` outline (`direction_flip`) that carries the NARA range W 103rd 114-138. The standard house-number-to-avenue-block rule gives the block; the NARA range then places the district on it. An `unresolved` district is selected only when its range admits the number and its Sides name the street, never by street name alone. It is never `confident` by itself (the single-`exact` rule below), and with an `exact` Outline next to it the result is `candidates`.

`map_position` for vanished: `{kind: "segment", a: [lat, lon], b: [lat, lon]}` (18.2). `side_point` is null and `tie_break` is `none`. The message is the vanished prefix followed by the status message (3.10). Candidate order is kept as 16.4 fixes it (18.5): the response is sorted by Confidence only, because distance is 0 or null by construction.

Requirement 16.5 allows `confident` for a vanished address. It is the one confident path not covered by 15.1; the design treats 16.5 as the more specific rule. The harness counts any confident-wrong answer as a failure (21.4), so a wrong block rule shows up immediately.

The agreement report (16.9) is `blockAgreement()`: for each Manhattan fixture whose geocode survives the flip filter, on a numbered E/W street, the rule's block segment contains the geocoded point when the point projects inside the segment and lies within 60 m of it. A fixture with no rule entry or intersection is `excluded`. The report is printed and written to the results file; it never changes the verdict.

#### 3.9 Street-name fallback (Requirement 17)

At dataset load, every Feature's `sides` are normalized and indexed `Map<StreetKeyString, ed[]>` per city (unresolved Features included, 17.6). Lookup by exact key equality (direction, core, type).

| Selected | Result |
|---|---|
| 0 | `not_placed`, 26.2 or 26.3 text (3.13) **[Amended 25 Nov 2026 (zero-choice lookup)]** |
| 1 | `candidates`: the district + nearest other outline (15.6 rule, measured from the district's outline centroid; for an unresolved district, the lowest other ED ID that names a crossing side — else the lowest ED ID in the city). All `low` |
| 2–4 | `candidates`, ascending ED ID, all `low`, `street_name` basis |
| > 4 | **[Amended 25 Nov 2026 (zero-choice lookup)]** `candidates`: 4 districts, range-admits first, then no-range, each group by `compareEd`; range-excludes dropped; `candidate_total` = selection size. All range-excludes → `not_placed` 26.3. The old "matches too many 1950 districts" text is retired |

Distances are `null` for these Candidates (no query point). `address_exists_today: false`.

**[Amended in task 13.4]** Key equality means equal direction and core, and equal type or no type on either side (`sameStreet`, as in 3.8): the 1950 Side names mostly carry no type, so strict type equality would never match `W 103rd St` or `Cambridge St`. The index is read through a per-city parsed copy of its keys. The padding Candidate of the 1-district row has Basis `nearby` (it does not name the street). ED order is `compareEd` (numeric: 15-9 before 15-10). The response is built by `shapeStreetFallback`: the 16.7 vanished text first when the address is a Vanished_Address (Manhattan numbered E/W street), then the status message, then for `not_placed` the 17.2 or 17.3 reason.

#### 3.10 Response shaping (Requirement 18)

- Final order (18.5): stable sort by Confidence (`high`, `medium`, `low`), then distance ascending with null last. Exception: when `tie_break` is `side_point` or `side_point_conflict`, the first Candidate stays first and the rest are sorted (14.2 and 14.4 are more specific than 18.5). Stability keeps the 16.4 and 17.4 orders among equal keys.
- Geometry: Candidates with an Outline carry `geometry` (GeoJSON Polygon). `simplify()` runs Douglas-Peucker in local metres with tolerance 1 m, doubling up to 32 m while the ring has more than 200 vertices; a result that is self-intersecting or has fewer than 4 positions is discarded in favour of the previous tolerance. Outlines are mostly 4 to 30 corners, so a 4-Candidate response is far below 51,200 bytes; `shape` asserts the byte size and drops to the next tolerance if needed.
- **[Amended in task 13.6]** The byte check runs on every shaped response with Candidates. When it fails, every ring moves to the next tolerance (2, 4 ... 32 m). If the response is still over 51,200 bytes at 32 m, `shape` throws `ResponseTooLargeError` (neither 18.3 nor this section defines another outcome; no committed outline comes close, the largest ring has 12 positions). Only the outer ring is shipped. The 16.4 and 17.4 orders are kept by `shapeVanished` and `shapeStreetFallback` sorting by Confidence only.
- `unresolved` Candidates (street-name fallback only) have `geometry: null`, `distance_m: null`, and keep `ed` and `sides` (18.6).
- `map_position`: `{kind: "point", lat, lon}` for the resolved match; `{kind: "segment", ...}` for vanished; `null` otherwise (18.2).
- No person data exists in any input, and the response type has no field for it. The serializer writes only the fields of `ResolveResponse` in a fixed key order (determinism, 13.8).

Messages (fixed strings, no district names in `not_placed`):

| Status / case | `message` |
|---|---|
| `confident` | "Found the 1950 district for this address." |
| `candidates` | "This address could be in one of these 1950 districts. We'll check the census pages of each." |
| `multi_place` **[Amended 25 Nov 2026 (zero-choice lookup)]** | "This street name exists in more than one neighbourhood. We'll check the census pages of each in turn." (+ " The ZIP you gave matched none of them." when 12.8) |
| `not_placed` **[Amended 25 Nov 2026 (zero-choice lookup)]** | One of the three fixed texts of 3.13 (26.2, 26.3, 26.4) |
| erased, street position **[Amended 25 Nov 2026 (zero-choice lookup)]** | "This address no longer exists. These are the 1950 districts its street ran through near this house number. We'll check the census pages of each." |
| `not_covered` | "This address isn't covered yet. We cover Manhattan and Boston." |
| `invalid_request` | "Invalid request: " + failing field names, e.g. "address, zip" |
| `geocoder_unavailable` | "The address service could not be reached. Please try again." |
| vanished prefix | "This address no longer exists. The 1950 district is inferred from its block position." |

#### 3.11 Place decision and `multi_place` (Requirements 22.10, 23)

**[Added 25 Nov 2026 (zero-choice lookup)]** Owner's rule: the visitor types an address and gets one lookup. No outcome asks for a choice. `needs_disambiguation` is retired from the `Status` type, the route and every caller (23.6); the experience spec owns removing its UI and fixture scenario.

```
placeOf(m, key, city):                       # 23.3
  c = nearest Street_Cluster of key to m.point (Flatbush over cluster bboxes)
  return c and dist(m.point, c) <= 150 m ? c.place : zipPlace(city, m.zip)   # "<city>:zip:<ZIP>", Place_Table label

keepPlace(ms, placeId):                      # 23.1, 23.2
  if placeId not in streetPlaces[city][street]: return ms           # stale or unknown: resolve as typed
  return [m for m in ms if placeOf(m).id == placeId]                # may be empty -> erased path on that cluster

placeDecision(ms, sets, v):                  # ms already flip-filtered (11.2, 23.9) and ZIP-filtered (12.6); zipMissed keeps all (23.8)
  groups = groupBy(ms, placeOf)              # each group remembers firstIndex = geocoder order of its first match
  hint = normalizeCity(geocoderCity(v.city))
  if any(g.label normalized == hint): groups = those                # 23.3.1, e.g. "Dorchester"
  if len(groups) == 1 or allEqual(edSets(groups)):                  # 23.3.2 / 12.7
       m = chooseResolved(ms of groups); return singlePlace(m, place = placeOf(m))   # today's path + `place`
  groups.sort(by (firstIndex, place_id))                            # Scan_Order, 23.4
  listed = groups[:3]; place_total = len(groups)
  for g in listed: g.result = resolveWithin(g)                      # 12.5/12.7 within g, then 13–15; confident -> place_status confident
  top = []
  for g in listed: c = first of g.result.candidates not in top; if c: top.append(c, place=g)      # step 1
  for g in listed: for c in g.result.candidates: if len(top) < 6 and c not in top: top.append(c, place=g)   # step 2
  places = [g for g in listed if any(t.place == g for t in top)]    # a Place with nothing new is dropped (23.5)
  confidence: high -> medium; others unchanged (15.2, 15.3)
  return multi_place(top, places, place_total)
```

Design points:

- **Why these signals, in this order.** The ZIP the visitor typed already filters matches (12.6). A typed neighbourhood name is the next strongest hint, and the Coverage_Table already accepts every Boston neighbourhood as a city alias, so `Washington St, Dorchester` costs nothing extra. When the geocoder gives several neighbourhoods and nothing in the request picks one, the resolver does not guess: it hands all of them to the page finder, which reads house numbers on the pages. The handwritten page decides, as for `candidates`.
- **Scan_Order.** The Census_Geocoder's own result order is the only ranking signal it returns, and it is deterministic for a cached response. Place_ID breaks ties. No population or "main street" heuristic is used, because no committed data supports one.
- **Bounds.** At most 3 Places and 6 top-level EDs. The committed `page_index.json` has a median of 24 pages per Boston ED (p75 30) and 33 per Manhattan ED (p75 41). Six Boston EDs at the median is 144 pages, inside the 150-page lookup cap proposed in the page-reader spec. Step 1 puts each Place's best ED in the first 3 slots (about 72 Boston pages), so a later Place is reached before the cap even when earlier EDs are large. Three Places covers every multi-match fixture today (bos25 `110 Warren St` has 3 matches, and its true district is the only Candidate of its 02135 match).
- **Hits are unchanged.** The page finder and the harness read the top-level `candidates` (20.3, 27.3). The two-step selection keeps the 12.5 guarantee that one neighbourhood cannot push out every district of another, so bos25 stays a hit.
- **The erased variant (23.10)** runs `streetPositionSearch` per cluster and orders Places by (bracketed before clamped, Place_ID), then applies the same step 1/step 2 selection.
- **`place` on single answers (22.10).** `confident` and `candidates` responses carry `place: {place_id, label}` of the Place used, so the result page can say "Washington St · Dorchester" without a second lookup.

#### 3.12 Position estimate and street-position search (Requirements 24, 25)

**[Added 25 Nov 2026 (zero-choice lookup)]**

```
estimate(cluster, h):                                        # 24.3–24.6; h = digits of the house number
  A = cluster.anchors (sorted by n)
  if A empty: return null
  a = last anchor with n <= h ; b = first anchor with n >= h
  if a and b: t = (b.n == a.n) ? 0 : (h - a.n) / (b.n - a.n)
              return {point: lerp(a.pt, b.pt, t), kind: bracketed}       # straight segment, local metres
  return {point: (a ?? b).pt, kind: clamped}

streetPositionSearch(key, h, city, placeId?):
  for cluster in clusters(key, city) (only placeId's cluster when given):
     P = estimate(cluster, h); if null: continue
     for W in [300, 600]:                                     # 25.3
        street = cluster polyline clipped to the disc of radius W around P
        sel = { o non-unresolved : dist(P, o) <= W and
                (meets(o, street, tol(o)) or o.sides has key) }            # 25.1, tol = 20 m exact / 60 m approximate
        sel += { u unresolved : u.sides has key and u.range(key) admits h }   # 25.2
        if sel: break
     cand(o): basis street_position, distance 0 if P in o else round(dist(P, o)), null for unresolved   # 25.4
     order (distance asc, null last, ed asc); keep 4; candidate_total = len(sel)                       # 25.4, 25.5
     confidence = (exact and distance == 0 and P.kind == bracketed) ? medium : low; range_conflict note # 25.6
  one cluster with results -> candidates (pad 1 per 15.6 from P), map_position {kind: estimate}        # 25.7
  several -> 23.10
```

Why these numbers:

- **300 m window.** A Manhattan crosstown block between avenues is about 180 to 280 m long (Columbus to Amsterdam is about 250 m), and an interpolation across a missing avenue anchor can be off by up to half a block. 300 m covers the estimated block and the districts on both sides of the street. Boston blocks are shorter. The 600 m retry covers `clamped` estimates at the ends of a street whose surviving geometry stops short of the old house numbers.
- **At most 4 Candidates.** Same cap as `candidates` (15.5, 18.5). Four Manhattan EDs at the median of 33 pages are 132 pages, inside the proposed 150-page cap; five would be 165, already over it at the median. Ordering by distance puts the most likely EDs first, so a cap cut-off drops the least likely one.
- **"Meets the street" or "names the street".** A vanished street segment may have no TIGER geometry left. A district whose 1950 `sides` name the street and that lies within the window qualifies even when no polyline remains there. Every returned district is therefore either on the street's surviving geometry within the window or names the street, and lies within the window (25.11).
- **Parity is ignored** (24.6): the two sides of a street are 20 to 30 m apart, far below the window.
- **Anchor numbering.** TIGER ranges are 2024 numbers. Manhattan's numbering scheme has not changed since 1950, and the Block_Rule and Split_Point anchors are 1950 data, which win ties (24.2).

The 16.x block rule still runs first for Manhattan numbered streets. `200 W 63rd St` reaches 3.12 because `w 63rd st|amsterdam ave` is not in the Block_Rule `intersections` (16.8). The search then returns the districts around the old Amsterdam Ave crossing instead of the retired "too many districts" text.

#### 3.13 The remaining `not_placed` cases (Requirement 26)

**[Added 25 Nov 2026 (zero-choice lookup)]**

| Case | Message | Requirement |
|---|---|---|
| Erased_Address whose key (after aliases) has no Street_Cluster and no district Side in the city | "We couldn't place this address. We found no street with this name in 1950 Manhattan." (or Boston) | 26.2 |
| Street known, but block rule, street-position search (600 m) and street-name fallback give nothing (for example every naming district's range excludes the number) | "We couldn't place this address. We found this street in 1950 Manhattan, but not this house number on it." (or Boston) | 26.3, 17.2, 17.3 |
| Geocoded point inside the city bbox with no Outline within 400 m | "We couldn't place this address on the 1950 district map." | 26.4, 13.11 |

Outside coverage stays `not_covered` (10.9, 10.11) and an unparseable address stays `invalid_request` (10.2). The old 17.3 text is retired. Each message is a fixed string with no district name (15.7).

### 4. Route handler

`app/src/app/api/resolve/route.ts`:

```ts
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;          // 19.6
export async function POST(req: Request): Promise<Response>
```

| Case | HTTP | Body |
|---|---|---|
| Any Resolve_Response with Status `confident`, `candidates`, `multi_place` **[Amended 25 Nov 2026 (zero-choice lookup)]**, `not_placed`, `not_covered` | 200 | `ResolveResponse` |
| Status `invalid_request` (including non-JSON body, body > 4 KB, wrong content type) | 400 | `ResolveResponse` with `invalid_request` |
| Status `geocoder_unavailable` | 503 | `ResolveResponse` |
| Dataset or Coverage_Table failure (19.10, 10.14, 9.10), or a response still over 51,200 bytes after simplification at 32 m (18.3), or any other unexpected error | 500 | `{"error": {"code": "dataset_unavailable" \| "coverage_unavailable" \| "response_too_large" \| "internal_error", "message": "..."}}`, fixed message, no Candidates |
| Method other than POST | 405 | `{"error": {"code": "method_not_allowed"}}` with `Allow: POST` |

The handler reads the Upstash env vars (`UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN`, else `KV_REST_API_URL`/`KV_REST_API_TOKEN`; the in-memory cache is used when neither pair is complete, and it is per function instance), builds `ResolverDeps` (including the Block_Rule loader, so the vanished-address path runs at runtime), calls `resolve`, and logs only the HTTP code, status, timing and error code (never the address value or credentials). The HTTP mapping, the 4 KB body limit (bytes, exactly 4,096 accepted) and the logging live in `lib/resolver/handler.ts`, which reads no environment variable; `route.ts` is the only file that does.

Bundling: `app/package.json` has `"prebuild": "node scripts/copy-data.mjs"` copying `data/outlines/manhattan.geojson`, `boston.geojson`, `data/ref/coverage.json` and `data/ref/manhattan_block_rule.json` into `app/data/`. `next.config.ts` sets `outputFileTracingIncludes: {"/api/resolve": ["./data/**"]}`. `dataset.ts` reads `path.join(process.cwd(), "data", ...)`; the harness passes an explicit data root (the repo's `data/`), so it always tests the committed files.

### 5. Evaluation_Harness (TypeScript)

Commands (from repo root):

```
npm --prefix app run eval:resolver                       # offline, free, < 60 s
npm --prefix app run eval:resolver -- --update-baseline  # explicit: rewrite baseline + fixture hashes
npm --prefix app run geocode:refresh                     # ONLY networked fixture command (64 Census requests)
```

`eval:resolver` = `tsx scripts/eval-resolver.ts`. TypeScript is chosen because the harness must run the real Runtime_Resolver; a Python harness would test a copy.

Run order:

1. **Network block:** before anything else, replace `globalThis.fetch`, `http.request`, `https.request` and `net.Socket.prototype.connect` with functions that record the current fixture id and throw `NetworkAttempt`. `deps.fetchGeocode` is bound to a thrower too. Any attempt fails the run naming the address (20.1).
2. **Fixture hash check:** SHA-256 of the bytes of both fixture files compared with `fixture_hashes` in the Baseline. Mismatch → print file, exit 1, no address run (20.9). Missing/unparseable Baseline → fail, "Baseline unavailable", never create one (21.6), unless `--update-baseline`.
3. **Dataset check:** load the Outline_Dataset from the repo; missing, wrong schema, or zero non-null outlines → exit 1, no address run (20.11).
4. **Run 64 addresses** sequentially. Each fixture `[id, state, city, truth, address, "City, ST"]` becomes `{address, city: <City from "City, ST">}`. Cache = `FileGeocodeCache` read-only. Per address: 10 s timeout via `Promise.race`; throw or timeout → `error` (20.10). For in-scope fixtures, the cache entry must exist with `kind: "geographies"`, else `not_cached` (20.2). For out-of-scope fixtures the cache entry is also required (20.2) even though the resolver returns `not_covered` before reading it.
5. **Score** with the pure function `score(results, baseline) -> Report` (property-tested):
   - per city: hits/total, confident count and confident hits, confident-wrong, `side_point` count, `side_point_conflict` count, `side_point`→`confident` count, hits with ≤ 4 Candidates, per-miss Reason_Code of the true ED (`no_outline` when absent) (20.4);
   - out-of-scope: each must be `not_covered` and not `confident` (20.5);
   - floors: Manhattan ≥ 15/17, Boston ≥ 7/18, Boston target 13/18 reported as met/not met (21.1–21.3);
   - confident-wrong → fail (21.4); baseline hit now miss → fail (21.5);
   - vanished section: `man10`, `man19` yes/no (21.8);
   - block-rule agreement (16.9): for Manhattan fixtures that geocode today on a numbered E/W street and have a rule, does the block segment contain the geocoded point (projection onto the segment within its ends and ≤ 60 m from it). Prints agree/evaluated, percent, disagreeing ids, excluded count.
   - city check (10.18): `cityStateCoverage(fixtures, table)`, an exported function in `app/scripts/eval-resolver.ts` (check name `city_state_coverage`, passing on all 64 fixtures), runs `coverageDecision({city: <"City, ST" value>, zip: null})` for all 64 fixtures with no geocoder or cache access; the 35 in-scope rows must give their Covered_City and the 29 out-of-scope rows none. Prints `city_state_coverage: 64/64` and the mismatching ids.
6. **Write** `tests/results/resolver_eval.json` (per-address rows + report) and `tests/results/resolver_eval_summary.txt`, replacing the previous run. Write failure → still print, exit 1 (20.6).
7. **Exit code:** 0 iff floors pass, no `not_cached`, no `error`, no out-of-scope failure, no confident-wrong, no baseline regression, no `cityStateCoverage` mismatch and the hash check passed. Otherwise 1, with one line per failed check and its fixture ids (20.8, 21.9). Exit 2 is reserved for harness crashes.
8. `--update-baseline` writes `tests/baselines/resolver_runtime.json` from this run, including fresh fixture hashes. It is the only way the Baseline or the hashes change (20.9, 21.7).

Summary table printed to stdout:

```
group          hits  total  confident  conf_hits  conf_wrong  side_point  sp_conflict  sp_confident  hits<=4
manhattan        16     17          6          6           0          9            1             5       16
boston           11     18          2          2           0          3            0             1       11
out_of_scope      -     29          0          -           -          -            -             -        -   (29/29 not_covered)
floors: manhattan 16>=15 PASS | boston 11>=7 PASS | boston target 13: NOT MET
```

(Numbers illustrative.)

**Geocode_Refresh_Command** (`app/scripts/refresh-geocode-cache.ts`): for each of the 64 fixtures, builds the request with the same `buildGeocodeUrl` used at runtime (city and state from the fixture's `"City, ST"`, no ZIP), makes one call (2 attempts × 10 s), and on success replaces that key's entry in `tests/fixtures/geocode_cache.json`. Failures keep the old entry, are listed, and make the exit code 1 (20.12–20.14). It waits 250 ms between requests. It is never called by `eval:resolver`, vitest or pytest.

**Kiro hook** (to be created in the tasks phase): a `PostFileSave` hook with matcher `^(pipeline/|app/src/lib/resolver/|data/(outlines|ref)/)` running `.venv/bin/pytest -q && npm --prefix app run test -- --run && npm --prefix app run eval:resolver`. All three are offline and free.

## Data Models

### Outline_Dataset: `data/outlines/manhattan.geojson`, `data/outlines/boston.geojson`

Top level:

```json
{
  "type": "FeatureCollection",
  "schema_version": 1,
  "city": "manhattan",
  "tiger_vintage": 2024,
  "builder_version": "outline-builder 1.0.0",
  "quality_counts": { "exact": 1890, "approximate": 380, "unresolved": 175 },
  "features": [ ... ]
}
```

Feature example (an `exact` Manhattan ED with split points):

```json
{
  "type": "Feature",
  "properties": {
    "ed": "31-533",
    "city": "manhattan",
    "quality": "exact",
    "reason": null,
    "sides": ["E. 7th", "1st Ave", "E. 6th", "2nd Ave"],
    "house_number_ranges": [],
    "notes": []
  },
  "geometry": {
    "type": "Polygon",
    "coordinates": [[[-73.986012, 40.727981], [-73.984171, 40.727207], [-73.984964, 40.726124],
                     [-73.986803, 40.726898], [-73.986012, 40.727981]]]
  }
}
```

An `approximate` and an `unresolved` Feature:

```json
{ "type": "Feature",
  "properties": { "ed": "15-12", "city": "boston", "quality": "approximate",
    "reason": "city_limits_unresolved",
    "sides": ["City limits", "Saratoga", "Bennington", "Walley"],
    "house_number_ranges": [], "notes": ["side 'City limits': no single cousub boundary matched"] },
  "geometry": { "type": "Polygon", "coordinates": [[[-70.998812, 42.386731], "..."]] } }

{ "type": "Feature",
  "properties": { "ed": "15-1201", "city": "boston", "quality": "unresolved",
    "reason": "institution_only", "sides": [], "house_number_ranges": [], "notes": [] },
  "geometry": null }
```

`house_number_ranges` entry: `{"street": "W. 103rd", "low": 114, "high": 138}`.

Rules:

| Rule | Value |
|---|---|
| Positions | `[lon, lat]`, WGS84 decimal degrees, rounded to 6 dp before validation (9.6) |
| Ring | One outer ring, closed (first == last), ≥ 4 positions, counter-clockwise (RFC 7946) |
| Geometry | `Polygon` iff quality `exact` or `approximate`; `null` iff `unresolved` |
| `reason` | `null` iff `exact`; else exactly one Reason_Code (8.7) |
| Order | Features sorted by `(int(prefix), int(number), rest by code point)` of `ed` (9.6) |
| Serialization | `json.dumps(obj, ensure_ascii=False, separators=(",", ":"), sort_keys=False)` with one Feature per line, UTF-8, LF, trailing newline. Key order is fixed by construction. No timestamps |
| Size | ≤ 5,000,000 bytes per file (9.7). Estimate: ~3,750 Features × ~600 bytes ≈ 1.5 MB per city |
| Schema version | Runtime supports `[1]`; any other or missing → error naming file and version (9.10) |

### Build report: `data/outlines/build_report.json`

```json
{
  "schema_version": 1,
  "builder_version": "outline-builder 1.0.0",
  "cities": {
    "manhattan": {
      "expected_eds": 2445, "actual_eds": 2445,
      "quality": { "exact": 1890, "approximate": 380, "unresolved": 175 },
      "reasons": { "no_boundary_text": 147, "institution_only": 1, "street_not_found": 20, "...": 0 },
      "street_misses": [ { "name": "Ninth Ave", "ed_count": 4 }, { "name": "Avenue A", "ed_count": 2 } ]
    },
    "boston": { "...": "same shape" }
  },
  "boston_fixture_check": { "count": 11, "of": 18, "not_counted": ["bos23", "bos31"] }
}
```

All 17 Reason_Codes appear in each `reasons` map (0 when none). No timestamps or paths (9.4).

### Alias_Table: `data/ref/aliases.json`

```json
{
  "schema_version": 1,
  "cities": {
    "manhattan": [
      { "old": "4th Ave", "new": "Park Ave S", "source": "Renamed Park Avenue South in 1959 (NYC street naming records)" },
      { "old": "6th Ave", "new": "Avenue of the Americas", "source": "Officially renamed 1945; TIGER uses the new name" },
      { "old": "Central Park West", "new": "8th Ave", "source": "Same avenue; TIGER alt names vary" }
    ],
    "boston": [
      { "old": "Colon St", "vanished": true, "source": "Cleared for West End urban renewal, 1958-60" },
      { "old": "S. Crescent Circle", "vanished": true, "source": "No longer in TIGER; see resolver findings" }
    ]
  }
}
```

- `old` and `new` are street names; the builder normalizes them to Street_Keys at load, and an entry whose `old` (or `new`) is INVALID under the normalizer is a validation error (5.6).
- Exactly one of `new` or `"vanished": true`. `source` is 1 to 500 characters.
- Errors name the file, the city and the `old` key.

### Coverage_Table: `data/ref/coverage.json`

```json
{
  "schema_version": 1,
  "cities": {
    "manhattan": {
      "state": "NY",
      "aliases": ["Manhattan", "New York", "New York City", "NYC", "NY"],
      "zips": [[10001, 10282]]
    },
    "boston": {
      "state": "MA",
      "aliases": ["Boston", "Allston", "Brighton", "Charlestown", "Dorchester", "East Boston", "Hyde Park",
                  "Jamaica Plain", "Mattapan", "Roslindale", "Roxbury", "South Boston", "West Roxbury",
                  "Back Bay", "Beacon Hill", "South End", "North End", "West End", "Mission Hill", "Fenway"],
      "zips": [[2108, 2137], 2163, 2199, 2203, 2210, 2215]
    }
  }
}
```

ZIP entries are integers (single) or `[low, high]` inclusive. The request ZIP's first 5 digits are parsed as an integer for comparison, so `02108` → 2108. Alias comparison key: trim, lowercase, delete `[^\p{L}\p{N}\s]`, collapse whitespace (10.4). `N.Y.C.` → `nyc`. A final Trailing_State (`,\s*([A-Za-z]\.?){2}\s*$`) is removed first and validated against the `state` member of the matched city (3.1.1, 10.15 to 10.17); the table format itself does not change, except for the optional `geocoder_names` object of a Covered_City (10.19: `{"Manhattan": "New York"}`), whose keys must be aliases of that city.

### Block_Rule: `data/ref/manhattan_block_rule.json`

```json
{
  "schema_version": 1,
  "source": "Standard Manhattan cross-street numbering (Fifth Ave divides E/W; west side above 59th St counts from Central Park West)",
  "rules": [
    { "side": "E", "streets": [14, 220], "blocks": [
      { "from": 1,   "to": 49,  "avenues": ["5th Ave", "Madison Ave"] },
      { "from": 50,  "to": 99,  "avenues": ["Madison Ave", "Park Ave"] },
      { "from": 100, "to": 149, "avenues": ["Park Ave", "Lexington Ave"] },
      { "from": 150, "to": 199, "avenues": ["Lexington Ave", "3rd Ave"] },
      { "from": 200, "to": 299, "avenues": ["3rd Ave", "2nd Ave"] },
      { "from": 300, "to": 399, "avenues": ["2nd Ave", "1st Ave"] },
      { "from": 400, "to": 499, "avenues": ["1st Ave", "York Ave"] } ] },
    { "side": "W", "streets": [14, 59], "blocks": [
      { "from": 1,   "to": 99,  "avenues": ["5th Ave", "6th Ave"] },
      { "from": 100, "to": 199, "avenues": ["6th Ave", "7th Ave"] },
      { "from": 200, "to": 299, "avenues": ["7th Ave", "8th Ave"] },
      { "from": 300, "to": 399, "avenues": ["8th Ave", "9th Ave"] },
      { "from": 400, "to": 499, "avenues": ["9th Ave", "10th Ave"] },
      { "from": 500, "to": 599, "avenues": ["10th Ave", "11th Ave"] },
      { "from": 600, "to": 699, "avenues": ["11th Ave", "12th Ave"] } ] },
    { "side": "W", "streets": [60, 110], "blocks": [
      { "from": 1,   "to": 99,  "avenues": ["Central Park W", "Columbus Ave"] },
      { "from": 100, "to": 199, "avenues": ["Columbus Ave", "Amsterdam Ave"] },
      { "from": 200, "to": 299, "avenues": ["Amsterdam Ave", "West End Ave"] },
      { "from": 300, "to": 399, "avenues": ["West End Ave", "Riverside Dr"] } ] },
    { "side": "W", "streets": [111, 155], "blocks": [
      { "from": 1,   "to": 99,  "avenues": ["5th Ave", "Malcolm X Blvd"] },
      { "from": 100, "to": 199, "avenues": ["Malcolm X Blvd", "Adam Clayton Powell Jr Blvd"] },
      { "from": 200, "to": 299, "avenues": ["Adam Clayton Powell Jr Blvd", "Frederick Douglass Blvd"] } ] }
  ],
  "intersections": {
    "w 103rd st|columbus ave": [40.797791, -73.964519],
    "w 103rd st|amsterdam ave": [40.798941, -73.967232]
  }
}
```

- `rules` are hand-written; each block is used only when the street number is in `streets` (inclusive) and the house number in `[from, to]`.
- `intersections` keys are `format(streetKey) + "|" + format(avenueKey)`; generated by `pipeline/block_rule.py`. Missing intersection → the rule does not apply (falls through to 17, per 16.8).
- Street-number ranges below 14th St (irregular grid) and Washington Heights are left out on purpose. The harness agreement report (16.9) shows whether the shipped rules are right on today's geocodable fixtures.

### Corner_Cache: `data/ref/corner_cache.json`

```json
{
  "schema_version": 1,
  "entries": {
    "160 E. 103RD, NEW YORK, NY": { "status": "matched", "lat": 40.790412, "lon": -73.947388,
                                    "matched": "160 E 103RD ST, NEW YORK, NY, 10029" },
    "118 W. 103RD, NEW YORK, NY": { "status": "direction_flip", "matched": "118 E 103RD ST, NEW YORK, NY, 10029" },
    "62 E. 7TH, NEW YORK, NY":    { "status": "no_match" },
    "45A W. 9TH, NEW YORK, NY":   { "status": "failed", "error": "timeout after 3 retries" }
  }
}
```

Migration (`pipeline/migrate_corner_cache.py`, offline): for each old entry `addr → [{lat, lon, matched, pre}]`, compute the key, take the requested direction from the address, and write `matched` (first non-flip match), `direction_flip` (all matches flipped) or `no_match` (empty list). The 35 fixture addresses among the old entries are not corners; they are migrated too (harmless) and the old file is then replaced by the refresh command's output.

A `failed` entry counts as present (4.6). `--geocode --retry-failed` re-queries only `failed` entries.

### Place_Table, Street_Place_Index, Street_Line_Index

**[Added 25 Nov 2026 (zero-choice lookup)]**

`data/ref/place_table.json` (hand-made, committed; Boston labels use the Coverage_Table alias spelling so a typed neighbourhood compares equal):

```json
{ "schema_version": 1,
  "cities": {
    "boston":    { "02124": "Dorchester", "02135": "Brighton", "02130": "Jamaica Plain", "02129": "Charlestown", "...": "..." },
    "manhattan": { "10023": "Upper West Side", "10027": "Harlem", "...": "..." } } }
```

`data/ref/street_places.json` (generated; client-safe):

```json
{ "schema_version": 1,
  "cities": { "boston": {
    "Washington St": [
      { "place_id": "boston:|washington|st:1", "label": "Brighton",   "zips": ["02135"] },
      { "place_id": "boston:|washington|st:2", "label": "Dorchester", "zips": ["02121", "02122", "02124"] } ] } } }
```

`data/ref/street_lines.json` (generated; server only):

```json
{ "schema_version": 1,
  "clusters": { "manhattan:w|63rd|st:1": {
    "line": [[[40.771, -73.981], [40.772, -73.984]]],
    "anchors": [ { "n": 1, "pt": [40.7712, -73.9812], "src": "block_rule" },
                 { "n": 100, "pt": [40.7722, -73.9834], "src": "block_rule" },
                 { "n": 300, "pt": [40.7740, -73.9878], "src": "block_rule" } ] } } }
```

The street key string is `<dir>|<core>|<type>` as in the street-name index. `dataset.ts` loads the two generated files with the outlines (once per instance, 19.3); a schema error is a `DatasetError` (19.10).

### Geocode_Cache: `tests/fixtures/geocode_cache.json`

```json
{
  "schema_version": 2,
  "entries": {
    "74 E 7TH ST|NEW YORK|NY|": {
      "kind": "geographies", "v": 1,
      "request": { "street": "74 E 7th St", "city": "New York", "state": "NY", "zip": null },
      "matches": [ {
        "matched": "74 E 7TH ST, NEW YORK, NY, 10003", "zip": "10003", "pre": "e",
        "lat": 40.727296, "lon": -73.986638,
        "side_point": { "lat": 40.727511, "lon": -73.986102 },
        "tiger_side": "L", "tiger_line_id": "59659432", "block_geoid": "360610038001002"
      } ]
    },
    "118 W 103RD ST|NEW YORK|NY|": {
      "kind": "geographies", "v": 1,
      "request": { "street": "118 W 103rd St", "city": "New York", "state": "NY", "zip": null },
      "matches": [ { "matched": "118 E 103RD ST, NEW YORK, NY, 10029", "zip": "10029", "pre": "e",
                     "lat": 40.790, "lon": -73.946, "side_point": null,
                     "tiger_side": "R", "tiger_line_id": "59650001", "block_geoid": null } ]
    }
  }
}
```

The same entry shape is stored in Upstash under `geo:v1:<key>`. Keys are sorted when the file is written.

### Street-name golden file: `tests/fixtures/street_keys_golden.json`

```json
{
  "schema_version": 1,
  "types": { "st": "st", "street": "st", "ave": "ave", "avenue": "ave", "av": "ave", "...": "..." },
  "entries": [
    { "in": "W. 103rd",              "key": ["w", "103rd", ""] },
    { "in": "E 103rd St",            "key": ["e", "103rd", "st"] },
    { "in": "east 103rd street",     "key": ["e", "103rd", "st"] },
    { "in": "S Huntington Ave",      "key": ["s", "huntington", "ave"] },
    { "in": "Huntington Ave S",      "key": ["s", "huntington", "ave"] },
    { "in": "Huntington Avenue",     "key": ["", "huntington", "ave"] },
    { "in": "N.E. Main St",          "key": ["ne", "main", "st"] },
    { "in": "Saint Nicholas Ave",    "key": ["", "st nicholas", "ave"] },
    { "in": "St. Nicholas Av.",      "key": ["", "st nicholas", "ave"] },
    { "in": "West St",               "key": ["", "west", "st"] },
    { "in": "Avenue of the Americas","key": ["", "avenue of the americas", ""] },
    { "in": "",                      "key": null },
    { "in": "...",                   "key": null }
  ]
}
```

At least 40 entries: ≥ 8 direction-only pairs (`E/W 7th`, `N/S Huntington`, leading vs trailing, with vs without direction), ≥ 8 `St`/`Saint`/abbreviation cases, ≥ 4 invalid inputs (empty, punctuation only, 201 characters, whitespace only). `null` means the invalid result. Both pytest and vitest load it.

### Baseline: `tests/baselines/resolver_runtime.json`

```json
{
  "schema_version": 1,
  "fixture_hashes": {
    "tests/fixtures/resolver_addresses_nyc_boston.json": "sha256:3f1c...",
    "tests/fixtures/resolver_addresses_round1.json": "sha256:9a07..."
  },
  "results": {
    "man00": { "hit": true, "status": "candidates", "candidates": ["31-533", "31-532"], "tie_break": "none" },
    "man10": { "hit": true, "status": "candidates", "candidates": ["31-1102", "31-1101"], "tie_break": "none" },
    "chi00": { "hit": null, "status": "not_covered", "candidates": [], "tie_break": "none" }
  },
  "counts": { "manhattan": { "hits": 15, "total": 17 }, "boston": { "hits": 7, "total": 18 } }
}
```

The first Baseline is created by one explicit `--update-baseline` run once the floors pass. The old `resolver_tiger_nyc_boston.json` stays as the prototype's record.

### TypeScript types (`app/src/lib/resolver/types.ts`)

```ts
// [Amended 25 Nov 2026 (zero-choice lookup)] needs_disambiguation retired, multi_place added; street_position basis; place fields
export type Status = "confident" | "candidates" | "multi_place" | "not_placed"
                   | "not_covered" | "invalid_request" | "geocoder_unavailable";
export type QualityFlag = "exact" | "approximate" | "unresolved";
export type Basis = "contains" | "within_tolerance" | "nearby" | "block_rule" | "street_name" | "street_position";
export type Confidence = "high" | "medium" | "low";
export type TieBreak = "side_point" | "side_point_conflict" | "none";
export type ReasonCode =
  | "no_boundary_text" | "institution_only" | "street_not_found" | "street_vanished"
  | "ambiguous_street" | "corner_not_found" | "corner_not_cached" | "city_limits_unresolved"
  | "non_street_boundary_unresolved" | "too_few_corners" | "invalid_geometry" | "no_streets_parsed"
  | "direction_flip" | "corner_no_intersection" | "corner_near_miss" | "corner_geocode_failed" | "corner_ambiguous";
export type CoveredCity = "manhattan" | "boston";

export interface ResolveRequest { address: string; city?: string; zip?: string; place?: string; } // place = Place_ID from a picked suggestion

export interface PlaceRef { place_id: string; label: string; }
export interface PlaceResult extends PlaceRef {
  zip: string; matched: string | null; lat: number | null; lon: number | null; // null for an Erased_Address Place
  place_status: "confident" | "candidates";
  candidates: string[];                // ED IDs, a subset of the top-level list, in this Place's order
  side_point: SidePoint | null; tie_break: TieBreak;
  position: "bracketed" | "clamped" | null; // Position_Estimate kind for erased Places
}

export interface Candidate {
  ed: string;
  quality: QualityFlag;
  reason: ReasonCode | null;           // null iff quality == exact
  basis: Basis;
  confidence: Confidence;
  distance_m: number | null;           // whole metres; 0 for contains; null for unresolved / no query point
  sides: string[];
  geometry: { type: "Polygon"; coordinates: [number, number][][] } | null;
  notes: ("range_conflict")[];
  place_id?: string;                   // multi_place only: the Place this Candidate was scanned for
}

export interface Match { id: string; matched: string; zip: string; lat: number; lon: number; }

export interface SidePoint {
  lat: number; lon: number;            // 6 dp
  tiger_side: "L" | "R" | null;
  tiger_line_id: string | null;
}

export type MapPosition =
  | { kind: "point"; lat: number; lon: number }
  | { kind: "segment"; a: [number, number]; b: [number, number] }
  | { kind: "estimate"; lat: number; lon: number; position: "bracketed" | "clamped" }   // Position_Estimate (25.7)
  | null;

export interface ResolveResponse {
  status: Status;
  city: CoveredCity | null;
  candidates: Candidate[];             // always present
  candidate_total: number;
  place: PlaceRef | null;              // 22.10; null for multi_place and when no Place applies
  places?: PlaceResult[];              // only for multi_place, at most 3, Scan_Order (23.5)
  place_total?: number;
  side_point: SidePoint | null;
  tie_break: TieBreak;
  address_exists_today: boolean | null; // null when no geocode was attempted or it failed
  map_position: MapPosition;
  message: string;
  invalid_fields?: ("address" | "city" | "zip")[];
}
```

### Example responses

Geometries shortened with `"…"`; coordinates illustrative.

**Confident (side-point choice on a boundary street):**

```json
{ "status": "confident", "city": "manhattan",
  "candidates": [ { "ed": "31-533", "quality": "exact", "reason": null, "basis": "within_tolerance",
    "confidence": "high", "distance_m": 6, "sides": ["E. 7th", "1st Ave", "E. 6th", "2nd Ave"],
    "geometry": { "type": "Polygon", "coordinates": [[[-73.986012, 40.727981], "…"]] }, "notes": [] } ],
  "candidate_total": 2,
  "side_point": { "lat": 40.727511, "lon": -73.986102, "tiger_side": "L", "tiger_line_id": "59659432" },
  "tie_break": "side_point", "address_exists_today": true,
  "map_position": { "kind": "point", "lat": 40.727296, "lon": -73.986638 },
  "message": "Found the 1950 district for this address." }
```

**Candidates:**

```json
{ "status": "candidates", "city": "boston",
  "candidates": [
    { "ed": "15-1029", "quality": "exact", "reason": null, "basis": "contains", "confidence": "medium",
      "distance_m": 0, "sides": ["Blue Hill Ave", "Morton", "..."], "geometry": { "type": "Polygon", "coordinates": ["…"] }, "notes": [] },
    { "ed": "15-1030", "quality": "approximate", "reason": "city_limits_unresolved", "basis": "within_tolerance",
      "confidence": "low", "distance_m": 41, "sides": ["City limits", "Blue Hill Ave"], "geometry": { "type": "Polygon", "coordinates": ["…"] }, "notes": [] } ],
  "candidate_total": 2, "side_point": null, "tie_break": "none", "address_exists_today": true,
  "map_position": { "kind": "point", "lat": 42.27301, "lon": -71.09312 },
  "message": "This address could be in one of these 1950 districts. We'll check the census pages of each." }
```

**Multi-place** **[Amended 25 Nov 2026 (zero-choice lookup)]** (replaces the retired `needs_disambiguation` example; IDs illustrative):

```json
{ "status": "multi_place", "city": "boston",
  "candidates": [ { "ed": "15-512", "...": "…", "confidence": "medium", "place_id": "boston:|green|st:2" },
                  { "ed": "15-1077", "...": "…", "confidence": "medium", "place_id": "boston:|green|st:1" } ],
  "candidate_total": 3, "place": null,
  "places": [
    { "place_id": "boston:|green|st:2", "label": "Charlestown", "zip": "02129", "matched": "26 GREEN ST, BOSTON, MA, 02129",
      "lat": 42.376602, "lon": -71.064811, "place_status": "confident", "candidates": ["15-512"], "side_point": null, "tie_break": "none", "position": null },
    { "place_id": "boston:|green|st:1", "label": "Jamaica Plain", "zip": "02130", "matched": "26 GREEN ST, BOSTON, MA, 02130",
      "lat": 42.311958, "lon": -71.107205, "place_status": "candidates", "candidates": ["15-1077"], "side_point": null, "tie_break": "none", "position": null } ],
  "place_total": 2, "side_point": null, "tie_break": "none", "address_exists_today": true, "map_position": null,
  "message": "This street name exists in more than one neighbourhood. We'll check the census pages of each in turn." }
```

**Vanished address (block rule):**

```json
{ "status": "candidates", "city": "manhattan",
  "candidates": [
    { "ed": "31-1102", "quality": "exact", "reason": null, "basis": "block_rule", "confidence": "medium",
      "distance_m": 0, "sides": ["W. 103rd", "Amsterdam Ave", "W. 102nd", "Columbus Ave"], "geometry": { "type": "Polygon", "coordinates": ["…"] }, "notes": [] },
    { "ed": "31-1101", "quality": "exact", "reason": null, "basis": "block_rule", "confidence": "medium",
      "distance_m": 0, "sides": ["W. 104th", "Amsterdam Ave", "W. 103rd", "Columbus Ave"], "geometry": { "type": "Polygon", "coordinates": ["…"] }, "notes": [] } ],
  "candidate_total": 2, "side_point": null, "tie_break": "none", "address_exists_today": false,
  "map_position": { "kind": "segment", "a": [40.797791, -73.964519], "b": [40.798941, -73.967232] },
  "message": "This address no longer exists. The 1950 district is inferred from its block position." }
```

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Reflection on redundancy: the prework produced about 120 testable criteria. Many state facets of one rule, so they are grouped here. Examples: all of 8.2 to 8.7 are one classification function; 15.1 to 15.8 are one status/confidence invariant; 17.1 to 17.6 are one fallback table; 20.2 to 21.9 are one pure scoring function. The flip filter appears in both Python (4.5) and TypeScript (11.2, 11.3, 11.8) and is one property per language. Python properties use **hypothesis**; TypeScript properties use **fast-check**.

### Property 1: Boundary text round trip

*For any* list of 1 to 8 Sides with distinct consecutive Street_Keys (street names from a generator of realistic names, each Side optionally carrying `from`/`to` Split_Points with `including`/`excluding` and house numbers `\d{1,4}[A-Z]?`), rendering it as `"<prefix> Bounded by <s1>; <s2>, <s3>; ... This Enumeration District consists of <suffix>"` with random letter case in the keywords and then parsing it SHALL return the same street names, Split_Point numbers and keyword pairs, in order, with no Reason_Code.

**Validates: Requirements 1.1, 1.2, 1.3**

### Property 2: Boundary noise is a no-op

*For any* Boundary_Text from the Property 1 generator, inserting empty segments, compass-only segments (`north`, `n w`, ...), a repeat of a Split_Point-free Side immediately after itself, or (when there are more than 2 Sides and the first has no `from`) a closing repeat of the first Side SHALL leave the parsed Sides unchanged.

**Validates: Requirements 1.3, 1.4, 1.5**

### Property 3: Parser totality

*For any* value (arbitrary text, `N/A` variants, whitespace, `None`, numbers), the Boundary_Parser SHALL return without raising, and SHALL return a Reason_Code from {`no_boundary_text`, `institution_only`, `no_streets_parsed`} if and only if it returns zero Sides; text without `Bounded by` SHALL never yield Sides.

**Validates: Requirements 1.6, 1.8**

### Property 4: Normalizer output is well formed

*For any* string, the Street_Normalizer SHALL return either the explicit invalid result or a Street_Key whose direction is in {`""`, `n`, `s`, `e`, `w`, `ne`, `nw`, `se`, `sw`}, whose core is non-empty, lowercase and made of `[a-z0-9 ]` with single spaces, and whose type is `""` or a canonical type; it SHALL return the invalid result exactly when the string is empty, longer than 200 characters, or has no letter or digit; it SHALL never raise. Holds in Python and TypeScript.

**Validates: Requirements 2.1, 2.6**

### Property 5: Normalizer invariances and direction sensitivity

*For any* generated (direction, core, type) triple, every spelling of the name (random case, inserted periods, any accepted form of the type word, `Saint`/`St`/`St.` for a leading saint word, direction spelled out or abbreviated, with or without spaces/periods between direction letters, direction leading or trailing) SHALL normalize to the same Street_Key; and *for any* two names that differ only in direction (including one with and one without a direction) the Street_Keys SHALL differ. Holds in Python and TypeScript.

**Validates: Requirements 2.2, 2.3, 3.2**

### Property 6: Normalizer round trip

*For any* string whose normalization is a valid Street_Key `k`, `normalize(format(k))` SHALL equal `k`, in Python and TypeScript.

**Validates: Requirements 2.5**

### Property 7: Street lookups return rail or water only when street-named

*For any* synthetic TIGER network mixing S-, R- and H-class edges with overlapping names, every named-street lookup SHALL return only nodes of S-class edges and of R- or H-class edges whose own name normalizes to a Street_Key with a street type (and that Street_Key equals the looked-up one), and railroad or water lookups SHALL return only nodes of their own class.

**Validates: Requirements 3.3**

### Property 8: Batch chunking covers every key once

*For any* list of 0 to 25,000 uncached corner keys, the batch planner SHALL produce chunks of 1 to 1,000 keys (each within the 1 to 10,000 limit) whose concatenation is the sorted, de-duplicated key list.

**Validates: Requirements 4.3**

### Property 9: Corner cache outcomes and zero-network reuse

*For any* set of Split_Points and any mocked batch outcome per key (match with same direction, match with flipped E/W direction, no match, chunk failure), after one `--geocode` pass every key SHALL have exactly one Corner_Cache entry whose status is `matched`, `direction_flip`, `no_match` or `failed` respectively; and a second pass with the same Split_Points, or any offline pass, SHALL make 0 network requests, with uncached keys marked `corner_not_cached`.

**Validates: Requirements 4.4, 4.5, 4.6, 4.7, 4.10**

### Property 10: Corner node choice

*For any* non-empty set of candidate nodes (id, lat, lon) and any list of unambiguous corners, the chosen node SHALL be the one with the smallest great-circle distance to the centroid of the unambiguous corners, ties broken by lowest node id, independent of input order; and when the unambiguous list is empty and there are 2 or more candidates, the result SHALL be `corner_ambiguous` with no node.

**Validates: Requirements 4.8, 4.11**

### Property 11: Alias lookup is a union

*For any* synthetic street index and alias entries (renames and vanished markers), looking up a Side name that matches an entry's old or new key SHALL return exactly the set union of the index sets of both keys; a vanished entry SHALL return `street_vanished` without consulting the index.

**Validates: Requirements 5.3, 5.4**

### Property 12: Street-miss report

*For any* multiset of (city, ED, street name, outcome) records, the miss report SHALL list each missed non-vanished name once per city, with a count equal to its number of distinct EDs, sorted by count descending then name ascending.

**Validates: Requirements 5.5**

### Property 13: Duplicate-street cluster selection

*For any* 2 to 6 clusters and any set of reference points (cluster distance = minimum over the points), the selector SHALL return the nearest cluster when the two nearest distances differ by at least 200 m, and SHALL return `ambiguous_street` (with no cluster) when they differ by less than 200 m or there is no reference point.

**Validates: Requirements 6.1, 6.2**

### Property 14: Quality flag and reason rule

*For any* ED outcome (parse reason, per-Side resolution codes in Boundary_Text order, list of resolved corner points), the classifier SHALL return: `unresolved` with the parse reason when it is `no_boundary_text` or `institution_only`; otherwise `exact` with no reason iff no Side or corner is unresolved and there are at least 3 corners more than 1 m apart; otherwise `approximate` with the first recorded code iff at least 3 distinct corners exist; otherwise `unresolved` with the first recorded code or `too_few_corners`. Every non-exact result SHALL carry exactly one Reason_Code and every exact result none.

**Validates: Requirements 7.5, 7.6, 8.2, 8.3, 8.4, 8.5, 8.7**

### Property 15: Geometry validation

*For any* generated ring (including unclosed, short, non-finite, tiny, out-of-bbox and self-intersecting rings), the validator SHALL either accept it, in which case the 6-dp-rounded ring is closed, has at least 4 positions, all finite, area at least 1 m² and every vertex inside the city bbox, or reject it with `invalid_geometry` and a null geometry.

**Validates: Requirements 8.6, 9.6**

### Property 16: Outline file invariants and byte-identical output

*For any* set of distinct ED IDs with generated outcomes, presented in any order, the writer SHALL emit one Feature per ED sorted by the ED ordering of Requirement 9.6, every Feature with the seven required properties and a Polygon geometry iff its quality is not `unresolved`, positions as `[lon, lat]` with at most 6 decimals, `quality_counts` equal to the per-flag Feature counts; and two writes of the same set in different input orders SHALL produce byte-identical UTF-8/LF output.

**Validates: Requirements 8.1, 9.1, 9.2, 9.3, 9.5, 9.6**

### Property 17: Request validation and coverage decision

*For any* request object (random address, city, ZIP strings including edge lengths and reserved characters), the Runtime_Resolver SHALL return `invalid_request` listing exactly the fields that fail Requirement 10.1 (or `city` and `zip` on a city/ZIP conflict), and otherwise SHALL decide coverage as: the city alias's Covered_City if the city matches an alias (after the 10.4 normalization, for any case/punctuation/whitespace variant of an alias); else the ZIP's Covered_City; else `not_covered`. In every `invalid_request` and `not_covered` case the mocked geocoder SHALL have been called 0 times. Cities with a Trailing_State are covered by Properties 33 and 34.

**Validates: Requirements 10.1, 10.2, 10.4, 10.5, 10.6, 10.7, 10.8, 10.9**

### Property 18: Geocoder URL cannot be injected

*For any* street, city and ZIP strings (including `&`, `#`, `?`, `%`, `=`, `/`, spaces and non-ASCII), parsing the built URL SHALL give exactly the expected parameter names, each value equal to the input value, and no other parameter.

**Validates: Requirements 10.12**

### Property 19: Response envelope

*For any* valid request, coverage table, generated geocode entry (0 to 12 matches, random points inside and outside the city bbox, random Side_Points) and generated small Outline_Dataset, the response SHALL have a `status` from the seven-value union, a `candidates` array, `tie_break` from its union, only the fields of `ResolveResponse` and `Candidate` (no person-data fields), `reason` null iff `quality` is `exact`, `distance_m` 0 for `contains` and null for `unresolved`, and `geometry` null iff `quality` is `unresolved`; a point outside the city's union bbox for every match SHALL give `not_covered`.

**Validates: Requirements 10.11, 10.13, 14.7, 18.1, 18.4, 18.6**

### Property 20: Direction-flip filter

*For any* requested direction and list of Geocode_Matches, the filter SHALL keep the subsequence (original order) of matches whose pre-direction equals the requested one or is empty when the requested direction is `e` or `w`, SHALL keep the whole list when the requested direction is empty, and SHALL be idempotent: `filter(filter(x)) == filter(x)`. Holds for the Python corner filter and the TypeScript runtime filter.

**Validates: Requirements 4.5, 11.2, 11.3, 11.8**

### Property 21: Geocode cache reuse

*For any* sequence of resolve calls over a set of addresses with a mocked geocoder that returns parseable responses (including zero matches) or failures, each normalized key SHALL be fetched at most once after its first parseable response, a cached key SHALL cause 0 geocoder calls, and a failed fetch SHALL write nothing to the cache and return `geocoder_unavailable`.

**Validates: Requirements 11.4, 11.5, 11.6**

### Property 22: Side_Point parsing

*For any* pair of strings for `INTPTLAT`/`INTPTLON`, the parser SHALL return a Side_Point iff both match `^[+-]?\d+(\.\d+)?$` and lie in −90…90 and −180…180, and SHALL otherwise return null.

**Validates: Requirements 14.1**

### Property 23: Disambiguation

*For any* list of 2 to 15 Geocode_Matches over a generated dataset and any optional request ZIP: matches are first ZIP-filtered when at least one match has that ZIP; the response is `needs_disambiguation` iff the ZIP matched none or the remaining matches' ED sets are not all equal; then `matches` is sorted by (zip, matched, lat), holds at most 10 entries with unique ids that are identical on a repeated call, `match_total` equals the qualifying count, and there are 2 to 4 Candidates with Confidence `medium` or `low`. When all ED sets are equal, the resolved match is the one nearest an Outline of the set.

**Validates: Requirements 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 12.8**

**[Amended 25 Nov 2026 (zero-choice lookup)]** Wherever this property says `needs_disambiguation`, read "the Place decision of 3.11 is entered"; the observable outcome is checked by Property 36. The `matches` ordering, ids and `match_total` are checked on the internal match list, which is no longer serialized.

### Property 24: Candidate search soundness and completeness

*For any* generated Outline set (mixed quality flags) and point, every Candidate returned by search SHALL be a non-`unresolved` Outline that contains the point (Basis `contains`, distance exactly 0) or lies within 20 m (`exact`) or 60 m (`approximate`) of it (Basis `within_tolerance`); every such Outline SHALL be returned; the list SHALL be sorted by (quality, basis, distance, ED ID); and the response SHALL hold at most 4 search Candidates with `candidate_total` equal to the full count. When nothing qualifies, `nearby` Candidates SHALL be exactly the Outlines within 400 m (up to 4, by distance then ED ID, all `low`) and, when none exist, the result SHALL be `not_placed` with zero Candidates. A brute-force reference implementation (no spatial index) is the model.

**Validates: Requirements 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.7, 13.9, 13.11**

### Property 25: Determinism

*For any* request, geocode entry and dataset, calling the resolver twice (and with the dataset's Features loaded in a shuffled order) SHALL produce byte-identical serialized responses, and the harness scoring of the same results SHALL produce identical hit lists and counts.

**Validates: Requirements 13.8, 21.10**

### Property 26: Side-point tie-break permutes and never invents

*For any* dataset, resolved match and Side_Point (including null), the set of Candidate ED IDs found before the top-4 cut SHALL be the same with and without the tie-break, except for the single `nearby` Candidate added under `side_point_conflict`; when `tie_break` is `side_point`, the first Candidate SHALL be the only found Candidate whose Outline contains the Side_Point and the others SHALL keep their Requirement 13.5 order; and when `tie_break` is `none`, `status`, `candidates` and `candidate_total` SHALL equal those for the same entry with every Side_Point removed.

**Validates: Requirements 14.2, 14.5, 14.6**

### Property 27: Side-point choice and conflict outcomes

*For any* generated boundary-street case (2 or more found Candidates, Side_Point inside exactly one), the response SHALL be `confident` with that single Candidate iff its quality is `exact` and the Side_Point is within 150 m of the match point; otherwise that Candidate SHALL stay first with `tie_break` `side_point` and Status `candidates`. *For any* clear-containment case (point inside A and beyond tolerance of every other Outline, Side_Point outside A and inside exactly one other Outline B), the response SHALL be `candidates` with `[A, B]`, B `nearby`/`low`, and `tie_break` `side_point_conflict`.

**Validates: Requirements 14.3, 14.4, 14.8**

### Property 28: Status and confidence invariants

*For any* response from Property 19's generators: Status `confident` iff exactly one Candidate is returned and it has Confidence `high`; no Candidate has `high` in any other Status; a non-confident `exact` Candidate with Basis `contains` or `within_tolerance` has `medium`; Candidates that are `approximate` or have Basis `nearby` or `street_name` have `low`; `confident` from the search path occurs only for a single `exact` `contains` Candidate with no other Outline within tolerance, or for the side-point choice; Status `candidates` (**[Amended 25 Nov 2026 (zero-choice lookup)]**: `multi_place` follows Property 36 instead) holds 2 to 4 Candidates unless the city has only one non-`unresolved` Outline; a single found Candidate is padded with the nearest other Outline as `nearby`/`low`; `not_placed` holds no Candidates and its message contains no ED ID; Candidates are ordered by Confidence then distance (nulls last), except a tie-break Candidate pinned first.

**Validates: Requirements 15.1, 15.2, 15.3, 15.4, 15.5, 15.6, 15.7, 15.8, 15.9, 18.5**

### Property 29: Vanished-address block rule

*For any* generated block segment, Outline set and House_Number_Ranges, the block-rule path SHALL select exactly the non-`unresolved` Outlines intersecting the segment plus the `unresolved` districts whose Sides name the requested street and whose House_Number_Range on it admits the house number (**amended in task 13.2**), all with Basis `block_rule`; order them range-admits, no-range, range-excludes (the last marked `range_conflict`, Confidence `low`, others `medium`); return `confident` iff exactly one district is selected, it is an `exact` Outline, and no `range_conflict` exists; and set `address_exists_today` to false with the vanished message in every Status.

**Validates: Requirements 16.3, 16.4, 16.5, 16.6, 16.7**

### Property 30: Street-name fallback

*For any* dataset whose Features' `sides` are drawn from a small street-name pool, and any requested street key with no geocode match and no block-rule result, the fallback SHALL select exactly the Features (including `unresolved` ones) with a Side of equal Street_Key, and return `not_placed` for 0 (**[Amended 25 Nov 2026 (zero-choice lookup)]** with the 26.2 or 26.3 text), `candidates` with 4 districts (range-admits, then no-range, each by ED ID; range-excludes dropped; `not_placed` 26.3 when all are dropped) for more than 4, `candidates` with the selection in ascending ED ID order for 2 to 4, and `candidates` with the selection plus one nearest other district for 1; every Candidate SHALL be `low` with Basis `street_name` (or `nearby` for the padding one), `distance_m` null, and `address_exists_today` false.

**Validates: Requirements 17.1, 17.2, 17.3, 17.4, 17.5, 17.6**

### Property 31: Simplification keeps a valid polygon within budget

*For any* generated simple polygon of 4 to 2,000 vertices, the simplified ring SHALL be closed, have at least 4 positions, be non-self-intersecting, and lie within 32 m of the original; and a response with 4 such Candidates SHALL serialize to at most 51,200 bytes.

**Validates: Requirements 18.3**

### Property 32: Harness scoring verdict

*For any* generated set of per-address results (statuses, candidate lists, `not_cached`, `error`) and Baseline, the scoring function SHALL count a hit iff the true ED is in `candidates`; compute every Requirement 20.4 count consistently with the per-address rows; mark each out-of-scope address that is not `not_covered`, or is `confident`, as a failure; and return a pass verdict iff Manhattan hits ≥ 15, Boston hits ≥ 7, no confident answer names a wrong ED, no Baseline hit became a miss, there is no `not_cached`, `error` or out-of-scope failure, and the hash check passed, listing every failed check with its fixture ids. The Boston 13/18 target SHALL only be reported, never change the verdict, and the `man10`/`man19` section SHALL not change the verdict.

**Validates: Requirements 20.2, 20.3, 20.4, 20.5, 20.8, 21.1, 21.2, 21.3, 21.4, 21.5, 21.8, 21.9**

### Property 33: Trailing_State of the city's own state is a no-op, of the other state is no match

*For any* Covered_City `c`, any alias `a` of `c`, any case and period variant `v` of the state code of `c` (each letter upper or lower case, optional period after each letter, any whitespace around the comma, leading or trailing whitespace), and any ZIP that is absent, inside a ZIP entry of `c`, inside a ZIP entry of the other Covered_City, or inside no entry: `coverageDecision` for the city `"<a>, <v>"` SHALL equal `coverageDecision` for the city `"<a>"` (same `covered`, `city`, `state`, `fromZip` and `conflict`), and its `state` SHALL be the Coverage_Table state of `c`. *For any* such `c`, `a` and any variant `v` of the state code of the *other* Covered_City, `coverageDecision` for `"<a>, <v>"` SHALL equal `coverageDecision` for the same request with the city omitted, so the city alone yields no Covered_City. *For any* two-letter code that is the state of neither city (generated letters, any case, periods) the same holds. The same-state half also SHALL hold for the normalization variants of Property 17 (case, punctuation and whitespace inside the alias).

**Validates: Requirements 10.4, 10.15, 10.16, 10.17, 10.18**

### Property 34: Trailing_State removal is confined to one final comma-separated code

*For any* city string `s` that does not match the Trailing_State pattern after trimming (generated from aliases, plus appended text such as a code without a comma, a state in the middle, a 1-letter or 3-letter suffix, and `, <code>, <text>`), `stripTrailingState` SHALL return `absent`, and `coverageDecision` SHALL equal the decision from the alias index lookup of `normalizeCity(s)` alone, so cities without a Trailing_State behave exactly as under 10.4. *For any* alias `a` and any two codes `v1`, `v2` (each the state of either city, in any case, with or without periods), `stripTrailingState` for `"<a>, <v1>, <v2>"` SHALL return `rejected`, so the city alone yields no Covered_City (only the last suffix is removed, and `"<a>, <v1>"` is not an alias). *For any* alias `a` and any code `v` written without a preceding comma (`"<a> <v>"`), the city alone SHALL yield no Covered_City. *For any* city whose remaining name is empty or whitespace (`", <code>"`) the result SHALL be `rejected` for every code, including the alias `NY`.

**Validates: Requirements 10.15, 10.16, 10.17**

### Property 35: Place labels are unique, deterministic and round-trip

**[Added 25 Nov 2026 (zero-choice lookup)]** *For any* generated set of street edges (1 to 4 clusters per Street_Key, kilometres apart, random `ZIPL`/`ZIPR` drawn from a small Place_Table plus unlisted ZIPs), the builder SHALL give each cluster the label of its length-dominant ZIP (ties by ZIP), the city name when no ZIP is listed, and labels SHALL be unique within each Street_Key after the ` (<ZIP>)` / ` (<n>)` suffixes. Building twice SHALL give byte-identical files, and parse → print → parse of the Street_Place_Index SHALL give an equal value.

**Validates: Requirements 22.1, 22.2, 22.3, 22.4, 22.5, 22.7, 22.9**

### Property 36: Place decision needs no choice and respects Scan_Order and bounds

**[Added 25 Nov 2026 (zero-choice lookup)]** *For any* generated dataset with 1 to 5 Places of one Street_Key, any list of 2 to 15 Geocode_Matches (some with a flipped pre-direction, some farther than 150 m from every cluster), any optional request ZIP, city (generic or equal to a Place_Label) and Place_ID (listed, unlisted, malformed): the response SHALL never have Status `needs_disambiguation` or a `matches` field; a malformed Place_ID SHALL give `invalid_request`; an unlisted one SHALL give the same response as no Place_ID; a listed one SHALL give a single-Place answer; a city equal to exactly one Place_Label SHALL give that Place's single answer; when Status is `multi_place`, `places` SHALL hold 1 to 3 Places sorted by (geocoder index of first match, Place_ID), `place_total` SHALL be at least `len(places)` and at least 2, the top-level `candidates` SHALL hold 2 to 6 distinct EDs that are exactly the union of the Places' `candidates` lists, in Scan_Order, each Place SHALL have at least 1 Candidate, and no Candidate SHALL have Confidence `high`; and no ED SHALL appear that only a flipped match would produce.

**Validates: Requirements 23.1, 23.2, 23.3, 23.4, 23.5, 23.6, 23.8, 23.9, 11.2**

### Property 37: Position_Estimate hits anchors, stays between them and is monotonic

**[Added 25 Nov 2026 (zero-choice lookup)]** *For any* generated cluster with 0 to 20 anchors (random house numbers, duplicates with mixed sources, random points) and any house number: with no anchors there SHALL be no estimate; a house number equal to an anchor's number SHALL return that anchor's point (after the 24.2 duplicate rule); a bracketed number SHALL lie on the segment between its bracketing anchors; a number outside all anchors SHALL return the nearest-numbered anchor's point marked `clamped`; and for `h1 ≤ h2` in the same bracket the distance from the lower anchor SHALL be non-decreasing. The suffix letter and parity of the house number SHALL not change the estimate.

**Validates: Requirements 24.2, 24.3, 24.4, 24.5, 24.6, 24.7, 24.8**

### Property 38: Erased addresses get bounded, ordered, in-window candidates

**[Added 25 Nov 2026 (zero-choice lookup)]** *For any* generated dataset (rectangles and convex polygons along a generated street polyline, some `sides` naming the street, some `unresolved` districts with admitting or excluding ranges) and any Erased_Address on that street with a Position_Estimate: when at least one Outline within 600 m meets the street or names it, the response SHALL be `candidates` with 1 to 4 `street_position` Candidates (plus at most one `nearby` padding Candidate when only 1 is selected), ordered by non-decreasing distance with null last and ties by ED ID; every `street_position` Candidate with an Outline SHALL lie within the window used of the estimate and SHALL meet the clipped street or name the street; 600 m SHALL be used only when 300 m selects nothing; `candidate_total` SHALL equal the selection size; no response SHALL be `confident`; and `address_exists_today` SHALL be false. A brute-force reference (no index, full polygon tests) is the model.

**Validates: Requirements 25.1, 25.2, 25.3, 25.4, 25.5, 25.6, 25.7, 25.10, 25.11**

### Property 39: No resolver outcome asks the visitor to choose

**[Added 25 Nov 2026 (zero-choice lookup)]** *For any* request from the generators of Properties 19, 36 and 38: the Status SHALL be one of `confident`, `candidates`, `multi_place`, `not_placed`, `not_covered`, `invalid_request`, `geocoder_unavailable`; the serialized response SHALL have no `matches` key; the message SHALL contain neither "pick" nor "choose" (case-insensitive); and for `confident`, `candidates` and `multi_place` the top-level `candidates` SHALL hold 1 to 6 EDs, at most 4 unless the Status is `multi_place`.

**Validates: Requirements 27.1, 27.2, 23.6, 26.5**

### Property 40: `not_placed` occurs only in the three listed cases

**[Added 25 Nov 2026 (zero-choice lookup)]** *For any* generated dataset and request, a `not_placed` response SHALL be one of: an Erased_Address whose key has no cluster and no Side (26.2 text), an Erased_Address whose street is known and for which block rule, street-position search and street-name fallback all select nothing (26.3 text), or a geocoded point with no Outline within 400 m (26.4 text); its message SHALL equal the fixed text of that case and contain no ED ID; and a street-name selection of more than 4 districts with at least one non-excluding range SHALL never give `not_placed`.

**Validates: Requirements 26.1, 26.2, 26.3, 26.4, 26.5, 17.2, 17.3**

## Error Handling

| Condition | Component | Behaviour | Requirement |
|---|---|---|---|
| Boundary_Text `N/A`, `VOID`, empty, non-text, no `Bounded by` | Boundary_Parser | Zero Sides, `no_boundary_text` (or `institution_only`); never raises | 1.6, 1.7 |
| `Bounded by` but nothing left | Boundary_Parser | `no_streets_parsed` | 1.8 |
| TIGER network or landmark file missing/unreadable | Outline_Builder preflight | Exit 2 before any output; message names each file and `data/fetch_data.sh` | 3.4, 7.9 |
| Alias_Table missing / invalid JSON / bad entry | Outline_Builder preflight | Exit 2; names file, city, `old` key | 5.6 |
| Split_Point not cached, offline | Outline_Builder | Corner `corner_not_cached`; 0 requests | 4.7 |
| Census batch chunk fails after 3 × 300 s | Outline_Builder | Keys cached as `failed`, corners `corner_geocode_failed`, continue | 4.10 |
| E/W flip in corner geocode | Outline_Builder | Cached `direction_flip`, corner `direction_flip` | 4.5 |
| Streets share no node, closest nodes more than 150 m apart | Outline_Builder | `corner_no_intersection`, continue | 4.9 |
| Streets share no node, closest nodes at most 150 m apart | Outline_Builder | Midpoint is the corner, `corner_near_miss`, ED never `exact`, continue | 4.12 |
| Several nodes, no centroid | Outline_Builder | `corner_ambiguous` | 4.11 |
| Duplicate street too close to call | Outline_Builder | ED `unresolved`, `ambiguous_street`, notes | 6.2, 6.4 |
| Bad polygon | Outline_Builder | `unresolved`, `invalid_geometry` | 8.6 |
| ED count differs from 2,445 / 1,307 | Outline_Builder | Emit all, print counts, exit 3 | 8.9 |
| Output check fails (9.1–9.4, 9.6, 9.7) | Outline_Builder | Exit 4, names file and criterion; temp dir discarded; committed files unchanged | 9.9 |
| Malformed request / bad JSON body | Route + validate | 400, `invalid_request`, `invalid_fields`, no geocode | 10.2 |
| City and ZIP name different cities | coverage | 400, `invalid_request` naming `city` and `zip` | 10.7 |
| Not Manhattan/Boston | coverage | 200, `not_covered`, no geocode | 10.9 |
| Coverage_Table missing/invalid | coverage | Throw `CoverageTableError` → 500 `coverage_unavailable`; never `not_covered` | 10.14 |
| Outline file missing/invalid/unsupported schema | dataset | Throw `DatasetError` naming file and version → 500 `dataset_unavailable`; next request retries load | 9.10, 19.10 |
| Census geocoder timeout / non-2xx / unparseable ×2 | geocoder | 503, `geocoder_unavailable`; nothing cached | 11.4 |
| Upstash unavailable | cache binding | `get` → miss, `put` failure logged and ignored; resolve continues | 11.7 |
| All matches outside city bbox | decide | `not_covered` | 10.11 |
| No match after flip filter, Manhattan numbered street | blockRule | Block rule; else street-name fallback; `address_exists_today: false` | 16.1, 16.8 |
| Block_Rule file missing/unparseable | blockRule | Treated as absent; street-name fallback | 16.8 |
| No geocode match, block rule empty | streetPosition | Street-position search (300 m, then 600 m); else street-name fallback **[Amended 25 Nov 2026 (zero-choice lookup)]** | 25.1–25.9 |
| Same street name in several Places | places | One Place from evidence, else `multi_place`, never a visitor choice **[Amended 25 Nov 2026 (zero-choice lookup)]** | 23 |
| Unknown Place_ID (stale suggestion) | places | Ignored, resolved as typed; malformed → 400 naming `place` | 23.2 |
| Street_Place_Index / Street_Line_Index missing or invalid | dataset | `DatasetError` → 500 `dataset_unavailable`, retry next request (same as outlines) | 19.10 |
| Nothing found anywhere | decide | 200, `not_placed`, one of the 3.13 texts, no district named **[Amended 25 Nov 2026 (zero-choice lookup)]** | 13.11, 15.7, 26 |
| Simplified ring invalid | shape | Use previous tolerance (finally the original ring) | 18.3 |
| Harness: network attempt | harness | Fail run, name fixture id | 20.1 |
| Harness: fixture hash mismatch / Baseline missing | harness | Stop before running, exit 1 | 20.9, 21.6 |
| Harness: fixture not in cache or wrong shape | harness | `not_cached`, continue, exit 1 | 20.2 |
| Harness: resolver throws or > 10 s | harness | `error`, continue, exit 1 | 20.10 |
| Harness: results not writable | harness | Print summary, exit 1 | 20.6 |
| Refresh: request fails ×2 / unparseable | refresh | Keep old entry, list address, exit 1 | 20.13 |

## Testing Strategy

No test calls the Anthropic API. The only commands that touch the network are the Geocode_Refresh_Command (64 Census requests) and the builder's explicit `--geocode` mode (Census batch). Both are free and run only when the developer invokes them; no test, hook or harness run calls either.

### Python (pytest, offline, stays within the ~2 s budget)

Command: `.venv/bin/pytest -q`. New test files:

| File | Content |
|---|---|
| `tests/test_street_key.py` | Golden file (2.4); Properties 4, 5, 6 |
| `tests/test_parsing.py` (extend) | Existing examples keep passing; Properties 1, 2, 3; institution and `VOID` examples |
| `tests/test_outline_builder.py` | Properties 7–16 on small synthetic networks (5 to 30 edges built in memory, no TIGER zips); examples for 3.4, 5.6, 7.1–7.4, 7.9, 8.9, 9.9 (temp dirs) |
| `tests/test_outline_dataset.py` | If `data/outlines/*.geojson` exist: schema, counts, ordering, size ≤ 5 MB, 9.4 report shape (fast, reads committed files) |
| `tests/test_street_places.py` **[Amended 25 Nov 2026 (zero-choice lookup)]** | Property 35 on synthetic edges; anchor extraction and the 24.2 duplicate rule on small in-memory inputs; if the committed `street_places.json` / `street_lines.json` exist: schema, size limits (22.8), W 63rd St has anchors 100 and 300 and none at Amsterdam Ave |

Hypothesis settings: `@settings(max_examples=100, deadline=None)` per property, with a `ci` profile so the whole suite stays near 2 s (cheap pure functions; generators small). Each property test carries a comment tag:

```python
# Feature: district-resolver, Property 10: Corner node choice
```

Slow, opt-in (unchanged convention): `RUN_SLOW=1 .venv/bin/pytest -q tests/test_resolver_regression.py` keeps exercising the prototype. A new `RUN_SLOW=1` test runs the full offline build twice into temp dirs and compares bytes (9.5) and checks the 1.9 coverage counts on real metadata.

### TypeScript (vitest, offline)

Command: `npm --prefix app run test -- --run`. `fast-check` with `{ numRuns: 100 }` per property; each test is tagged:

```ts
// Feature: district-resolver, Property 26: Side-point tie-break permutes and never invents
```

| File | Content |
|---|---|
| `tests/resolver/streetKey.test.ts` | Golden file; Properties 4, 5, 6 |
| `tests/resolver/validate.test.ts` | Property 17; coverage-table examples (10.3, 10.14); `stripTrailingState` and `coverageDecision` examples of 10.18 (below); Properties 33, 34 |
| `tests/resolver/resolve.test.ts` | Example (10.17, 10.18): `New York, NY` with a Boston ZIP gives `invalid_request` naming `city` and `zip`, and a counting fetch stub is called 0 times; `New York, CA` with no ZIP gives `not_covered` with 0 calls; `New York, NY` with no ZIP calls the stub once with `state=NY` |
| `tests/resolver/geocoder.test.ts` | Properties 18, 20, 22; mocked fetch: parameters, 10 s timeout, 2 attempts, 30 s worst case with fake timers (11.1, 19.6) |
| `tests/resolver/cache.test.ts` | Property 21; file binding read-only in harness mode |
| `tests/resolver/search.test.ts` | Property 24 against a brute-force model; Property 31 |
| `tests/resolver/tieBreak.test.ts` | Properties 26, 27; fixed examples for each branch of 3.6 |
| `tests/resolver/decide.test.ts` | Properties 19, 23, 25, 28 |
| `tests/resolver/vanished.test.ts` | Properties 29, 30; examples 16.1, 16.8 |
| `tests/resolver/places.test.ts` **[Amended 25 Nov 2026 (zero-choice lookup)]** | Property 36; examples: `Washington St, Dorchester` picks the Dorchester Place; a stale Place_ID resolves as typed; bos25 from the Geocode_Cache is a hit with its 02135 district in the top-level list |
| `tests/resolver/streetPosition.test.ts` **[Amended 25 Nov 2026 (zero-choice lookup)]** | Properties 37, 38; example 27.6: `200 W 63rd St, Manhattan` with a cached 0-match entry and the committed data gives `candidates` with 1 to 4 `street_position`/`street_name` Candidates and 0 fetch calls |
| `tests/resolver/zeroChoice.test.ts` **[Amended 25 Nov 2026 (zero-choice lookup)]** | Properties 39, 40; no `needs_disambiguation` string remains in `src/lib/resolver/` (grep smoke check) |
| `tests/resolver/dataset.test.ts` | Load-once (19.3), schema rejection (9.10), retry after failure (19.10) |
| `tests/resolver/route.test.ts` | HTTP mapping (200/400/503/500/405), no env value in body, `runtime = "nodejs"` |
| `tests/resolver/score.test.ts` | Property 32 |

Generated datasets for properties are axis-aligned and rotated rectangles plus random convex polygons in a 2 km square near each city, so containment, tolerance and side-point cases occur often.

Performance checks (13.10, 19.4, 19.5) run in `dataset.test.ts` only when the committed GeoJSON exists: 1,000 random in-city points, p100 search under 100 ms.

**City check tests (Requirement 10.18).** Unit tests in `validate.test.ts` call `coverageDecision` with the table parsed from the committed `data/ref/coverage.json` (the same file the harness uses) and assert the Covered_City (or its absence) of the city alone:

| Group | City values | Expected |
|---|---|---|
| accepted, `manhattan` | `New York, NY`, `New York City, NY`, `Manhattan, NY`, `NYC`, `NYC, NY`, `NY`, `NY, NY`, plus `N.Y.C., N.Y.`, `new york, ny`, ` New York ,  N.Y. ` | `covered: true`, `city: "manhattan"`, `state: "NY"` |
| accepted, `boston` | `Boston, MA`, `Dorchester, ma`, `Jamaica Plain, MA` | `covered: true`, `city: "boston"`, `state: "MA"` |
| still not covered | `New York, CA`, `Boston, NY`, `Manhattan, MA`, `Chicago, IL`, `Springfield, MA`, `, NY`, `New York NY`, `New York, NY, NY`, `New York, NYC` | `covered: false` (no `conflict`) |
| conflict | `New York, NY` with ZIP `02108`; `Boston, MA` with ZIP `10001` | `covered: false`, `conflict: "city_zip"` (10.7, 10.17) |
| ZIP unaffected | `New York, CA` with ZIP `10001`; `Boston, NY` with ZIP `02108`; `New York, NY` with ZIP `99999` | `fromZip` Manhattan; `fromZip` Boston; Manhattan (10.8) |

Further unit examples cover `stripTrailingState` directly (`absent`, `accepted` with `name`, `rejected`) and that `normalizeCity` still returns `nyc` for `N.Y.C.` and ` NYC `. Properties 33 and 34 use `fast-check` generators over the table's aliases, the two state codes and a random 2-letter code, with random case, optional periods after each letter and random whitespace around the comma; the table is built by `parseCoverageTable` from an in-memory object, so these tests read no file.

**Offline evaluation fixtures.** The fixture rows already carry the full `"City, ST"` value (`New York, NY`, `Boston, MA`, and the 29 out-of-scope values such as `Chicago, IL`, `Washington, DC`, `Hutchinson, MN`). The geocoder cache key uses the geocoder city (`geocoderCity`, 3.1.1), and the harness keeps passing only the `City` part to `resolve()`. It adds one offline, network-free check, the exported function `cityStateCoverage(fixtures, table)` in `app/scripts/eval-resolver.ts` (check name `city_state_coverage`, passing on all 64 fixtures): for each of the 64 fixtures, `coverageDecision({city: f.cityState, zip: null}, table)` must give the fixture's Covered_City for the 35 in-scope rows (17 Manhattan, 18 Boston) and no Covered_City for the 29 out-of-scope rows. A mismatch lists the fixture ids and makes the run exit 1; the check does not change any hit count or the Baseline.

### Evaluation_Harness

`npm --prefix app run eval:resolver` (offline, free, < 60 s): the real resolver, the committed outlines and the Geocode_Cache over all 64 fixtures, with floors, Baseline compare and reports as in Components §5. **[Amended 25 Nov 2026 (zero-choice lookup)]** The run adds the 27.4 counts (`multi_place`, `street_position`, `not_placed` by 26 case) and must still pass every Requirement 21 check with the Baseline unchanged (Manhattan ≥ 15/17, Boston ≥ 7/18, no confident-wrong, no hit lost). `RUN_SLOW=1 .venv/bin/pytest -q tests/test_resolver_regression.py` and `.venv/bin/pytest -q` must pass too (27.5). If a Baseline hit is lost, the design is fixed, not the Baseline. Smoke checks that need no PBT run here too: no Anthropic or Overpass import in `src/lib/resolver/` (grep), bundle-relevant file sizes, required Alias_Table and Coverage_Table entries.

### Order of first use

1. `pipeline/migrate_corner_cache.py` (offline).
2. Developer runs `npm --prefix app run geocode:refresh` once (network, free) to rebuild `tests/fixtures/geocode_cache.json` in the geographies shape for all 64 fixtures.
3. `build_outlines.py --geocode` once (network, free), then offline rebuilds.
4. `eval:resolver -- --update-baseline` once floors pass; from then on the hook runs pytest, vitest and the harness after each save.

## Risks and Open Questions

| # | Risk / question | Impact | Mitigation / proposal |
|---|---|---|---|
| 1 | **Requirement 1.9 floors cannot be met.** Only 2,297 Manhattan and 1,215 Boston descriptions contain `Bounded by` (141 Manhattan and ~85 Boston are "That part of ... comprising ..." or `N/A`/`VOID`). Criterion 1.1 needs `Bounded by`, so at most 2,297 < 2,298 and 1,215 < 1,217 districts can have Sides | Test for 1.9 would fail by construction | **Needs a requirements change:** set the floors to 2,297 and 1,215 (or "every district whose text contains `Bounded by`"). The design implements 1.9 as a measured check and will report the gap until the requirement is updated |
| 2 | Geocode_Cache must be refreshed before the harness works: the current file has the old shape, no side data, and only 35 of 64 fixtures | Harness reports `not_cached` for all 64 until refreshed | One explicit refresh run (64 free Census requests). Migration preserves the old corner lookups first |
| 3 | Census `geographies` layer naming (`2020 Census Blocks` under `vintage=Current_Current`) and the batch CSV columns were taken from the Census documentation, not verified by a live call in this phase | Side_Point could be missing in responses | First refresh run doubles as the check; the layer name is one constant. If the block layer is absent, Side_Point is null and the resolver degrades to the no-op path (14.5) |
| 4 | 150 m side-point limit. On long Manhattan avenue blocks and large Boston blocks, the block interior point can be farther than 150 m from the street point | Tie-break still ranks the right ED first but cannot make it `confident` | Accepted: `candidates` is a normal outcome; the harness reports `side_point` vs `side_point`→`confident` counts so the limit can be tuned with data |
| 5 | 2020 census blocks do not follow 1950 ED lines. The interior point can fall in a third district or in neither | Rare wrong reorder | The tie-break only reorders and never removes; confident-wrong fails the build (21.4) |
| 6 | Exact outlines are straight chords between corners. Curved boundaries (city limits, Riverside Dr, Boston's irregular streets) are approximated even when flagged `exact` | Points near curved sides may fall outside by more than 20 m | Builder could follow street geometry between corners later; for now the harness Boston misses show whether it matters |
| 7 | Requirement ordering conflicts: 18.5 (confidence then distance) vs 14.2/14.4 (tie-break Candidate first); 15.1 ("never confident otherwise") vs 16.5 (vanished confident) | Ambiguous implementation | Design rule: 14.2/14.4 and 16.5 are more specific and win. Flagged for confirmation |
| 8 | Reading of 10.11 "outside the bounding box of every Outline" | A strict per-outline reading would call in-city addresses with unresolved EDs "not covered" | Design uses the city's union bbox. Flagged for confirmation |
| 9 | Block_Rule correctness north of 110th St (west) and the Harlem avenue names | Wrong block → wrong candidates for vanished addresses | Rules are limited to well-known ranges; harness agreement report (16.9) measures them on geocodable fixtures before relying on them |
| 10 | Vercel bundling of files outside the Next project root | Data missing in production | `prebuild` copies data into `app/data/` and `outputFileTracingIncludes` traces it; a route test asserts the files load from `process.cwd()/data` |
| 11 | Bundle size | Estimated ~3 MB of data, far below 250 MB | Size checks in pytest (≤ 5 MB per city file) |
| 12 | Upstash free tier limits (requests/month) and a new account | Cache misses cost only Census calls (free) | If Upstash is down, resolve still works without caching |
| 13 | **Resolved.** A city with a Trailing_State (`New York, NY`) could have been sent to the Census_Geocoder as typed, giving a doubled state in the one-line address (`..., New York, NY, NY`) and a cache key different from the one for `New York` | None remaining. The Census matcher was not called to test the old form; the chosen form is free of the doubled state | `geocoderCity(city, table)` (3.1.1) sends `New York` for `New York, NY`, and the city as typed otherwise. `resolve.ts` uses it for the geocode request, so `New York, NY` and `New York` share one Geocode_Cache entry. 10.17 was adjusted to match |
| 14 | **[Added 25 Nov 2026 (zero-choice lookup)]** Scan_Order uses the Census_Geocoder's result order, which is not documented as a ranking | A less likely neighbourhood is scanned first; costs pages, not correctness | The page finder confirms by handwritten house number. The harness `multi_place` count shows how often this path runs; revisit if the page cap is hit often |
| 15 | ZIP-based Place_Labels follow 2024 ZIPs, not 1950 neighbourhood lines; a few ZIPs straddle neighbourhoods (02118, 02119, 02114) | A label can read `Roxbury` for a street at the South End edge | Labels only tell same-named streets apart; they are never used to pick a district. The Place_Table is hand-editable |
| 16 | House_Number_Anchors from 2024 TIGER ranges may not match 1950 numbering on renumbered Boston streets | Position_Estimate off by a block or more | Block_Rule and Split_Point (1950) anchors win ties; the 300/600 m window and distance ordering absorb a block of error; the page scan confirms |
| 17 | The 6-ED `multi_place` bound and 4-ED `street_position` bound assume the 150-page lookup cap proposed in the page-reader spec and that the page finder scans `candidates` in order and stops at a confirmed house number | Over-cap lookups are cut off before the last ED | Bounds are justified by `page_index.json` medians (Boston 24, Manhattan 33 pages per ED). Needs the page-reader spec to state in-order scanning and the stop rule |
| 18 | The experience spec still has a `needs_disambiguation` button list (its Requirement on match buttons) and fixture scenario, and a map-picker step that asks the visitor to choose | UI would expect a retired Status | Owned by the experience spec: replace with automatic `multi_place` scanning and show `place.label` on the result |
