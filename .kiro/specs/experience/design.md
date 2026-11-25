# Design Document: experience

## Overview

This design adds the user-facing Web_App on top of the two existing back-end specs (`district-resolver`, `page-reader`). It reuses their modules unchanged wherever possible. New server code is limited to:

- three image routes (Strip, Page_Image, Share_Card);
- one form route (`/api/removal`);
- a lookup rate limit;
- two additive result fields;
- a fixture binding.

Everything else is client UI, two offline build scripts (Suggestion_Builder, Map_Builder) and test tooling.

Sources for the visual system: `.kiro/steering/design-system.md` and `docs/design-direction.md` (tokens, fonts, motion). `docs/design-preview/index.html` is used only for layout, type scale and copy tone. Its own colour names (`--night`, `--film`) and its lamp keyframe (opacity down to .93, a 7% change) are not used: Requirement 26.2 caps the flicker below 3%.

### Key design decisions

| Decision | Choice | Why |
|---|---|---|
| Fixture binding | `bindReader(env)` and the resolver route's `buildDeps()` switch to fixture overrides when `env.READER_FIXTURES === "1"` | Route files keep `bindReader(process.env)`, as `tests/reader/bindings.test.ts` requires. One switch point per back end |
| States that the fixture data can't reach | A Fixture_Scenario can hold canned route responses (a "script") | Budget, outage and cap states can't be produced honestly from recorded data with a null model. The real code path is used for `found`, `not_found`, the suppressed line, calibrated geometry, the Withheld_Page and `rate_limited` |
| One image source for masks | Page_Image and Strip routes read the **cached** Page_Geometry (`cache.getGeometry`) | The mask is drawn exactly where the Evidence says the line is. No cached geometry together with a suppressed line makes the page withheld, and no S3 request is made (accepted implicit choice) |
| Cache-served test | Run the existing pure `progress()` and `readPlan()` over cached scans, then check the cached reading and header of each read-plan Page | Reuses the reader's own decision logic, so "cache-served" means the same thing as "the reader will make no model call" |
| Share card data | A cache-only resolve (geocode cache and dataset, no geocoder fetch), then cached scans, `findLineMatches` and cached geometry | The share card needs the ED without a Lookup. See Open points |
| Map and suggestion data | Static files under `app/public/` with hashed names | Free, served from the CDN, loaded on demand |
| Motion | CSS only, plus the Web Animations API for the Page_Viewer's FLIP zoom (keyframes, transitions) | Requirement 26.5; no Motion library |
| New packages | `@playwright/test`, `@axe-core/playwright`, `@testing-library/react`, `@testing-library/dom`, `@testing-library/user-event`, `jsdom`, `lighthouse`, `chrome-launcher` | Requirement 28.11 list. `chrome-launcher` is Lighthouse's own peer |
| Cached-record resolve | The Record server component runs `resolve()` (`lib/resolver/resolve.ts`) with a `fetchGeocode` that rejects, so a geocode cache hit answers with no network and a miss falls through to the client flow | Same cache-only pattern `shareCrop` already uses (design section 12, step 1); no new resolver code |
| Home_Print pipeline | `scripts/build-home-print.ts` (sharp, offline) crops and re-encodes the Home_Print once at build/commit time into `app/public/home/` | Zero runtime cost, deterministic, reuses the `Print_Builder` naming of the requirements glossary |

### Open points for the coordinator (conflicts found, not resolved silently)

1. **Share_Card reads beyond the Reader_Cache and the Suppression_List (Req 17.6).**
   - It must know the ED, and without a Lookup only a resolve gives it. This design reads the resolver's geocode cache, with no network, and fetches one page image from S3 (up to 8 s) to cut the crop. The Reader_Cache holds no pixels.
   - When the geocode cache misses, the card falls back to the text-only card (Req 17.5).
   - Suggested wording for 17.6: "reads only the Reader_Cache, the geocode cache, the Suppression_List and one page image".
2. **Boston fixture page file.** Requirement glossary Fixture_Page_Images names `43290879-Massachusetts-061177-0023.jpg` for ED 15-1029 image 10. The NYC_Boston_Recording key `bos_15-1029_i10` records file `43290879-Massachusetts-170358-0011.jpg`. The fixture image must be the file the recording and the Page_Index give for that page. The implementation task checks this against `data/ref/page_index.json` and uses the recorded file.
3. **Fixture worlds.** The two Fixture_Page_Images and the single Household_Fixture can't show `detected`, `calibrated` and withheld states for persons from one fixed cache, because Geometry_Source and suppressions are per Page. Fixture_Mode therefore has three "worlds", chosen by `READER_FIXTURE_WORLD` (`main`, the default; `calibrated`; `withheld`). The E2E_Suite starts `next start` once per world on one build. All three run in Fixture_Mode, with the same refusal rules.
4. **Lookup window.** The "last 60 minutes" limit of Req 29.1 is counted in six 10-minute buckets, so the effective window is 50 to 60 minutes. This is simpler and atomic on Upstash. An exact sliding window would need sorted sets, which `KvStore` does not have.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    Home[Home / SearchApp] --> Orc[Lookup_Orchestrator]
    Orc -->|POST| R[/api/resolve/]
    Orc -->|POST| L[/api/reader/lookup/]
    Orc -->|POST| S[/api/reader/scan/]
    Orc -->|POST| RD[/api/reader/read/]
    Reel -->|GET| ST[/api/reader/strip/:ed/:file/]
    Ev[Evidence_Figure] -->|GET| LC[/api/reader/line/... existing/]
    Ev -->|GET thumb| PI[/api/reader/page/:ed/:file/]
    PV[Page_Viewer] -->|GET preview, full| PI
    Combo[Suggestion_Combobox] -->|GET once| SI[(public/suggest/index.HASH.json)]
    Map[Then_And_Now_Map] -->|GET on demand| MT[(public/map/ED.HASH.json)]
    Form[Removal_Form] -->|POST| RM[/api/removal/]
  end
  subgraph Server[Next.js route handlers, Node runtime]
    R --> Resolver[lib/resolver/handler.ts]
    L --> Lim[lib/reader/lookupLimit.ts] --> H[lib/reader/handlers.ts]
    S --> H
    RD --> H
    ST --> IMG[lib/images/pageImage.ts]
    PI --> IMG
    OG[record/.../opengraph-image.tsx] --> Share[lib/images/shareCard.ts]
    RM --> Rem[lib/removal/*]
  end
  H & IMG & Share & Rem --> KV[(Upstash KV / MemoryKv)]
  IMG & Share & H --> S3[(NARA S3)]
  Fix[lib/fixtures/*] -.READER_FIXTURES=1.-> H & IMG & Resolver & Rem
```

### Search flow state machine (Lookup_Orchestrator)

```mermaid
stateDiagram-v2
  [*] --> resolving: submit
  resolving --> notCovered: status not_covered
  resolving --> invalid: invalid_request (back to Home form)
  resolving --> disambiguate: needs_disambiguation
  resolving --> notPlaced: not_placed
  resolving --> service: geocoder_unavailable / 429 / net error x2
  resolving --> starting: confident | candidates
  starting --> scanning: lookup 200 with next
  starting --> service: 429 rate_limited / 503
  scanning --> scanning: scan 200 with next (one request in flight)
  scanning --> reading: result + non-empty read_plan
  scanning --> done: result, no read_plan
  reading --> reading: read 200, remaining non-empty (next <=4)
  reading --> done: remaining empty
  done --> record: outcome found | found_unconfirmed
  done --> picker: not_found | incomplete, 2-4 candidates
  done --> notPlaced: not_found, 1 candidate
  done --> service: budget_exhausted (result kept)
  resolving --> cancelled: cancel
  starting --> cancelled: cancel
  scanning --> cancelled: cancel
  reading --> cancelled: cancel
  cancelled --> [*]: back to Home, inputs kept
```

Rules applied to every transition:

- **Retry:** each request gets one retry after 2 s on a network error or HTTP 500, then `network_error`.
- **Timeout:** a 65 s client timeout through `AbortController`.
- **Cancel:** cancelling aborts the controller and bumps a `searchId`. A response that carries an older `searchId` is dropped.
- **Notices** (`cap_pages`, `cap_calls`, `reader_unavailable`, `header_failed`, `budget_exhausted`) are added to `state.notices` and shown with whatever result exists.
- **429:** no automatic retry.

### Implementation groups (each independently testable and visible)

| # | Group | Delivers | Visible check |
|---|---|---|---|
| 1 | Shell, tokens, fonts | `layout.tsx`, `styles/tokens.css`, `Shell`, `Footer`, `FixtureBadge`, grain, surfaces | `/` and a blank Record_Surface page render with fonts and footer |
| 2 | Home + suggestions | `suggest-build.ts`, `suggest.ts`, `Combobox`, `AddressForm`, `TryChips`, doors | Type "74 e 7" and see `74 E 7th St, Manhattan` |
| 3 | Record in Fixture_Mode | fixture binding, Req 9 fields, orchestrator, `RecordView`, `PersonRow`, `EvidenceFigure` (Line_Crop only) | `/record/manhattan/74-E-7th-St` shows 10 persons with crops |
| 4 | Reels | Strip route, `ReadingScreen`, `Reel`, `LedgerLine` | The reel runs over the ED 31-533 strips, then the found line lights up |
| 5 | Page viewer | Page_Image route, masks, withheld, `PageViewer`, thumbnails | Open the line, zoom, mask visible in `main` world, withheld note in `withheld` world |
| 6 | Map | `pipeline/build_map_tiles.py`, `ThenAndNowMap`, re-run Suggestion_Builder for Vanished_Streets | District outline over streets; dashed oxblood segment |
| 7 | Remaining screens and states | `DistrictPicker`, `NotPlaced`, `NotCovered`, `Disambiguate`, `ServiceState`, exhibitions, How it works | Every Fixture_Scenario reaches its screen |
| 8 | Share card | `opengraph-image.tsx`, `shareCard.ts` | `/record/.../opengraph-image` renders a crop |
| 9 | Removal + lookup limit | `/report`, `/api/removal`, `scripts/removals.ts`, `lookupLimit.ts` | Submit the form; 11th new lookup gives 429 |
| 10 | Perf, a11y, e2e | `scripts/e2e.sh`, Playwright, axe, budgets, Lighthouse | Screenshot_Set in `tests/results/tmp/ui/` |
| 11 | Polish: vignette, doors, Home_Print, cached records | `vignetteLuma.ts`, `.doors` breakpoint, `build-home-print.ts`, `<HomePrint>`, `lib/record/cachedRecord.ts`, `RecordView` `rendering` prop, tmp-dir cleanup | `home-default` at 1440 px shows equal Door_Cards and the Home_Print under one light with no scrollbar; a Direct_Load of `/record/manhattan/74-E-7th-St` shows the household with no `/api/*` request |

Group 2 runs before the Map_Builder exists. Without Map_Tiles the Suggestion_Builder classifies every non-current, non-typo 1950 name as Undecided_Street and lists it in its report. Group 6 re-runs the builder with the tiles, and the Vanished_Street flags appear then.

## Components and Interfaces

### File layout (new or changed)

```
app/
  src/app/
    layout.tsx                       CHANGED: fonts, tokens.css, <Shell>
    page.tsx                         CHANGED: Home (server) -> <SearchApp mode="home">
    record/[city]/[slug]/page.tsx    server: heading, metadata, <SearchApp mode="record">
    record/[city]/[slug]/opengraph-image.tsx   Share_Card (also used for twitter:image)
    erased/[hood]/page.tsx           Exhibition_Page (generateStaticParams: west-end, san-juan-hill; revalidate 3600)
    how-it-works/page.tsx            static, figures from baselines at build
    report/page.tsx                  Removal_Form
    api/reader/strip/[ed]/[file]/route.ts      NEW
    api/reader/page/[ed]/[file]/route.ts       NEW
    api/removal/route.ts                       NEW
    styles/tokens.css, styles/base.css
  src/components/                    one folder per component, Component.tsx + Component.module.css
    Shell, Footer, FixtureBadge, Grain, SearchApp, AddressForm, Combobox, TryChips, Door,
    ReadingScreen, Reel, LedgerLine, RecordView, FactsList, HeaderBlock, HouseholdGroup, PersonRow,
    EvidenceFigure, PageViewer (dynamic import), ThenAndNowMap (dynamic import), DistrictPicker,
    NotPlaced, NotCovered, Disambiguate, ServiceState, StreetIndex, Footnotes, RemovalForm, HomePrint
  src/lib/ui/                        browser-safe pure logic (no Node imports)
    orchestrator.ts                  state machine, injected fetch + clock
    recordUrl.ts                     slug encode/decode
    suggest.ts                       query over the Suggestion_Index
    households.ts                    Household_Group grouping, No_Person_Lines, callback sheets
    evidence.ts                      Evidence_Figure choice + captions + alt text
    messages.ts                      fixed texts of every state
    personLabel.ts                   accessible text of a Person_Row
    vignetteLuma.ts                  NEW: pure model of the Lamp_Vignette gradient, for Property 13
  src/lib/images/
    pageImage.ts                     withheld test, masks, strip/thumb/preview/full renders (sharp)
    shareCard.ts                     crop selection for the Share_Card
    homePrint.ts                     NEW: Print_Crop_Box constants, shared by the Print_Builder and its test
  src/lib/reader/
    lookup.ts                        CHANGED: Req 9 fields (units, geometry_source); buildLookupRecord split out
    handlers.ts                      CHANGED: handleLookup calls lookupLimit before startLookup
    lookupLimit.ts                   NEW: Client_Key, cache-served test, bucket counters
    bind.ts                          CHANGED: fixture switch and refusal
    types.ts                         CHANGED: SegmentOut.units, SegmentOut.geometry_source
  src/lib/removal/ validate.ts, store.ts, clientKey.ts (shared with lookupLimit)
  src/lib/fixtures/ mode.ts, bind.ts, scenarios.ts, fetch.ts, script.ts
  src/lib/content/ exhibition.ts (md parser for erased-neighborhoods.md), baselines.ts, assetVersions.ts
  src/lib/record/ cachedRecord.ts    NEW: Server_Rendered_Record build, cache-only resolve + assemble (Req 33)
  scripts/suggest-build.ts           Suggestion_Builder
  scripts/removals.ts                Removal_List_Script
  scripts/budget-check.mjs, scripts/lighthouse-check.mjs
  scripts/build-home-print.ts        NEW: Print_Builder (sharp, offline, deterministic)
  scripts/copy-data.mjs              CHANGED: + erased-neighborhoods.md, content_flags.json, baselines used by How it works
  public/suggest/index.<hash>.json   generated, committed
  public/map/<ed>.<hash>.json        generated, committed; manifest public/map/manifest.json
  public/home/print.avif, public/home/print.webp   generated, committed; each <= 40 KB (Req 32.2)
  assets/fonts/InstrumentSerif-Regular.ttf   OFL, for next/og only
  tests/ui/**/*.test.ts(x)           Component_Tests (jsdom environment per file)
  tests/fixtures/ui/                 scenarios.json, household_31-533_7.json, header_31-533_7.json, pages/*.jpg
  e2e/*.spec.ts, playwright.config.ts
pipeline/build_map_tiles.py          Map_Builder (reuses tiger2.load / index_network)
data/ref/content_flags.json          { "schema_version": 1, "slum_label_verified": true }
scripts/e2e.sh                       build once, start per world, Playwright, budgets, Lighthouse
```

### 1. Shell, tokens, fonts (Req 1, 25.6)

- `tokens.css` declares the nine colours and `--ease: cubic-bezier(.2,.7,.1,1)` on `:root`. A test greps every `*.module.css`, `*.css` and `*.tsx` file for `#hex`, `rgb(` and `hsl(` outside `tokens.css` and fails on any hit (Req 1.1).
- **Fonts:** `next/font/google` with `Instrument_Serif({weight:"400", style:["normal","italic"]})`, `Inter_Tight({variable})` and `IBM_Plex_Mono({weight:["400","500"]})`, all `display: "swap"`. Each exposes a CSS variable (`--f-display`, `--f-text`, `--f-data`). Fonts are self-hosted at build, so there is no runtime font request (Req 1.2).
- **Surfaces:** `<body data-surface="room|paper">` is set by each screen through `<Surface kind>`. The Reading_Room has a `--ink` ground and a `[data-surface="room"]::before` Lamp_Vignette: `radial-gradient(ellipse 62% 78% at 50% -6%, var(--lamp-soft), transparent 55%)`, `height: min(100svh, 1000px)`, pinned to the top of the document (`inset: 0 0 auto 0`). That is a light source, not a decorative gradient. The Record_Surface has a `--paper` ground plus `<Grain>`.
- **Lamp_Vignette, no seam (Req 30).** The gradient's last stop is `transparent 55%` rather than `72%`: by the ellipse's own vertical radius (78% of the box height), the colour is already indistinguishable from `--ink` well inside the box, so a band of at least 22% of the box height along its bottom edge, and a matching margin at its left and right edges, is plain `transparent` (the `--ink` body colour showing through) before the hard clip at `inset`'s edge. There is no edge inside the box where the gradient itself is still visibly non-ink. The box height (`min(100svh, 1000px)`) covers the tallest of the three sampled states (844 px at 390 × 844, 900 px at 1440 × 900, and Home with suggestions open at 390 px, which adds the listbox below the fold and does not grow the hero above it) with margin to spare, so Req 30.2's "ends no sooner than the bottom of the page content" holds for all three without the box needing to track content height. `pure/vignetteLuma.ts` (`lib/ui/vignetteLuma.ts`) models the same four-stop gradient (`0%` lamp-soft, ellipse edge at `78%` of height faded by the browser's radial math, `transparent` from `55%`) as a pure function of `(y, boxHeight)` returning the ink-relative alpha, used by Property 13 below; the component itself still renders the literal CSS, which this module mirrors for the test, not vice versa.
- **`<Grain>`:** an inline `<svg>` with `feTurbulence` (`baseFrequency .9`, 2 octaves) at `opacity: .04`, `aria-hidden` (Req 1.4).
- **Lamp flicker:** `@keyframes lamp-flicker` (`styles/base.css`, `animation: lamp-flicker 16s step-end infinite`) steps opacity `1 → .985 → .975 → .99 → 1` at 0%, 25%, 50%, 75%, each step at most 1.5%, one change every 4 s, inside the 3%-per-second-or-fewer limit of Req 26.2. It is disabled under reduced motion (`animation: none`).
- **Shell:**
  - a skip link to `#main`;
  - `<header>` with the wordmark and nav (How it works, the two exhibitions);
  - `<main id="main">`;
  - `<Footer>` with the credits text of Req 1.7, "Built with Kiro" and the `/report` link;
  - `<FixtureBadge>`, rendered when Fixture_Mode is on (`lib/fixtures/mode.ts`). `Shell` takes `modeAt`: `"request"` (default, `connection()`, so the page is dynamic) or `"build"` (reads the environment while prerendering). Home and How it works use `"build"` so they stay `○` in the `next build` route table; a server that runs in Fixture_Mode must be built in it too (Req 24.7).
  - `<html lang="en">`.
- **Focus:** `:focus-visible { outline: 2px solid var(--lamp); outline-offset: 2px }`. On the paper surface a `box-shadow: 0 0 0 4px var(--sepia)` outer ring is added (Req 25.3).

**Type scale** (from the preview, adapted):

| Element | Size and style |
|---|---|
| Question | `clamp(40px, 7vw, 96px)` display |
| Address heading | `clamp(36px, 5vw, 64px)` |
| Names | 28 px display |
| Body | 16–18 px Inter Tight |
| Refs | 12.5 px Plex Mono, `letter-spacing .08em`, uppercase small caps |

- **Contrast checks:** `--smoke` (#8C8478) on `--ink` is about 5.3:1, so it may be used for text on the Reading_Room. On `--paper` it is about 3.2:1, so secondary text there uses `--sepia` (Req 25.2).
- **Amber usage:** `--lamp` text never sits on `--paper`. The primary button is `--lamp` ground with `--ink` text.

### 2. Suggestion_Builder and Suggestion_Index (Req 3)

`app/scripts/suggest-build.ts` (tsx, offline):

1. **Inputs:** `data/ref/street_names.json` `cities`, `data/ref/aliases.json`, `app/data/{manhattan,boston}.geojson` and `app/public/map/manifest.json` with its tiles, when present. There is no fetch, and a test greps the file for `fetch(`.
2. **Current_Streets** per city: `cities[city]` plus the `new` names of Alias_Table entries.
3. **Street_1950_Names:** every Side of every ED feature of the city, with Mentioning_Districts.
4. **Classify** each 1950 name:
   - If it Street_Matches a Current_Street (existing `streetMatch` from `match.ts`), it is that Current_Street (Req 3.9).
   - Else, if it is a Typo_Name by the glossary rule (existing `similarityRatio` and the Street_Snap threshold constant from `streets.ts`, with the digit rule), it is excluded.
   - Else, if every Mentioning_District has a null Outline or no tile, it is an Undecided_Street.
   - Else it is a Vanished_Street when no tile street whose `normalize(name)` equals its Street_Key has a vertex or segment within 150 m of the district outline. The distance uses the existing `segmentToRingDistance` from `resolver/geometry.ts`.
5. **Write** `app/public/suggest/index.<sha8>.json` and `app/public/suggest/current.json` (`{"file":"index.<sha8>.json"}`). Old index files are deleted. The output is sorted with stable key order and has no timestamp, so it is byte-identical across runs (Req 3.12).
6. **Size:** gzip the bytes. Over 250 KB means exit 1 with nothing written (Req 3.11).
7. **Report** to `tests/results/tmp/suggest-report.json`. It covers counts, the names of each class and a `west_end` list from `data/ref/west_end_streets.json` (kind `street`) with each outcome (Req 3.10, 3.13).

**Format** (one array per city, so the client loads a single file):

```json
{ "v": 1,
  "cities": {
    "manhattan": { "label": "Manhattan",
      "streets": [ ["E 7th St", "e|7|st", 0, "also: ..."], ["Amsterdam Ave", "|amsterdam|ave", 0, ""] ] },
    "boston": { "label": "Boston", "streets": [ ["Chambers St", "|chambers|st", 1, ""] ] } } }
```

Each entry is `[display, matchKey, vanished(0|1), alsoText]`. `matchKey` is `dir|core|type` of the existing `normalize()`, with the ordinal suffix stripped from every digit token of the core (`7th` becomes `7`). An alias pair produces one entry for the Current_Street, with the other name in `alsoText`, plus a second matchKey row pointing at the same display (Req 3.4).

### 3. Suggestion_Combobox (Req 4)

`lib/ui/suggest.ts`, `query(index, text, cityHint?) → Suggestion[]`:

1. **House number:** parse a leading house number with `^\s*(\d+[A-Za-z]?(?:\s*1\/2)?)\s+(.*)$`. The house number is kept verbatim.
2. **Normalize** the rest with `normalize()` (imported from `lib/resolver/streetKey.ts`, browser-safe) and strip ordinals → `q`.
3. **Score** each entry:
   - 0: exact key, or key equal when the query has no direction (`dir` is ignored when `q.dir === ""`);
   - 1: the display name, lower-cased with ordinals stripped, starts with the query text; or the key core starts with `q.core` and the type matches or is empty;
   - 2: the core contains `q.core` as a token prefix.
   - Ties go by city (the city hint first), then alphabetically.
   - Keep 8 (Req 4.2–4.5).
4. **Output** `{ house, street, city, cityLabel, vanished, also }`. The UI composes `"74 E 7th St, Manhattan"`.

**`<Combobox>`** follows the APG 1.2 "list autocomplete" pattern:

- `role="combobox"` on the input with `aria-expanded`, `aria-controls`, `aria-activedescendant` and `aria-autocomplete="list"`;
- a `<ul role="listbox">` of `<li role="option" id>`;
- a polite live region "8 suggestions" (Req 4.7).

| Key | Behaviour |
|---|---|
| Arrow Up / Down | Move the active option, wrapping at the ends |
| Enter | Fill both fields and close; focus stays in the field |
| Escape | Close and keep the typed text |

- **Loading:** the index is fetched on first `focus` (`/suggest/current.json`, then the hashed file). On failure the field stays a plain input (Req 4.11).
- **Privacy:** no other network call. The component never calls `fetch` with the typed text; a component test asserts that the mocked fetch is called with the two static paths only (Req 4.1).
- **Vanished_Label:** the listbox popup is always `--paper` with `--sepia` text, so the oxblood label is legible on it, including on the dark Home screen (Req 4.6).
- **Speed:** the query is a linear scan of about 3–5 k entries with precomputed keys, well under 5 ms. The E2E_Suite measures Req 4.12 with CDP `Emulation.setCPUThrottlingRate(4)` over `e2e/data/suggest-queries.json` (50 queries).

### 4. Address_Form and Home (Req 2)

- **Fields:**
  - street (the Combobox);
  - city/neighborhood (a text input with a `<datalist>` of Coverage_Alias names, which keeps native semantics);
  - submit "Read 1950".
- **Validation** (client, before the Search):
  - an empty street gives an inline error with `aria-describedby`;
  - the city text is mapped through `lib/ui/messages.ts` `cityParam()`: five digits become `zip`, otherwise `city`;
  - an empty city with a selected Suggestion takes the Suggestion's city (Req 2.3–2.6).
  - The server's `invalid_request` errors map onto the same inline slots (Req 15.4).
- **Try_Chips** fill both fields and focus the submit button (Req 2.2).
- **Placeholder:** cycles every 4 s with a `setInterval`, unless `matchMedia("(prefers-reduced-motion: reduce)")` matches (Req 2.7).
- **Doors:** `<Door>` for each Exhibition_Page shows the name, the city and the door sentence from the Exhibition_Text. Its heading is in `--oxblood` on a `--paper` card, since oxblood on ink fails contrast (Req 18.9, 1.5).
- **Equal Door_Cards (Req 31).** `.doors` (`app/page.module.css`) switches from the content-driven `repeat(auto-fit, minmax(...))` track to an explicit breakpoint so the row-vs-stack change happens at exactly 600 px, not wherever two 19rem cards happen to fit: `grid-template-columns: 1fr; @media (min-width: 600px) { grid-template-columns: 1fr 1fr; }`. CSS Grid's default `align-items: stretch` already makes both row items the height of the tallest, with no extra rule needed, since `<Door>` itself sets no fixed or `align-self` height; `.door`'s own `align-content: start` only controls its *children's* packing, not the grid item's own block size. The `home-default` screenshot entry at 1440 px asserts the two card boxes' `getBoundingClientRect().height` differ by less than 1 px (Req 31.3).

### 5. Lookup_Orchestrator (Req 5)

`lib/ui/orchestrator.ts` exports `createSearch(input, deps: { fetch, sleep, now }, onState)`. It is a pure state machine with injected I/O, so the component tests run it without a DOM.

**`SearchState`:**

```ts
type Phase = "resolving" | "starting" | "scanning" | "reading" | "done" | "cancelled" | "failed";
interface SearchState {
  searchId: number; phase: Phase; input: { address: string; city?: string; zip?: string };
  resolve: ResolveResponse | null;
  started: LookupStarted | null;
  progress: Progress | null; inFlight: string[];          // pages of the scan request in flight (reel highlight)
  result: LookupResult | null; notices: Notice[];
  service: ServiceState | null;                           // budget_exhausted | rate_limited | reader_unavailable | source_unavailable | geocoder_unavailable | network_error
  ledger: { ed: string; scanned: number; total: number; sides: string[] } | null;
}
```

**Lookup request:**

- `house_number` and `street` come from the same leading-number regex as the suggestions. When the address has no leading number, the orchestrator sends no lookup and shows the Not_Placed_Screen with the resolver's message.
- `city` is `resolve.city`.
- `eds` are the `candidates.map(c => c.ed).slice(0, 4)`.

**Batching:**

- Scan: exactly `next.pages`.
- Read: `read_plan` in slices of 4, then `remaining` until it is empty (Req 5.2–5.4).

**Persistence:**

- On `found` or `found_unconfirmed`: `history.pushState({}, "", recordUrl(city, address))`, and the `SearchApp` switches to `RecordView` in place (Req 5.9).
- Nothing is written to storage (Req 5.11). A test spies on `Storage.prototype.setItem` and `document.cookie`.

**Direct Record_URL:** `page.tsx` tries `cachedRecord` first (section 18, Req 33); when it returns a record, the whole screen is server-rendered with no client Search. Otherwise the server component decodes the slug and renders the `<h1>` and the facts placeholder exactly as before, and the client starts the same Search with a compact `<ProgressLine>` inside the client-flow reserved household area (Req 5.10, 8.20).

### 6. Record_URL (Req 17.1)

`lib/ui/recordUrl.ts`:

- `encodeSlug(address)`: trim, collapse whitespace, `-` → `--`, space → `-`, then `encodeURIComponent` per character. Case is kept, so the decoded heading reads as typed.
- `decodeSlug(slug)` is the inverse.
- `recordUrl(city, address)` = `/record/${city}/${encodeSlug(address)}`.
- The URL carries no Lookup_Id or person value.

### 7. Reading_Screen, Reel, Strip route (Req 6, 7)

- **`<ReadingScreen>`:**
  - `<LedgerLine>`: `DISTRICT 31-533 · SHEET 9 OF 27 · E 7th St · 1st Ave · …` (Req 6.3);
  - `<Reel>`;
  - a button "Cancel the search";
  - a polite live region updated through a 5 s throttle (Req 6.8).
- **`<Reel>`:**
  - renders `started.eds[current].pages` as `<img width=90 height=480 loading="lazy" decoding="async">` in a CSS-animated track (`transform: translateX`, `animation: reel 40s linear infinite`);
  - **One current strip (Req 6.2).** The lamp is fixed at the horizontal centre of the stage (a `.lamp` radial gradient). A `useCurrentStrip` effect runs one `requestAnimationFrame` loop that reads the rectangles of the first two frames (their distance is the pitch) and the stage, finds the frame nearest the stage centre and moves `data-current` to it with `setAttribute`, so React does not render on each step. The current frame has the lamp glow (`box-shadow 0 0 26px 4px var(--lamp-soft)`), a `--lamp-soft` wash and full opacity; every other strip is at `opacity: .45`, with a 300 ms transition. The loop does not run under reduced motion;
  - pages in `inFlight` get a `data-lit` attribute, drawn as a small `--lamp` tick (18 × 3 px) above the frame, in the film edge, with no border and no glow;
  - when the scan ends with matches, the animation pauses where it is, and the current strip stays the one under the lamp;
  - under reduced motion it is a static wrapped stack with no lamp and no current strip, and only the ticks (Req 6.9);
  - `onError` swaps in an empty `<span>` of the same size (Req 6.10).
- **Hero collapse (Req 2.8, 6.11).** `<HeroIntro>` (client) wraps the eyebrow, heading and lede of Home and reads `running` from `useSearch()`. While it is true the wrapper has `data-collapsed`, `inert`, and a CSS transition of `grid-template-rows` 1fr → 0fr, `margin-bottom` (takes back the hero's row gap) and `opacity`, all 400 ms with `--ease`; the hero's top padding shrinks with it (`.hero:has([data-collapsed])`). It returns when `running` becomes false (cancel, or an error that ends the Search). Under reduced motion the transitions are `none`. The form state stays in `AddressForm`; nothing is lifted. `scripts/screens.ts` checks, for the `reading` states (`reelInViewport`), that the bottom edge of `[data-reel]` is at most the viewport height at 390 × 844 and 1440 × 900, and fails the entry otherwise.
- **Found moment:** when the first read response has a `detected` person, that person's Line_Crop is shown in a `--lamp` outlined frame for 900 ms before the record transition (Req 6.6). The pause is skipped under reduced motion.
- **Strip route** `GET /api/reader/strip/<ed>/<file>?g=<GEOMETRY_VERSION>&s=<supVersion>`:
  1. Bind with `bindReader(process.env)` (fixtures included).
  2. Run `pageIndex.page(ed, file)`; if it is missing, return 404 `not_found` with no S3 request.
  3. Load suppressions (a failure gives 503) and the cached geometry, then apply `withheld(page, suppressions, geometry)`. A withheld page gives 410 `withheld` with `no-store` (Req 7.7).
  4. Run `fetchPage(page, { timeoutMs: 8000, maxAttempts: 1 })`. A failure gives 502 `source_unavailable` with `no-store`.
  5. `renderStrip(bytes, geometry, suppressedLines)`:
     - sharp `extract` of `BOX_STRIP` = [5, 17, 13, 52]%, so x runs from 5% to 18%, inside the Name_Side_Limit;
     - masks composited (see 9);
     - grayscale, resized to height 600, JPEG quality 55;
     - if the result is over 20 KB, re-encode at quality 40, then height 480.
  6. Return the JPEG with `Cache-Control: public, max-age=31536000, immutable` and `nosniff` when `g` and `s` are current, else `no-store`. This mirrors the existing Line_Crop route.

### 8. Record_Page (Req 8, 10)

**Component tree:**

```
<RecordView result resolve address>
  <AddressHeading>  h1 address as submitted + Vanished_Address_Label + resolver message (8.19)
  <StatusBanner>    found_unconfirmed statement (8.13), notices, service states with partial results (16.1–16.8)
  <FactsList>       dl: CITY, DISTRICT, SHEET S · LINES a–b per segment, DATE as written (8.1)
  <HeaderBlock>     (Withheld_Page: the caption and name as text, no image) Header_Crop img + "The enumerator signed the sheet: NAME" (8.2, 8.3, 16.8)
  <CallbackNote>    (8.16)
  for match: <MatchSection>  street_note + written_streets (8.12)
     for group of households(match): <HouseholdGroup label=unit>   (8.4)
        for person: <PersonRow> + <EvidenceFigure>                 (8.5–8.11, 10.x)
     withheld statement (8.14), No_Person_Lines (8.15)
  <ThenAndNowMap> (dynamic)   <SidesText>
  <ReportLink "Report an error or request removal">               (8.18)
```

**`lib/ui/households.ts`:**

- `groupHouseholds(segment[]) → { label: string | null, persons: PersonOut[] }[]` implements the Household_Group rule over the lines of all segments of one match, in segment then line order. It uses `segment.units`. Lines before the first unit form the group labelled `null`, shown as "unit not written".
- `noPersonLines(segment)`: the lines from `first_line` to `last_line` minus the person lines and `suppressed_lines`, only when `status` is `read` or `no_persons`.
- `callbackSheets(segments)`: segments whose `header.sheet_number` matches `^\d+$` with a value of 71 or more.

**`<PersonRow>`:**

- **Renders when** `validPerson(p)`: `evidence.ed`, `evidence.file` and an integer `evidence.line` 1–30 are present. Otherwise it returns `null` (Req 8.10). This is the single gate. `RecordView` filters through it before counting, so the summary counts and the screen-reader text match what is shown.
- **Name:** `Surname, Given` in the display font, or "illegible" when `legibility === "illegible"`.
- **Notes:** ditto and unclear notes (Req 8.6–8.8).
- **Fields:** a `<dl>` of exactly relationship, age, birthplace, occupation and industry, with empty fields omitted. `sex` is not shown; it is not in the Req 8.5 list. No other field is read from the object: the component destructures exactly these keys (Req 8.9).
- **Accessible text:** a visually hidden `<p>` from `personLabel()` (Req 25.5).
- **Develop effect:** the CSS animation `develop` runs opacity .35 → 1 over 500 ms with `var(--ease)` and `animation-delay: calc(var(--i) * 60ms)` (Req 8.11).

**`<EvidenceFigure>`**, decided by `lib/ui/evidence.ts` `chooseEvidence(ev, segment, withheld)`:

| Condition | Shows | Image size |
|---|---|---|
| Page withheld (segment `geometry_source` not `detected` and any suppressed line on the page, known at render time) | the text reference `SHEET S · LINE N · DISTRICT ED` only, no `<img>`, no button, no note: `chooseEvidence` returns `note: null`. The Withheld_Note is shown once per sheet by `<MatchSection>` (`withheldSheets()`, a `[data-withheld-sheet]` block with the caption `Sheet S · lines A–B` at the top of the sheet's part, where a calibrated sheet's thumbnail would be) (Req 10.9) | — |
| A page that answers 410 after the record was rendered (the `withheld` flag) | Withheld_Note on that row, no `<img>` | — |
| `evidence.geometry_source === "detected"` | `line_crop_url`, caption `SHEET S · LINE N` | `width=800 height=60` (the crop is 1600 px wide, aspect from the band; CSS `aspect-ratio` fixed at 40:3 with `object-fit: contain`) |
| `calibrated` | the row shows its text reference `Sheet S · line N` and a "See it on the page" button, no image. The Name_Side_Thumbnail `/api/reader/page/<ed>/<file>?size=thumb&g&s` (`width=144 height=360`) is shown once per sheet by `<SheetThumbnail>` at the top of the Match_Section, with the caption `Sheet S · lines A–B (line numbers are printed in the left margin)` | no image in the row |

- A `detected` figure is a `<button aria-label="Open sheet S, line N on the page">` (Req 10.3). The `calibrated` button reads "See it on the page" and is named "See it on the page: sheet S, line N" so its name contains its text. The thumbnail button is named "Open sheet S on the page, lines A–B". All three call `onOpen(evidence)`; a calibrated opening has no Line_Outline.
- **Phones (< 600 px):** the Line_Crop is 52 px high (`width = 52 × 40/3`) inside a `.scroller` with `overflow-x: auto`, `scroll-snap-type: x mandatory` (the button snaps to `start`) and a `mask-image` fade over the last 28 px. The focus ring of the button sits inside the frame (`outline-offset: -4px`), so the frame does not clip it. From 600 px the frame is the column.
- **Alt text** from `evidenceAlt(person)`: `Line N: SURNAME, GIVEN, RELATIONSHIP, age AGE, born BIRTHPLACE`, built from those Person_Record fields only (Req 10.5).
- **Errors:** an image `onError` triggers one `fetch(src, {method:"HEAD"})` to read the status. 502 shows the retry text; 410 shows the Withheld_Note on that row, since no sheet note was rendered for the page (Req 10.7, 10.9).
- **Low confidence:** `match.low_confidence` adds one line per Match_Section, `SHEET S[, SHEET T] · address read with low confidence`, above the households. It is a property of the match, so no figure carries it (Req 10.8).

**Withheld flag:** the client cannot see the Suppression_List. The Record server component passes `suppressionVersion` only. The record therefore uses two signals: a segment whose `suppressed_lines` is non-empty and whose `geometry_source !== "detected"` is withheld at render time; any other page that answers 410 becomes withheld on error. Both paths request no further image of that page.

**Asset versions:** `lib/content/assetVersions.ts` returns `{ g: GEOMETRY_VERSION, s: sha256(suppressions.json).slice(0, 8) }` on the server. Home and the Record page pass it to the client as a prop. Strip and page URLs carry both values.

### 9. Page_Image route and masking (Req 11, 12, 22.5, 23)

`GET /api/reader/page/<ed>/<file>?size=thumb|preview|full&g&s` → `lib/images/pageImage.ts`.

```ts
export const NAME_SIDE_LIMIT = 0.525;
export function withheld(page, sup: SuppressionSet, geo: PageGeometry | null): boolean
  // some line 1..30 with suppressionKey(page.ed, page.file, line) in sup  AND  (geo === null || geo.source !== "detected")
export function maskRects(page, sup, geo, W, H): PixelBox[]
  // detected only: for each suppressed line, band top..bottom over x 0..W (full width); header suppressed: BOX_HEADER box
export async function renderPage(bytes, size, rects): Promise<Uint8Array>
```

**Order of work:**

1. Look up the page index: a missing page or a bad size gives 404.
2. Load suppressions: a failure gives 503 `reader_unavailable`, with no image (Req 12.9).
3. Get the cached geometry, then run `withheld`. True gives 410 `withheld` with `no-store`, for every size and with no S3 request.
4. Run `fetchPage` (8 s, one attempt): a failure or decode error gives 502 with `no-store`.
5. Decode, composite the `--paper-2` (`#E9E1D2`) rectangles at full resolution before any resize, then resize and encode:

| Size | Region | Long edge or height | JPEG quality |
|---|---|---|---|
| `preview` | Whole page | ≤ 1600 px long edge | 70 |
| `full` | Whole page | ≤ 4000 px long edge | 80 |
| `thumb` | x 0 to `floor(W × 0.525)`, full height | 360 px high | 60 |

**Headers:** `public, max-age=31536000, immutable` when `g` and `s` are current, else `no-store` (Req 12.6). A new suppression changes `s`, so old URLs fall out of use. The immutable copies already in caches are not served by any current page, because every rendered URL carries the new `s`.

**Line_Crop route (existing):** it already returns 404 for a suppressed line and crops 6%–52.5% (`xRightPct`). The Withheld_Page rule changes nothing there, because `renderLineCrop` uses the geometry it detects. The Line_Crop box is `lineCropPixelBox` = `bandPixelBox` with `right` clamped to `floor(W × 0.525)`, so a band that ends at 52.5% is not rounded outward one pixel past the limit at any width (Req 23.1). Property 1 checks `lineCropPixelBox` strictly. `bandPixelBox` itself still rounds outward (it is also the mask band, which is full width).

**`<PageViewer>`:**

- It is loaded with `next/dynamic` on first activation (Req 27.6).
- It is a native `<dialog>` opened with `showModal()`, which gives the focus trap and Escape. Focus returns to the opener on `close` (Req 11.6).
- The accessible name comes from `aria-labelledby` pointing at "District ED · sheet S · line N".
- It renders an `<img>` inside a transform container. Pan and zoom are custom (pointer events, wheel, pinch through two pointers, keys `+ - 0` and the arrows), with the scale clamped from 1 to 6. The `full` image is swapped in when `scale × fitWidth > 1600` (Req 11.1, 11.4, 11.5).
- **Outline:** for `detected` evidence, an absolutely positioned `<div>` at `line_box_pct` with a 2 px `--lamp` border, and the view centred on it. For `calibrated`, no outline and the Calibrated_Caption instead (Req 11.2, 11.3).
- **Transition (Req 11.7):** a FLIP zoom from the line into the page, with no View Transitions API and no crossfade. `open(req)` measures the crop's box (`req.source`), shows the dialog with `data-pending` (laid out, `visibility: hidden`, backdrop clear), waits for the `preview` (at most 700 ms), and measures the band's final box (the `[data-line-outline]` rect, or, for a page with no outline, the top-left 52.5% of the page at the crop's aspect). `flipFrom(crop, band, layer)` (`lib/ui/pageViewer.ts`) returns the layer's start transform: uniform scale = crop width / band width, translated so that the band's centre lies on the crop's centre (the layer is the stage, `transform-origin: 0 0`). Then it runs, with `element.animate` for `FLIP_MS` = 450 ms and the computed `--ease`: the stage from that transform to `none` (fill `backwards`), the dialog's `::backdrop` and the bar and footer from opacity 0 to 1. The stage's clip scales with it, so the page appears as a window around the crop that opens to the full stage. Close runs the same backwards with fill `forwards` to the crop's current box, then hides the dialog. Under `prefers-reduced-motion`, or when the crop has no box, nothing animates. The screenshot script's `viewer-opening-{0,120,240,450}-1440` entries click an opener after a 900 ms hover and pause every document animation 0, 120, 240 and 450 ms after the click (`clickFreeze`).
- **Errors:** 502 shows the retry text and a button. 410 shows the Withheld_Note and no retry (Req 11.9, 11.10).
- **Credit and link** to the Evidence `image_url` (Req 11.8).
- **Preload (Req 11.11).** `usePageViewer` gives openers `onPreload(evidence | null)`: a mouse `pointerenter` or a `focus` passes the evidence, `pointerleave` or `blur` passes `null`. `lib/ui/dwellPreload.ts` (`createDwellPreloader`) starts the work only after 150 ms of dwell, cancels it when `null` arrives first, and runs at most one preload at a time (a dwell that ends while one is in flight is dropped; a preload that does not settle in 10 s is given up). The work is the viewer chunk and the `preview` image. A click loads what it needs by itself.

### 10. Map_Builder and Then_And_Now_Map (Req 13)

**`pipeline/build_map_tiles.py`** (Python, reuses `tiger2.load(county)`, which already parses the edges and featnames zips):

- **Scope:** for each ED with a non-null outline in `data/outlines/*.geojson`, take its **Frame_Box** (`frame_box`): the outline's bbox grown about its centre to at least 500 m across or 1.6 times its size when larger (each way), never less than 150 m beyond the outline on a side, then widened on the short side to keep height/width in [0.6, 1.2]. Lengths are in degrees of latitude (lon times cos of the middle latitude), the same arithmetic as `makeFrame` in `lib/ui/mapGeometry.ts`, so the browser's frame of one district is exactly the box its tile was clipped to (a test projects the tile's bbox through `makeFrame`).
- **Edges kept:** those with MTFCC `S1100`–`S1740` (roads), `R1011` (rail) and `H*` (water edges as hairlines), clipped to the bbox.
- **Simplification:** Douglas–Peucker at 2 m. A tile still over 30 KB gzip is rebuilt with the tolerance raised in steps (2, 3, 4.5, 7, 10 … m), and from the second step on pieces shorter than the tolerance are dropped; only the largest districts need it (3 of 3103 tiles).
- **Quantization:** to a 4096 grid over the bbox, delta-encoded.
- **Output:** `app/public/map/<ed>.<sha8>.json` plus `manifest.json` (`{ "<ed>": "<file>" }`), written with sorted keys and fixed float formatting. It is deterministic (Req 13.3).
- **Limits:** if any tile is over 30 KB gzip or the total is over 20 MB, exit 1 and print the 10 largest files (Req 13.2).
- **Tests:** `tests/test_map_tiles.py` on a synthetic network: the frame rule, one tile per outlined ED, byte-identical output across runs and input orders (Req 13.3), the tolerance step, the limits.

**Tile format:**

```json
{ "v": 1, "ed": "31-533", "bbox": [-73.987, 40.722, -73.979, 40.728], "q": 4096,
  "streets": [ { "n": "E 7th St", "c": 1, "l": [[x0, y0, dx1, dy1, ...]] } ] }
```

`c` is the street class: 0 primary/secondary (S1100, S1200), 1 local (S1400), 2 other road, 3 rail, 4 water.

**`<ThenAndNowMap>`** (a client component, dynamic):

- It fetches the manifest and then only the tile of the shown ED or EDs (Req 13.4).
- It draws an SVG with an equirectangular projection scaled by `cos(lat)`, `viewBox` 0 0 1000 1000 × aspect, and fixed `width`/`height` attributes.
- **Strokes:** `--sepia` at widths 1.2, 0.7, 0.5, 0.5 dashed and 0.6 by class (Req 13.5).
- **Outline:** `Candidate.geometry` filled with `--lamp-soft`. The stroke is `--sepia` 1.5 px with a `--lamp` 3 px under-stroke. `--lamp` alone on paper is about 1.7:1, below 3:1, so the sepia edge carries the contrast and the lamp carries the meaning (Req 13.6, 1.6).
- **Address:** a `map_position` point gets a dot and a label. A segment with `address_exists_today === false` is a dashed `--oxblood` path with the Vanished_Address_Label (Req 13.7–13.9).
- **No geometry:** with a null geometry, a text block with the Sides and the fixed sentence replaces the SVG (Req 13.10). This block is the only place the Sides of that district appear: `RecordView` passes only districts with a geometry to `<SidesText>` below the map, so the Sides are never shown twice.
- **Frame (Req 13.13):** `makeFrame(points)` of the outlines and the address uses the Frame_Box rule above, with a 1000-unit-wide viewBox.
- **Street_Labels (Req 13.14):** `lib/ui/mapLabels.ts` (`placeLabels`, pure). Candidates are the road streets (class 0 to 2) of the loaded tiles with a name, merged by name. Order: the streets that match a Side of a shown district (`normalize` Street_Key: same core, and the same direction and type unless one is missing, so "E. 54th" matches "E 54th St"), in the order of the Sides; then by class, longer first, then by name. Each is set once, at the first of five positions along its longest line whose straight run is as long as the text (text width = characters × 0.72 em), whose bend stays within 0.6 em, which lies wholly inside the view (6 units in), and whose rotated box (separating-axis test, 4 units of gap) overlaps no placed label and no obstacle. The obstacles are ONE collision list (`collisions` in `ThenAndNowMap.tsx`), built in this order: the boxes of the address mark with its callout and of a vanished segment's label; then the ED labels, each tried at its district's centre and then on rings around it, kept off everything already in the list, and left out when no spot is free; the Street_Labels then avoid the whole list. So an ED label never sits on the address mark or its callout. At most 10 labels. The text is an SVG `<text>` in IBM Plex Mono `all-small-caps`, `--sepia`, with a paper halo, `aria-hidden`; its font size is 11 CSS px divided by the plate's shown width times 1000, so it keeps its size on a phone (the map reads its width with a `ResizeObserver`).
- **Legend:** "1950 district outline" (amber swatch), "Today's streets" (hairline), and "Address" when the address is marked (plus the vanished segment when drawn).
- **Accessibility:** `role="img"`, `aria-label="1950 district ED, bounded by …"`, and a legend `<ul>` (Req 13.11, 13.12).

### 11. Other screens (Req 14, 15, 16, 18, 19)

- **`<DistrictPicker>`:**
  - one map with all candidate outlines, each with a text label;
  - a `<ul>` of buttons, each with the ED, its Sides and "Try reading again" when `unchecked_pages` names that ED (a second button with the accessible name "Try reading again: district ED"; it calls `start({ …input, ed })`, and the orchestrator keeps only that ED among the Lookup's candidates);
  - `pickerOf(state)` (`lib/ui/picker.ts`) decides whether it is shown: phase `done`, outcome `not_found` or `incomplete`, no match, 2 to 4 Candidates; `SearchApp` renders it in place of the hero (home) or of the Record (record mode);
  - a Candidate with no outline is not drawn; its list item says "This district's outline couldn't be rebuilt…" and its Sides appear once, in the list;
  - `aria-pressed` on the selected item, and the matching outline gets `data-selected` (a thicker sepia stroke);
  - the why-sentence from `messages.ts` (Req 14).
- **`<NotPlaced>`, `<NotCovered>`, `<Disambiguate>`:** follow Req 15 texts from `messages.ts`. `NotPlaced` shows ONE lead (`notPlacedLead`): the Resolve_Response message without its opening sentence "We couldn't place this address." (the heading says it), or, when nothing remains, `NOT_PLACED_TEXT.defaultReason` (outside the districts covered, or not found on the pages read). `Disambiguate` buttons start a new Search with `{ address, zip: match.zip }`.
- **`<ServiceState kind>`:** one component and one message table. `budget_exhausted` computes the next UTC midnight with `Intl.DateTimeFormat` in the visitor's zone. It renders above any partial result (Req 16).
- **Exhibition_Page** (`erased/[hood]/page.tsx`, a server component):
  - **Text:** `lib/content/exhibition.ts` parses `data/erased-neighborhoods.md`, copied by copy-data, into `{ intro: Para[], footnotes: { n, text, url }[], further: Link[], door: string }`. Footnote markers `[^n]` become `<sup><a href="#fn-n">`.
  - **Slum label:** when `content_flags.json` has `slum_label_verified !== true`, the parser drops the paragraph sentence that equals the Slum_Label_Sentence and any footnote referenced only by it (Req 18.10, 18.11). The Slum_Label_Sentence is an attributed statement with no quotation marks, so the parser splits sentences on the full stop and the footnote markers only and does no quotation handling. The committed flag is `true`; the parser takes the flag as an argument (`parseExhibition(md, hood, flags)`), so tests set it without editing the file. Footnotes are numbered by first reference in the kept text. The door sentence is the last sentence of the first paragraph that carries a footnote marker, shown without its markers.
  - **Street_Index:** the streets are the union of the Sides of the hood's Showcase_EDs (`data/ref/showcases.json`), minus the names that `nonStreetReason` rejects (`lib/ui/nonStreet.ts`, the one rule list shared with the Suggestion_Builder, which re-exports it), sorted, shown in title case (`titleCase`) in 1, 2 or 3 CSS columns (390 px, 640 px, 960 px). House numbers come from `bindReader(process.env)` → `cache.getScans` for every page of those EDs → the existing `interpretPages` with context → for each line with a written house, `streetMatch(effective, street)` → sorted unique house numbers → links `recordUrl(city, "N Street")`. With no cached scan, the fixed sentence and one compact row per ED are shown, "District 15-168 · Bounded by Green, Chardon, Cambridge, Lynde", from `boundedBy(description)`, never the raw description (Req 18.4–18.8).
  - **Caching:** `export const revalidate = 3600`. In Fixture_Mode the fixture cache serves it.
  - **Display:** no motion classes; the component test asserts the absence of `animation` and `transition` declarations in its module CSS (Req 18.3). It shows no persons.
- **How_It_Works_Page:**
  - `lib/content/baselines.ts` reads `tests/baselines/reader_baseline.json` and `tests/baselines/resolver_runtime.json`, copied by copy-data, at build time;
  - it returns `{ label, count, total, source }[]` (house numbers; names = surname_close + given_close of the Sonnet households; per city the addresses whose district was found, from `counts` of `resolver_runtime.json`, and those placed in a single district, `status` `confident` with `hit`; and the confident placements that were wrong, from `results`). The page shows count, total and share in the table and names the source files once in a footnote; a missing figure fails the build (Req 19.2);
  - the rest is static prose (Req 19.1, 19.3–19.5).

### 12. Share_Card (Req 17)

**`record/[city]/[slug]/opengraph-image.tsx`:**

- `size` = 1200 × 630, `contentType` = `image/png`.
- It returns an `ImageResponse` with `headers: { "cache-control": "public, max-age=86400" }`.
- Font: `assets/fonts/InstrumentSerif-Regular.ttf`, read through `readFile` (as in the Next 16 docs).
- `page.tsx` `generateMetadata` sets the title and `twitter.card = "summary_large_image"`. Next adds the og/twitter image tags from the file convention (Req 17.2).

**`lib/images/shareCard.ts`, `shareCrop(city, address, deps)`:**

1. Decode the slug and run `handleResolve` with the geocode cache and a `fetchGeocode` that rejects (cache-only). Anything other than `confident` or `candidates` gives `null`.
2. Look up the cached scans of the candidate EDs' pages (`cache.getScans`), then run `interpretPages` and `findLineMatches` (existing) for the house and street. No match gives `null`.
3. Take the first `exact` match segment whose page has a cached geometry with source `detected`. The crop rectangle runs from the band top of `first_line` to the band bottom of `last_line` (at most 6 lines), x 6%–36% (`SHARE_CROP_LIMIT`, the Share_Crop_Limit; strict: `right = floor(W × 0.36)`). The card travels without its context, so the crop ends before the race column. The Line_Crop, strip and thumbnail keep the Name_Side_Limit because the Record_Page shows them beside context, under the owner's rule that race appears only inside the original page image.
4. If any line in that y-range is suppressed, or the page's header is suppressed and the crop overlaps `BOX_HEADER`, return `null` (Req 17.5).
5. Run `fetchPage` (8 s, one attempt), extract, grayscale and resize to 1200 wide. Any failure gives `null`.

A `null` result renders the text-only card on `--ink` (Req 17.5). The title is drawn from `cardDisplayTitle(address)`: the address and " in 1950?" are joined with U+00A0, so the line wraps only after "at". `titleSize` takes the tier by length and then shrinks the size until the longest unbreakable run fits the text width (960 px on the text-only card, 340 px beside the print; average advance 0.44 em, minimum 24 px). The page and metadata titles keep ordinary spaces. The card's JSX holds only the title, the product name and the image. No typed name appears (Req 17.3). It makes no model call and starts no Lookup (Req 17.6).

### 13. Removal flow (Req 20–22) and lookup limit (Req 29)

**`lib/removal/clientKey.ts`:**

```ts
export function clientIp(req: Request): string   // x-real-ip, else first x-forwarded-for entry, else "unknown"
export function clientKey(ip: string, secret: string): string  // HMAC-SHA-256 hex, node:crypto
```

**`/report` page:**

- A server component reads `searchParams` (`url`, `ed`, `file`, `line`, all prefilled) and renders `<RemovalForm>` with native controls:
  - a `<fieldset>` of radios for remove or error;
  - inputs and a textarea with `maxLength`;
  - a hidden honeypot `website` field with `tabIndex=-1`, `autocomplete="off"` and a visually hidden wrapper.
- It submits with `fetch` JSON and maps errors to fields. The 90-day text sits above the button (Req 20).
- The person report action links to `/report?url=&ed=&file=&line=`.
- No owner email appears anywhere.

**`POST /api/removal`** (`lib/removal/validate.ts`, `store.ts`):

- **Request checks:** method, `application/json`, and an 8,192-byte body limit (reusing the reader's `readLimited` pattern) (Req 21.1).
- **Field rules:**
  - `type` is `remove` or `error`;
  - `url` is 1–300 characters and starts with `/record/`, or is a free-text address of 1–300 characters;
  - `ed`, `file` and `line` are all present or all absent, and when present they must be in the Page_Index with line 1–30;
  - `message` is ≤ 2000 characters;
  - `contact` is ≤ 200 characters;
  - `website` is the honeypot.
- A non-empty honeypot returns 202 and stores nothing (Req 21.4).
- **Rate limits**, checked before storing:
  - `rm:v1:rl:<clientKey>:<floor(now/600s)>` (get) of 5 or more gives 429;
  - `rm:v1:day:<YYYY-MM-DD>` (get) of 100 or more gives 429.
- **Store:**
  - `n = incrBy("rm:v1:day:<day>", 1, 90d + 1d)`;
  - `set("rm:v1:req:<day>:<n>", json, 90 × 86400)`, holding `{ v: 1, id: randomUUID(), created, type, url, ed, file, line, message, contact }`;
  - `incrBy(rl key, 1, 600)`.
  - Return 202 `{ "ok": true }` with no identifier (Req 21.2, 21.5, 21.6).
- **Unavailable:** no `REMOVAL_HASH_SECRET` or a store error gives 503 (Req 21.7).
- **Logs:** `{ code, ms }` only (Req 21.8).
- The route reads `process.env` itself, like the resolver route, and builds the store through the same `upstashCredentials` and `MemoryKv` rule as `bindReader`. In Fixture_Mode it uses an in-memory store.

**`scripts/removals.ts`** (tsx, reads `UPSTASH_*` or `KV_REST_API_*` from the environment, no model):

- **list:** for each of the last 91 days, get the day counter, `mget` the request keys and print them oldest first (Req 22.1).
- **`--approve <id>`:** find the request by `id` and print `{"ed":…,"file":…,"line":…}`. It edits no file (Req 22.2).
- **`--delete <id>`:** `set(key, "", 1)`, which expires it at once, since `KvStore` has no `del` (Req 22.3).

**Lookup limit** (`lib/reader/lookupLimit.ts`, called at the top of `handleLookup` after validation and before `startLookup`):

```ts
export async function admitLookup(req: Request, v: LookupRequest, deps: ReaderDeps & { secret?: string }): Promise<"ok" | "rate_limited" | "unavailable">
  1. record = buildLookupRecord(v, deps)             // pure part split out of startLookup; nothing stored
  2. inputs = { scans: (await loadLookupInputs-like getScans), attempts: {}, counters: zero }
  3. p = progress(record, inputs)
     cacheServed = p.next === null &&
       every page of readPlan(p.matches, record.request.eds) has cache.getReading != null
       and (cache.getHeader != null or header suppressed)
  4. cacheServed -> "ok"   (no counter read or written, 29.3)
  5. no secret -> "unavailable" (503, 29.5)
  6. key = clientKey(clientIp(req), secret); buckets b-5..b (b = floor(now/600s)):
     sum(mget("rd:v1:rl:lookup:<key>:<bi>")) >= 10 -> "rate_limited" (429, no S3, no model, no Lookup, 29.1)
  7. incrBy("rd:v1:rl:lookup:<key>:<b>", 1, 3900) -> "ok"
```

- `startLookup` then uses the same `buildLookupRecord`, so the record checked is the record stored.
- `secret` reaches `ReaderDeps` through `bindReader` as `env.REMOVAL_HASH_SECRET`. It is a new optional field, so the existing handler tests that don't set it keep working through Cache_Served_Lookups. New-lookup tests set it.
- In Fixture_Mode the store is the in-memory one, so the same code path is used (Req 29.6). The `rate_limited` scenario uses a street whose ED has no fixture scans, and the fixture boot pre-seeds the counters of the fixture client key (`127.0.0.1` with the fixture secret `fixture-only-not-a-secret`) with 10 for that scenario. The fixture client key adds the request's street, so only that scenario is limited.

### 14. Additive reader fields (Req 9)

- `types.ts`: `SegmentOut` gains `units: { line: number; unit: string }[]` and `geometry_source: "detected" | "calibrated" | null`.
- `lookup.ts`: `assembleResult` already interprets each page (`interpretPages` returns `entries` after `unitSplit` and `applyApartmentRule`). It passes the entries of each segment's page into `buildSegment`, which emits `units` for the lines in `first_line..last_line` with a non-empty `unit.trim()`, minus `suppressed_lines` (Req 9.5).
- `geometry_source` is the Geometry_Source of the cached Page_Geometry; when none is cached and a reading of the Page exists it is `calibrated`; otherwise `null` (Req 9.2).
- No existing field changes. The existing reader tests and `eval:reader` run unchanged (Req 9.3, 9.4).
- The orchestrator treats a missing `units` as `[]`, so old cached client bundles keep working.

### 15. Fixture_Mode (Req 24)

**`lib/fixtures/mode.ts`:**

```ts
export type FixtureMode = "off" | "on" | "refused";
export function fixtureMode(env): FixtureMode  // READER_FIXTURES==="1" ? (VERCEL_ENV==="production" ? "refused" : "on") : "off"
```

**`bindReader(env)`:**

- `refused` → `safeLog({ code: "fixture_refused" })` and `{ ok: false }`, so every reader and image route answers 503 `reader_unavailable` (Req 24.2).
- `on` → `bindReader(sanitizedEnv, fixtureOverrides(world))`:
  - `sanitizedEnv` drops `ANTHROPIC_API_KEY` and the Upstash variables, so the model is `null` and the store is memory (Req 24.1);
  - `fixtureOverrides` supplies `memoryStore` (seeded), `fetch` (fixture fetch), `suppressions` (per world) and `now`.

The resolver route's `buildDeps` and `/api/removal` apply the same `fixtureMode`. The resolver gets a read-only `FileGeocodeCache` of `tests/fixtures/geocode_cache.json`, copied as `app/data/geocode_cache.json`, and a `fetchGeocode` that rejects.

**Seeded fixture cache** (`lib/fixtures/bind.ts`, built once per process):

- **Scans:** every page in `tests/baselines/pages_haiku_nyc_boston.json`, through the existing `parseScan`, is put into the cache with `cache.putScan` under its real key. Every other page of each scenario ED gets `{ v: 1, entries: [] }` (Req 24.3, 24.4).
- **ED 31-533 sheet 7:** the Household_Fixture through `putReading` and the Header_Fixture through `putHeader`.
- **Geometry:** in world `main`, it is computed at boot from the fixture image with `computeGeometry` (expected `detected`, Req 24.11). In worlds `calibrated` and `withheld` it is `calibratedGeometry()`.
- **Suppressions:**
  - `main`: one line of sheet 7 outside lines 1–10, within the segment of the `suppressed` scenario's house number. That house number is chosen from the recording during implementation and recorded in `scenarios.json`.
  - `withheld`: a line of sheet 7 within 1–10, which makes the page withheld.
  - `calibrated`: none.
- **Fixture fetch:** maps `pageUrl(folder, file)` of the two Fixture_Page_Images to the local bytes. Any other URL resolves to `new Response(null, { status: 503 })`, so routes answer 502 (Req 24.10). No socket is opened.

**Fixture_Scenarios** (`app/tests/fixtures/ui/scenarios.json`):

```json
{ "v": 1, "scenarios": [
  { "id": "found", "world": "main", "address": "74 E 7th St", "city": "Manhattan",
    "resolve": { "...": "canned ResolveResponse, ED 31-533 confident, geometry from manhattan.geojson" } },
  { "id": "budget_exhausted", "world": "main", "address": "…", "city": "Manhattan",
    "resolve": { "...": "…" }, "script": { "lookup": {"status": 200, "body": {}}, "scan": [{"status": 200, "body": {"…": "result with notices [budget_exhausted]"}}] } }
] }
```

- `resolve` is canned when present. Otherwise the real resolver runs against the geocode cache.
- `script` makes the fixture layer answer the reader routes with the listed responses for lookups whose request matches the scenario's house and street. It is used only for `found_unconfirmed`, `incomplete`, `budget_exhausted`, `reader_unavailable` and `source_unavailable`, where recorded data with a null model can't produce the state honestly.
- `lib/fixtures/script.ts` `scriptedReaderResponse(route, req)` is called by the lookup, scan and read route files only while Fixture_Mode is on. A lookup of a scripted house and street gets `script.lookup` and the Lookup_Id `scripted-<scenario id>`; scan and read requests with such an id get the next step of `script.scan` or `script.read` (the last step repeats). Anything else returns `null` and the real reader answers. Scripted evidence is generated from the real fixture flow and a test keeps its Geometry_Version current.
- `not_covered`, `not_placed`, `needs_disambiguation` and `geocoder_unavailable` use canned resolve responses.
- `not_found` (2 to 4 and 1 Candidate) and the address that no longer exists use the real resolver (committed geocode cache) and the real reader over pages seeded as scanned with no entries. `rate_limited` is an unscripted entry that the real limiter reaches (Req 29).
- `rate_limited` uses the real limiter (see 13).
- The list covers every scenario of Req 24.6. A test checks this.

**Fixture files:** the Household_Fixture and Header_Fixture JSON carry the exact `source` string of Req 24.5. Fixture_Mode never opens `tests/fixtures/*_key*.json` or `tests/baselines/reader_baseline.json` (Req 24.8). A test greps `lib/fixtures`.

### 16. Performance (Req 27)

- **Home first load:** the shell, the `SearchApp` with the orchestrator, the `Combobox` and the form. `Reel`, `ReadingScreen`, `RecordView`, `PageViewer` and `ThenAndNowMap` are `next/dynamic` imports. `ReadingScreen` is preloaded on input focus (Req 27.6).
- **Record first load:** the shell, `SearchApp` and `RecordView`. The map and viewer stay dynamic.
- **Layout stability:** the household section has a `min-height` from the expected line count when known (`--rows × 112px`), else a fixed 640 px placeholder; the facts block (`.meta`) reserves 21.75 rem. Both reservations apply only to the client flow. The Server_Rendered_Record (Req 33) sizes `.meta` and `.body` to their content instead: `<RecordView>` takes a `rendering: "client" | "server"` prop and sets `data-rendering={rendering}` on its root; `RecordView.module.css` scopes the two `min-height` rules to `.record:not([data-rendering="server"]) .meta` and `.record:not([data-rendering="server"]) .body`, so a Server_Rendered_Record (which arrives with its full result already laid out, never through the `pending` placeholder) never reserves space it does not need, while the client flow (home or a Direct_Load that falls back to Requirement 5.10) keeps the existing reservation so the arriving result moves nothing (Req 8.20, 27.5). Every image has width and height attributes (Req 10.6).
- **`scripts/budget-check.mjs`:** reads `.next/app-build-manifest.json` (or the Next 16 equivalent `.next/server/app/**/page_client-reference-manifest.js`), sums the gzip sizes of the first-load chunks of `/` and `/record/[city]/[slug]`, excludes `/suggest/*.json`, and fails above 170 KB for each page (Req 27.1, 27.2; the framework floor is 135.4 KB on a page with no app code).
- **`scripts/lighthouse-check.mjs`:** runs `lighthouse` (node API, mobile preset, `chrome-launcher` with Playwright's Chromium) on `/` and the cached `found` Record_URL, served as a Server_Rendered_Record (Requirement 33) under `main`-world Fixture_Mode. It saves the JSON to `tests/results/tmp/lighthouse/` and applies a per-page threshold table (exported `THRESHOLDS`, used by the exported `verdict`): Home fails below 100 in any of performance, accessibility, best-practices or SEO, at LCP ≥ 1.2 s, or at CLS ≠ 0; the Record page (direct load of the cached `found` record) fails below 94 in performance, below 95 in accessibility, best-practices or SEO, at simulated LCP ≥ 3.2 s, or at CLS ≥ 0.05 (Req 27.3, 27.4). A Server_Rendered_Record removes the resolve/lookup/scan/read chain that gave the client flow's Record page a measured LCP of 3.62 s and a performance score of 90 under the old 90/4.0 s bar, but the bar does not return to 95 / 2.5 s: the LCP element is the Header_Crop, and display crops are the same JPEGs the reader read (an evidence property, so no lighter re-encode). The 3.2 s is Lighthouse's simulated slow-4G figure; the observed LCP is about 0.1 s. Home keeps 100 in all four, LCP < 1.2 s and CLS 0; the cached page's LCP element (the Header_Crop, or the heading when no Header_Crop exists) is present in the server HTML and needs no script to appear. The mobile preset's viewport (360–412 px wide) is under the Home_Print's 1100 px breakpoint, so Home's run fetches no Home_Print asset and its LCP element stays the heading text (Req 32.13).

### 17. Home_Print (Req 32)

**`scripts/build-home-print.ts`** (tsx, offline, the Print_Builder): reads `app/tests/fixtures/ui/pages/43290879-New_York-009353-0008.jpg`, extracts the Print_Crop_Box, and writes `app/public/home/print.avif` and `app/public/home/print.webp`. No network request; the same input bytes always give the same output bytes (`sharp`'s encoders are deterministic for fixed options), which is what Req 32.2's "byte-identical" requirement needs — the test runs the script twice and diffs the files.

- **`lib/images/homePrint.ts`** exports the shared constants: `PRINT_CROP_BOX = { left: 86, top: 91, width: 2232, height: 679 }` (the fixture image is 2400 × 2869; the scan has an uneven black microfilm border, inner edge at x = 49 to 69 on the left, y = 56 to 79 at the top and x = 2338 to 2352 on the right, so the box starts inside the paper: `measurePaperBox` takes the worst of 12 edge bands, each the first column/row with median luminance above `PAPER_THRESHOLD = 60`, plus `PAPER_INSET = 10`, and the test checks the committed box equals it; the box holds the State/County/Hotel boxes, the Confidential note, "Date"/"April 27", "FORM P1 · U.S. DEPARTMENT OF COMMERCE · 1950 CENSUS OF POPULATION AND HOUSING", "S.R.D. NUMBER 31-533", "SHEET NUMBER 7", and the "FOR ALL PERSONS"/"FOR PERSONS 14 YEARS AND OVER" column headings down to the numbered column-index row, ending at y = 770, below the last numeral of the index row (y = 766), above the printed rule at y = 773 to 780 and 22 px above the top of line 1 (792.6, from `computeGeometry`) — measured against this fixture). `PRINT_ASPECT = PRINT_CROP_BOX.width / PRINT_CROP_BOX.height` (≈ 3.12) is what the `<HomePrint>` component uses for its reserved box.
- **Encode:** grayscale, flat-fielded (each pixel divided by a σ 30 blur of its surroundings, so the scan's dark left and bright right even out), then a duotone LUT from `#2E241B` (`PRINT_INK`, shadows) to `#F3EDE1` (`PRINT_PAPER`, highlights) with the dark end lifted 6% (`PRINT_SOFTNESS`, slightly soft contrast), written as raw RGB with no profile or EXIF, resized to 1200 px wide (`PRINT_OUTPUT_WIDTH`), so the AVIF and WebP each land at or under 40 × 1024 bytes (quality search starting at 55, stepping down by 5 until the size limit is met, same pattern as the Strip route's quality fallback). The build fails with a clear message if 40 KB is not reachable at quality 20, rather than silently shipping a bad image.
- **Test (Req 32.3):** a Component_Test crops `PRINT_CROP_BOX` from the fixture and asserts its bottom edge lies above the first row of the "FOR HEAD OF HOUSEHOLD" population grid (found by locating that row's top edge the same way `computeGeometry` locates bands, on this one fixture image, not through the general geometry detector) and that no pixel of any population line falls inside the box.

**`<HomePrint>`** (`src/components/HomePrint`), rendered by Home only, beside the heading and the Address_Form:

```html
<picture className={styles.frame}>
  <source media="(min-width: 1100px)" type="image/avif" srcSet="/home/print.avif" />
  <source media="(min-width: 1100px)" type="image/webp" srcSet="/home/print.webp" />
  <img alt="The printed header of a 1950 census population schedule for district 31-533, sheet 7, dated April 27."
       width="632" height="200" className={styles.print} />
</picture>
```

- **No download below 1100 px (Req 32.9).** The fallback `<img>` carries no `src` and no `srcSet`. The `<picture>` element's own algorithm picks a `<source>`'s `srcset` only when that source's `media` matches and its `type` is supported; when neither `(min-width: 1100px)` source matches, the browser falls through to the `<img>`, which has nothing to fetch, so zero bytes move. This needs no media-query CSS and no JavaScript, so it cannot be defeated by a style recalculation.
- **No horizontal scroll (Req 32.6).** `<HomePrint>` sits inside `.printWrap` (`position: relative`), itself inside `.hero`, which gets `overflow-x: clip` once the print is shown (`@media (min-width: 1100px) { .hero { overflow-x: clip; } }` — plain `.hero` stays unclipped below 1100 px, where nothing bleeds). The `.printWrap` is `position: absolute` with `right: calc(-1 * (max(0px, (100vw - 1320px) / 2) + var(--print-w) * .125))`, so 12.5% of its width is past the viewport edge at any width (the hero is at most 1320 px wide and centred), its `width` is `--print-w: clamp(400px, 94.1vw - 635px, 960px)` (400 px at 1100, 720 px at 1440, 960 px from about 1700), its top is the eyebrow's top plus 3% of its width (the rise of the rotated right corner), and the `.lede` is 24 em wide from 1100 px so that the print's left edge stays at least 56 px clear of it; the `<picture>` is rotated `-2.5deg`, so its right edge runs past the viewport edge while `overflow-x: clip` on the ancestor stops that overflow from affecting `document.documentElement.scrollWidth`. The frame's left edge and its drop shadow are kept clear of the heading, the Address_Form and the Door_Cards by the `.hero` grid's own column gap (a fixed `max-width` on the text column leaves the Home_Print its own space). The E2E_Suite asserts, at 1100, 1280, 1440 and 1920 px, that the print's and the caption's boxes intersect none of the heading, the intro paragraph, the form controls or the Door_Cards, that the gap to the intro paragraph is at least 56 px, that 10% to 15% of the print's width is past the right edge, that its top is level with the eyebrow and that `scrollWidth <= clientWidth` (Req 32.6, 32.18).
- **Shadow:** two `drop-shadow` layers, a tight contact shadow (`0 2px 3px`) and a wide soft one (`0 22px 34px`), both transparent mixes of `--sepia` and `--ink` (allowed by Req 1.1), as if the print were lying flat under the lamp. **Light:** `.frame::after` paints a radial highlight (two layers of `--lamp-soft`, the Lamp_Vignette's colour, since `--lamp` itself is reserved by Req 1.6; centred at 16% / 0% of the print, ellipse 48% × 125%) over its left third, developing with the picture; it covers no text. **Caption:** margin-left 2.18% of the print's height and margin-top 1.31% of its width plus 14 px, which puts it under the visible left edge of the rotated frame.
- **Shared light (Req 32.5).** `[data-surface="room"]` gets `--lamp-x: 50%` by default and `--lamp-x: 38%` under `@media (min-width: 1100px)`, so the Lamp_Vignette (section 1) recentres to a point between the heading and the Home_Print once the print is shown; its ellipse (62% of the box width) still reaches the print's left two-thirds, so the print visibly sits in the same light as the heading rather than in a second, separate glow.
- **Develop-in (Req 32.10):** `@keyframes printDevelop { from { opacity: 0; filter: blur(6px); } to { opacity: 1; filter: blur(0); } }`, `animation: printDevelop 600ms var(--ease) forwards` on `.print`, run once on mount; `prefers-reduced-motion: reduce` sets `animation: none` so it shows its final state at once.
- **Hero collapse tie-in (Req 32.11):** `.hero:has([data-collapsed]) .printWrap` gets `opacity: 0; transition: opacity 400ms var(--ease)` — the same selector and duration that already collapses the eyebrow, heading and lede (section 4, Req 2.8), so the print fades out with them while a Search runs and returns under the same rule when the Search is cancelled or ends off the Record_Page.
- **CLS (Req 32.12):** the `<img>`'s `width`/`height` attributes (720 × 232, `PRINT_ASPECT`) reserve its box before either format decodes; `.frame` itself additionally gets `aspect-ratio: var(--print-aspect)` as a second guard for the case where only one of the two attributes survives a markup transform. Combined with the `<picture>` having nothing to fetch below 1100 px, Home's layout never shifts at any width, which is what the stricter CLS-must-be-0 bar of the amended Req 27.4 needs.
- **LCP (Req 32.13):** no `fetchPriority` override is added. The heading is server-rendered text that paints before any image decodes, and — as noted in section 16 — the Lighthouse_Check's mobile viewport never loads the Home_Print at all, so the heading is the LCP element in the measured run; a desktop visitor who does load the print still sees the heading paint first, since text layout never waits on an image decode.
- **Caption (Req 32.7, 32.15):** `<p className={styles.caption}>` holds the fixed `Print_Caption` text in the Data_Font, small caps, `--smoke` on `--ink` (`--sepia` on `--ink` is 1.3 : 1 and fails WCAG AA); it states no race information, matching the rule that governs the Home_Print's `alt` text too.

### 18. Server-rendered cached records (Req 33)

**Why a cache-only resolve is possible:** `resolve()` (`lib/resolver/resolve.ts`) already separates the geocode lookup from everything after it — `deps.cache.get(key)` is tried first, and only a miss calls `deps.fetchGeocode`. The Share_Card (section 12, step 1) already runs `handleResolve` with a `fetchGeocode` that rejects, so a cache hit answers with the full Decision pipeline (`decideFromGeocode`, coverage, block rule, ZIP filter, side-point tie-break) and no network, and a cache miss falls straight through to `geocoder_unavailable`-shaped failure inside `resolve()`'s own `fetchGeographies` handling (`fetched.ok === false`) with nothing thrown. `lib/record/cachedRecord.ts` reuses that same `fetchGeocode` stub, so building a Server_Rendered_Record never needs a new resolver code path — only a decision about what counts as "resolves to one district": a `confident` `ResolveResponse` with exactly one Candidate.

**`cachedRecord(city, address, deps): Promise<CachedRecord | null>`:**

1. Build the Lookup_Request the same way the orchestrator does (`parseAddress`, `MAX_EDS`) and run `handleResolve` with the committed geocode cache and a rejecting `fetchGeocode`. Anything other than Status `confident` gives `null` (Req 33.1, 33.6: several Candidates or no match cannot be a Server_Rendered_Record, since there is no Lookup to key the cache lookup on without a single district).
2. Build the same `LookupRecord` the client's `/api/reader/lookup` would (`buildLookupRecord`, deterministic from the request, no store write). Look it up with the reader's own cache-served test (`lib/reader/lookupLimit.ts`'s `cacheServed`, exported for this use): every Page the record's `progress()` would still need to scan must already have a cached scan, and every Page of its `readPlan()` must already have a cached reading (and a cached header, or a suppressed one). Anything less gives `null` (Req 33.1: "the Reader_Cache holds a Lookup result ... found or found_unconfirmed" means the cache can answer the whole Lookup, not merely that some record once existed).
3. Run `assembleResult` (the same function `handlers.ts` calls after a scan or read finishes) over that record with the real `cache`, `pageIndex`, `aliases`, `suppressions` and a `store` that is read-only in practice (the inputs are already cache-complete, so no counter or attempt write is reachable). This is the same code the client flow uses to build its `LookupResult`, so the Household_Groups, Evidence and notices are byte-identical to what a client Search would have produced (Req 33.2).
4. Keep the result only when `outcome` is `found` or `found_unconfirmed`; anything else gives `null` (Req 33.1).
5. Return `{ resolve, result }`. No step here constructs a `ModelClient`: the deps passed in have `model: null` fixed at the call site (`page.tsx`), the same way Fixture_Mode's `bindReader` already guarantees a null model (section 15), so this path cannot make an Anthropic call even if the cache turns out incomplete partway through (Req 33.4).

**`record/[city]/[slug]/page.tsx`:**

```tsx
const cached = await cachedRecord(city, address, cachedRecordDeps(fixtureMode(process.env)));
return (
  <Shell surface="paper">
    {cached
      ? <RecordView rendering="server" address={address} city={city} result={cached.result} resolve={cached.resolve} … />
      : <SearchApp mode="record" versions={versions} initial={{ city, address }} />}
  </Shell>
);
```

- `cachedRecordDeps` binds `cache`, `pageIndex`, `aliases`, `suppressions` and the geocode cache exactly as `bindReader`/`buildDeps` already do outside Fixture_Mode, and to the Fixture_Data when Fixture_Mode is on (Req 33.7) — `cachedRecord` takes the same shape of deps the reader routes take, so Fixture_Mode needs no separate wiring.
- **No stray `fetch` (Req 33.4, 33.9).** `cachedRecordDeps` gives `cachedRecord` no `fetch` binding for S3 or the model at all — only the store/cache reads and the one in-process `fetchGeocode` stub that always rejects. A Component_Test replaces the KV client and `fetch` (global) with recorders and asserts both see nothing beyond the cache/store keys `cachedRecord` is documented to read, for a generated cache-complete scenario (Req 33.9).
- **Exact fallback (Req 33.6).** When `cachedRecord` returns `null` for any reason — multiple Candidates, no cached scan, no cached reading, a store read that throws — `page.tsx` renders the same `<SearchApp mode="record">` it always rendered before this feature, unchanged, which runs the client flow of Requirement 5.10 (the compact `<ProgressLine>` in the client-sized `.meta`/`.body` reservation). No error is shown and no behaviour changes for every address that was already falling back today.
- **Hydration (Req 33.5).** `<RecordView rendering="server">` renders deterministically from `cached.result`/`cached.resolve` alone — no `Date.now()`, no random ID, no `useEffect`-driven state before paint — so React's hydration of the server markup matches on the first client render with no mismatch warning. `<SearchApp mode="record">` is not mounted at all on this path (not even to immediately become idle), so there is no orchestrator instance to accidentally start a Search (Req 33.3).
- **Client never searches (Req 33.8 contrast).** This section only changes what a *Direct_Load* of a Record_URL does. A Search started from Home (or from the Address_Form on the Record_Page itself) always goes through the full Reading_Room sequence of Requirements 5 and 6, including for an address that has a cached, servable record — `cachedRecord` is called from `page.tsx` only, never from the client orchestrator.
- **Suppressions (Req 33.12).** `assembleResult` is given the real `suppressions()` loader in step 3 above, so a Server_Rendered_Record applies the same `withheld()`/mask/`suppressed_lines` rules `buildResult` always applies; nothing here bypasses them.

### 19. Test hygiene (Req 34)

A small shared helper, `tests/ui/tmpDir.ts` (`makeTmpDir(prefix)` / registered via `afterEach`), wraps `fs.mkdtempSync` under `tests/results/tmp/` and removes the directory in `afterEach` (also on a failing `expect`, since `afterEach` runs regardless of the test's outcome); every test that makes a directory uses it, and the one shared directory of `route.test.ts` is removed in `afterAll`. A vitest global setup records the names present in `tests/results/tmp/` at the start of the run; one Component_Test, run last, fails the suite when any directory that is not in that list remains, whatever its prefix (Req 34.3); `scripts/e2e.sh` repeats the check with `find -newer` for its own run, excluding its output folders `e2e`, `ui`, `lighthouse` and `playwright`, which is also what makes Req 34.2 (nothing left after the Regression_Check) checkable without a separate script.

### 20. Checkpoint (Req 35)

Requirements 30 to 34 touch the Lamp_Vignette, the Door_Cards, Home, the Record_Page and the test suite's own hygiene; none of them changes a server contract, so the checkpoint is the existing gates run once more after all five are implemented: `scripts/regression-check.sh` (Component_Tests only, ≤ 50 s, Req 35.1) and `scripts/e2e.sh` (Playwright, axe, `budget-check.mjs`, `lighthouse-check.mjs` with the restored bars of section 16, Req 35.2). The Screenshot_Set gains no new file names beyond what Requirements 30 to 33 already name (`home-default`, `home-suggestions`, `reading-scanning`, `record-found`, `record-found-direct`, each at both Viewports, Req 35.3); the E2E_Suite fails if any of them is missing.

## Data Models

| File / shape | Owner | Notes |
|---|---|---|
| `SegmentOut.units`, `SegmentOut.geometry_source` | reader `types.ts` | Req 9, additive |
| `public/suggest/index.<sha8>.json` | Suggestion_Builder | ≤ 250 KB gzip, deterministic |
| `public/map/<ed>.<sha8>.json`, `manifest.json` | Map_Builder | ≤ 30 KB gzip each, ≤ 20 MB total |
| `data/ref/content_flags.json` | coordinator | `{ "schema_version": 1, "slum_label_verified": true }` |
| `tests/fixtures/ui/household_31-533_7.json` | fixture | `{ "source": "…", "reading": HouseholdReading }` lines 1–10 |
| `tests/fixtures/ui/header_31-533_7.json` | fixture | `{ "source": "…", "header": { "v": 1, "date_started": "April 27", "sheet_number": "7", "enumerator_name": "Sidney Kluger" } }` |
| `tests/fixtures/ui/scenarios.json` | fixture | see 15 |
| KV `rm:v1:req:<day>:<n>` | removal | JSON, TTL 90 d |
| KV `rm:v1:day:<day>` | removal | counter, TTL 91 d |
| KV `rm:v1:rl:<clientKey>:<bucket10m>` | removal | counter, TTL 600 s |
| KV `rd:v1:rl:lookup:<clientKey>:<bucket10m>` | reader | counter, TTL 3900 s |
| `app/public/home/print.avif`, `print.webp` | Print_Builder | ≤ 40 KB each, deterministic, `PRINT_ASPECT` ≈ 3.16 |
| `PRINT_CROP_BOX` (`lib/images/homePrint.ts`) | Print_Builder | `{ left: 0, top: 0, width: 2400, height: 760 }` on the fixture image |

**Caching headers**

| Response | Cache-Control |
|---|---|
| Strip, Page_Image with current `g` and `s` | `public, max-age=31536000, immutable` |
| Strip, Page_Image with a stale `g` or `s`, and every 4xx/5xx | `no-store` |
| Share_Card | `public, max-age=86400` |
| `/suggest/*`, `/map/*` (hashed names, `next.config.ts` `headers()`) | `public, max-age=31536000, immutable`; `current.json` and `manifest.json` get `max-age=300` |
| Existing Line_Crop | unchanged |
| Existing Header_Crop route | gains 410 `withheld` (`no-store`, no S3 request) for a Withheld_Page, checked with `withheld()` after the 404 for a suppressed header; otherwise unchanged |

**Size budgets:** Suggestion_Index ≤ 250 KB gzip; Map_Tile ≤ 30 KB gzip; tiles ≤ 20 MB total; Strip ≤ 20 KB; Home JS ≤ 170 KB gzip; Record JS ≤ 170 KB gzip (Req 27.1, 27.2 — amended from 120/150 KB, section 16); Home_Print AVIF/WebP ≤ 40 KB each; fixture page images ≤ 1.5 MB each.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system—essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

The privacy properties (1–4) are required. The others guard the pure logic where 100 generated inputs find more than a few examples would.

### Property 1: No page-derived image outside the viewer crosses the Name_Side_Limit

*For any* page size W × H (W, H from 200 to 6000 px), any PageGeometry (detected or calibrated, bands with fractions in [0, 1]) and any line 1–30, the source pixel boxes used by the Strip render (`BOX_STRIP`), the `thumb` render and the Line_Crop (`lineCropPixelBox`, strictly: no one-pixel overshoot at any width) all have `right ≤ floor(W × 0.525)`, and the Share_Card crop has `right ≤ floor(W × 0.36)` (Share_Crop_Limit), which is also within the Name_Side_Limit. Rendering the strip or the `thumb` from a synthetic image whose pixels right of `0.525 × W` are pure white and left of it pure black, or the share crop from one whose pixels right of `0.36 × W` are pure white and left of it pure black, yields no pixel of value 255 in the output, apart from mask pixels. `renderShareCrop` refuses a box past the Share_Crop_Limit.

**Validates: Requirements 7.6, 12.3, 17.4, 23.1, 23.2**

### Property 2: Suppressed lines are masked or the page is withheld

*For any* Page, any Suppression_List over its lines and header, and any cached geometry (null, calibrated or detected):

- if some line of the Page is suppressed and the geometry is not `detected`, `withheld()` is true, and the Strip and Page_Image handlers return 410 for every size without calling `fetch`;
- otherwise, every suppressed line's full-width band (and the header box when the header is suppressed) is covered by a `--paper-2` rectangle in every output size. Sampling each mask rectangle of the rendered image gives the mask colour.

**Validates: Requirements 7.5, 7.7, 12.4, 12.5, 12.11, 22.5**

### Property 3: Fixture_Mode is refused in production

*For any* environment object, `fixtureMode(env)` is `"refused"` exactly when `READER_FIXTURES === "1"` and `VERCEL_ENV === "production"`. When it is refused, `bindReader(env)` returns `{ ok: false }`, the reader and image handlers answer 503 `reader_unavailable`, and the `fixture_refused` log code is emitted. When it is `"on"`, the bound deps have `model === null` and a fetch that opens no network socket.

**Validates: Requirements 24.1, 24.2**

### Property 4: No person is rendered without ED, page and line

*For any* LookupResult (generated persons with valid or broken Evidence, any Legibility, any field strings including race-like words placed in fields other than the five shown), every rendered Person_Row in `RecordView` has a visible `SHEET … · LINE n` reference, a district reference and an Evidence_Figure or, on a Withheld_Page, its text reference only (the Withheld_Note is said once per sheet, above the rows). The number of rendered rows equals the number of persons with valid Evidence. No rendered text, `alt` or `aria-label` contains a value from a field outside `surname`, `given_name`, `relationship`, `age_as_written`, `birthplace`, `occupation`, `industry`, the line, the ED or the sheet.

**Validates: Requirements 8.5, 8.9, 8.10, 10.5, 23.3, 25.5**

### Property 5: Record_URL slug round trip

*For any* address string (printable Unicode including `-`, `/`, `#` and multiple spaces), `decodeSlug(encodeSlug(a))` equals `a` after whitespace normalization. The URL contains only `/record/<city>/` and the slug.

**Validates: Requirements 5.9, 17.1**

### Property 6: Household grouping partitions the persons in order

*For any* match whose segments carry persons and `units`, `groupHouseholds` returns groups whose concatenation is exactly the persons in segment then line order. Each group's label is the Written_Unit of its first line, or null only for a first group that starts before any unit. A new group starts exactly at each line with a unit.

**Validates: Requirements 8.4, 9.1**

### Property 7: Suggestions honour the matching rules

*For any* generated index of streets and any query built from one of its streets by optional changes (house-number prefix, ordinal removed or added, type spelled out or abbreviated, `Mount` ↔ `Mt`, direction dropped), `query` returns at most 8 results. The target street is among them whenever fewer than 8 entries score 0. Every result carries the typed house number verbatim. Results are ordered by score (exact key, then prefix, then other).

**Validates: Requirements 4.2, 4.3, 4.4, 4.5**

### Property 8: Suggestion_Builder is deterministic and classifies consistently

*For any* small synthetic input (current streets, alias pairs, ED sides with and without outlines, tile streets at generated distances), two runs produce byte-identical output. No Typo_Name appears. Every Street_1950_Name that Street_Matches a current street appears only as that current street with flag 0. A name is flagged vanished only if no same-key tile street lies within 150 m of any outline of its Mentioning_Districts.

**Validates: Requirements 3.5, 3.6, 3.7, 3.8, 3.9, 3.12**

### Property 9: Orchestrator request discipline

*For any* scripted sequence of server responses (random `next` batches, read plans, notices, 500s, network errors, cancel at a random step), the orchestrator:

- has at most one scan request in flight;
- sends scan pages equal to the last `next.pages`;
- sends read requests of at most 4 pages, all from the read plan;
- retries a failed request at most once, then ends in `network_error`;
- never retries a 429;
- after cancel, issues no request and applies no response state.

**Validates: Requirements 5.2, 5.3, 5.4, 5.6, 5.8, 16.4**

### Property 10: Lookup limit counts only new lookups

*For any* sequence of lookup requests from a set of client keys, each request generated as cache-served or new, the limiter returns `rate_limited` for a new lookup exactly when that client already has 10 admitted new lookups in the current six buckets. It never limits a cache-served lookup. It never changes the count of another client. A `rate_limited` answer is produced with no `fetch` call and no stored Lookup record.

**Validates: Requirements 29.1, 29.2, 29.3**

### Property 11: Removal route validation stores nothing on rejection

*For any* request body (random fields, lengths around the limits, honeypot set or empty, ED/file/line in or out of the Page_Index) and any rate-limit counter state, the store holds a new Removal_Request exactly when every field is valid, the honeypot is empty and both limits are below their caps. Every stored request has a TTL of 90 days. No log line contains a field value.

**Validates: Requirements 21.2, 21.3, 21.4, 21.5, 21.8**

### Property 12: Units field is additive and excludes suppressed lines

*For any* interpreted page and segment and any Suppression_List, `units` lists exactly the lines in the segment range with a non-empty post-rule unit that are not suppressed. Removing `units` and `geometry_source` from the new SegmentOut gives an object deep-equal to the SegmentOut built by the unchanged code.

**Validates: Requirements 9.1, 9.2, 9.3, 9.5**

### Property 13: The Lamp_Vignette fades to ink before its box edge

*For any* box height used in practice (390 to 1440 px wide viewports, height capped at `min(100svh, 1000px)`) and any vertical position `y` from 0 to that height, `vignetteLuma(y, boxHeight)` (the pure model of the gradient's `transparent 55%` stop against its `78%`-tall ellipse) is exactly 0 (pure ink, no added luminance) for every `y` at or past 55% of the ellipse's reach before the box's own bottom edge, with at least a 100 px margin at every height in range. The same holds for the horizontal edges against the ellipse's `62%` width. No `y` or `x` strictly inside the box renders a luminance step greater than the model's smallest representable step at the box edge itself, which is what the E2E_Suite's pixel-column sampling (Req 30.3) checks on real screenshots.

**Validates: Requirements 30.1, 30.2, 30.4**

### Property 14: Server-rendered and client-rendered records agree, and touch nothing beyond the cache

*For any* generated cache-complete Lookup scenario (a resolver geocode-cache hit with exactly one Candidate, scanned Pages covering the whole district, and cached Household_Readings and Headers covering its read plan, with `found` or `found_unconfirmed` reachable), `cachedRecord` returns a result deep-equal to the `LookupResult` `assembleResult` would build for the same record through the client's own handlers, and `RecordView` renders the same text content (names, facts, notices) whether given that result with `rendering="server"` or the client flow's result with `rendering="client"` — the two differ only in which `.meta`/`.body` CSS rules apply, never in content. Across the same generated scenarios, no call reaches the injected `fetch` or `ModelClient` recorders other than the fixed cache-only `fetchGeocode` stub, which always rejects without opening a socket.

**Validates: Requirements 33.1, 33.2, 33.4, 33.5, 33.9**

### Property 15: The cached-record fallback changes nothing it doesn't own

*For any* generated Lookup scenario that is not cache-complete (several Candidates, a missing scan, a missing reading, a missing header with no suppression, or a store read that throws), `cachedRecord` returns `null`, and the Record_Page's rendered output for that address — the markup, the metadata and the absence of an error — is identical to what Requirement 5.10's client flow already produces for it, independent of whatever partial work `cachedRecord` did before returning `null`.

**Validates: Requirements 33.6**

## Error Handling

| Where | Condition | Response / UI |
|---|---|---|
| Strip, Page_Image | ED or file not in the Page_Index, bad size | 404 `not_found`, no S3 |
| Strip, Page_Image | Withheld_Page | 410 `withheld`, `no-store`, no S3 → Withheld_Note |
| Strip, Page_Image | S3 failure, timeout > 8 s, decode error | 502 `source_unavailable`, `no-store` → "The page image couldn't be loaded right now" + retry (Reel: blank strip) |
| Page_Image | Suppression_List unloadable | 503 `reader_unavailable`, no image |
| Any reader/image route | Fixture refused, store misconfigured | 503 `reader_unavailable`; log `fixture_refused` / `reader_unavailable` |
| `/api/reader/lookup` | New_Lookup over the limit | 429 `rate_limited` → `rate_limited` state, no auto-retry |
| `/api/reader/lookup` | New_Lookup without `REMOVAL_HASH_SECRET` | 503 `reader_unavailable` |
| Orchestrator | Network error / 500 | one retry after 2 s, then `network_error` |
| Orchestrator | 65 s timeout | treated as a network error |
| Share_Card | Any missing data, suppression in the crop, S3 failure | Text-only card, 200 |
| `/api/removal` | Invalid field | 400 `invalid_request` + `invalid_fields`; nothing stored |
| `/api/removal` | Honeypot | 202, nothing stored |
| `/api/removal` | 5 per 10 min per client, 100 per day | 429 |
| `/api/removal` | No secret, KV down | 503 |
| Suggestion_Index | Fetch fails | Plain text field, form still submits |
| Map tile | Fetch fails | Sides as text + "The map couldn't be loaded"; the record is unaffected |
| Builders | Size limit exceeded | Exit 1, nothing written, report printed |
| Print_Builder | 40 KB not reachable at quality 20 | Exit 1, nothing written |
| Record_URL, Direct_Load | `cachedRecord` returns `null` for any reason | Fall back to the client flow of Req 5.10, unchanged, no error shown |

Every displayed error text comes from `lib/ui/messages.ts`. API `message` bodies are used only as fallback text. ED IDs and file names are the only identifiers shown (Req 16.9). Logs carry fixed codes, IDs of pages and durations, never field values, IPs or secrets.

## Testing Strategy

**Unit and component tests (vitest, Component_Tests)**

- **Files and environment:** files live in `app/tests/ui/**`, `app/tests/images/**`, `app/tests/removal/**` and `app/tests/fixtures/**`. Files that render React use `// @vitest-environment jsdom`; everything else stays `node`. `vitest.config.ts` adds `tests/**/*.test.tsx` to `include`. The existing `noAnthropic` setup applies to all.
- **Examples** (a few each, not exhaustive):
  - every Service_State message;
  - `found_unconfirmed` banner, ditto, unclear and illegible notes;
  - Callback_Note at sheet 71 and not at sheet 70;
  - `No_Person_Lines` with and without detected geometry;
  - Evidence choice (detected vs calibrated vs withheld);
  - Combobox keyboard (arrows wrap, Enter, Escape) and ARIA attributes;
  - index-load failure;
  - placeholder fixed under reduced motion;
  - Exhibition slum-label flag false/true;
  - How it works figures read from baselines;
  - `Amsterdan Ave` excluded and West End report present on the committed inputs (Req 28.2), run on the committed generated report, so the test does not rebuild tiles;
  - removal honeypot, 503 without secret;
  - lookup limit 10th/11th/cache-served/second client (Req 29.7);
  - the Fixture_Page_Images give `detected` geometry (Req 24.11);
  - the colour-literal grep (Req 1.1);
  - no `fetch(` in builders and fixtures;
  - Print_Builder output is byte-identical across two runs and fails over 40 KB at quality 20 (Req 32.2);
  - the Print_Crop_Box test of Req 32.3;
  - `RecordView` drops the `.meta`/`.body` reservations when `rendering="server"` and keeps them when `rendering="client"` (Req 8.20, 33.2);
  - `cachedRecord` returns `null` on each of: several Candidates, a missing scan, a missing reading, a missing header with no suppression (Req 33.6);
  - the tmp-dir leftover check of Req 34.3.
- **Run time:** sharp-based tests use small synthetic images (≤ 400 × 300) and are kept in one file per route. The target is ≤ 10 s added to the regression check (Req 28.9). `scripts/regression-check.sh` keeps running `vitest --run` only (Req 28.7).

**Property-based tests (fast-check 4.11, already a dependency)**

- **One test per property:** each of Properties 1–15 is implemented by a single `fc.assert` test with `numRuns: QUICK ? 20 : 100` and the repository's existing `PROPERTY_QUICK` / `PROPERTY_SEED` pattern. Full runs use the minimum of 100 iterations.
- **Tag:** each test starts with a comment `// Feature: experience, Property N: <title>`.
- **Mocking:** properties 2, 3, 10, 11 and 14 run the real handlers with `MemoryKv`, injected fetch spies and generated suppression sets (property 14 additionally spies the `ModelClient` constructor, which must never be called). Property 1 checks the pure box functions on all generated inputs. It then renders a small number of generated images (`numRuns` capped at 20 for the sharp part even in full mode, since each render costs about 20 ms), so the run stays within budget. Property 13 is pure arithmetic (`vignetteLuma`), so it runs the full 100 iterations at no extra cost. Properties 14 and 15 build their generated scenarios from the same cache-seeding helpers Fixture_Mode already uses (section 15), so "cache-complete" and "not cache-complete" are generated by toggling which of those seeding steps run, not by hand-built fixtures.
- **Python:** `tests/test_map_tiles.py` (pytest) covers the Map_Builder determinism and size limit on a synthetic network. It is an example-based test; Requirement 13.3 is checked by running the builder twice.

**E2E_Suite (`scripts/e2e.sh`, separate from the regression check)**

1. `npm --prefix app run build` with `READER_FIXTURES=1`.
2. `next start` for each world (`main` :3101, `calibrated` :3102, `withheld` :3103).
3. Playwright, Chromium only, `@axe-core/playwright`:
   - every Fixture_Scenario at 390×844 and 1440×900, saving `tests/results/tmp/ui/<screen>-<state>-<width>.png`, and axe with zero violations on each (Req 25.7, 28.4);
   - keyboard-only Search for 74 E 7th St, Page_Viewer open/close with focus return, Removal_Form submit (Req 28.5);
   - suggestion latency under 4× CPU throttling (Req 4.12);
   - the layout shift observer from result arrival to the last develop animation end, < 0.01, run against the client flow (Req 27.5);
   - the Name_Side_Limit ratios of every strip and thumbnail, and the Share_Crop_Limit ratio of the share crop, in `found`, from image natural sizes against the page width (Req 23.4);
   - `page.route("**/*")` aborts and records any request whose host is not `127.0.0.1` or `localhost`, and the run fails on any (Req 28.6);
   - on `home-default`, `home-suggestions` and `reading-scanning` at both Viewports: a pixel column through no content box (`getBoundingClientRect()` of the heading, form, doors, Home_Print, Reel and footer, read from the page and excluded from the candidate columns), sampled top to bottom, converted to luma (Rec. 709: `0.2126R + 0.7152G + 0.0722B`), failing on any step over 3 between neighbouring rows (Req 30.3);
   - on `home-default` at 1440 px: the two Door_Cards' `getBoundingClientRect().height` differ by less than 1 px (Req 31.3);
   - on `home-default` at every width where the Home_Print shows (≥ 1100 px): `document.documentElement.scrollWidth <= window.innerWidth` (Req 32.6);
   - a Direct_Load (`page.goto`, no prior navigation in the tab) of the `found` Record_URL: the household and its Line_Crops are visible, no `[data-reel]` is rendered, and no request to `/api/resolve` or `/api/reader/*` is made, saved as `record-found-direct` at both Viewports (Req 33.10);
   - the layout shift of that same Direct_Load, from navigation start to the last develop animation end, < 0.01 (Req 33.11).
4. `node app/scripts/budget-check.mjs`, then `node app/scripts/lighthouse-check.mjs` against the `main` server's cached `found` Record_URL and Home (Req 27.3, 27.4, restored bars — section 16).
5. A final glob of `tests/results/tmp/` for the Req 34.1 prefixes fails the run if any directory a Component_Test created remains (Req 34.2).
6. The servers are stopped by a `trap`.

None of these steps makes an Anthropic call or needs an API key. Fixture_Mode drops the key, and the existing `noAnthropic` guard stays on in vitest (Req 28.10).

**Why some criteria are not property tests:** visual and motion criteria (Req 1.3–1.8, 2.7, 6.1–6.9 styling, 11.7, 13.5, 18.3, 26, 31.1–31.2, 32.4–32.5, 32.7–32.11) are UI rendering. They are checked by example component tests, the Screenshot_Set (reviewed by the coordinator) and axe. Performance criteria (Req 27) are checked by the Budget_Check and Lighthouse_Check, not by unit tests. Test-hygiene criteria (Req 34) are checked by the shared teardown helper and the leftover-directory check (step 5 above), not by a property, since there is no "for all" input to vary.
