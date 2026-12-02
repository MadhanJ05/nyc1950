---
inclusion: always
---
# Tech stack and constraints

## Runtime app
- **Framework:** Next.js (App Router) + TypeScript, deployed on Vercel Hobby (free). After every production deploy, run `node scripts/warm-tiles.mjs https://previous-occupants.vercel.app` (nyc-map Req 63.9): a new deployment starts with an empty tile cache, and the script fills the first views' 240 tiles so the first visitor does not wait.
- **Server-side work in route handlers (Node runtime):**
  - geocoding;
  - point-in-polygon district lookup;
  - fetching page images;
  - cropping with `sharp`;
  - Claude calls.
- **Request size:** keep each request well under 60 s. A full lookup is several short requests orchestrated by the client, which streams progress to the séance-style UI.
- **Claude:** official `@anthropic-ai/sdk`, structured outputs (`output_config.format` JSON schema).
  - `claude-haiku-5-5` scans address-column crops to find the right page(s).
  - `claude-sonnet-5-5` reads households: 99.5% house numbers and 96% names measured, against Haiku's 74% surnames.
- **Cache everything** (district → page scans, page → household reading) in a free-tier store. Repeat lookups must cost $0.
- **No paid API calls without approval.** Never run scripts or tests that call the Anthropic API (`pipeline/run_pages.py`, `run_households.py`, `resolver_llm.py`, `latency.py`, or any new ones) unless the user approved that run. Offline tests are free and fine.

## Offline pipeline (`pipeline/`, Python 3)
- Builds static data the app ships with, chiefly the 1950 district outlines for Manhattan and Boston, from NARA boundary text plus Census TIGER/Line files.
- Prototype to build on: `pipeline/tiger2.py`. Findings: `docs/resolver-findings.md`.

## Data sources
| Source | Access | Notes |
|---|---|---|
| NARA 1950 census | Public S3 bucket `nara-1950-census` (us-east-2), `https://nara-1950-census.s3.us-east-2.amazonaws.com/` | Page images and per-state metadata JSON. Prefer S3 over NARA's IIIF server, which is flaky |
| US Census Geocoder | Free, no key, **no CORS** (server-side only) | Silently substitutes the opposite E/W direction for missing Manhattan addresses: reject results whose pre-direction differs from the input |
| Census TIGER/Line 2024 edges + featnames | Downloaded by `data/fetch_data.sh` | Used offline for streets, railroads and water |
| OpenStreetMap Overpass | — | **Do not depend on it at runtime**; it went down during testing |
| NYC GeoServer Tile Services (aerials 1924, 1951, 2024) | `https://api.nyc.gov/geoserver/gwc/service/tms/1.0.0/`, header `Ocp-Apim-Subscription-Key` = `NYC_API_KEY` | **Server-side only**, through `/api/tiles`. The key never reaches the browser, a log, a fixture or a commit. The y axis is TMS. © City of New York, CC BY 4.0, attribution on every map view The 1951 aerial is drawn for the whole city, the 1924 one for Manhattan only (nyc-map Req 63, 1 Dec 2026). |
| NYC PLUTO 26v3 (Open Data `64uk-42ks`) | Downloaded by `data/fetch_data.sh` | Offline only: builds the year-built Lot_Index. Years of old buildings are often estimates |
| NYC 1940s tax photos (Municipal Archives) | Preservica portal `https://nycrecords.access.preservica.com/` (search `?s=nynyma_rec0040_<boro>_<block5>_<lot4>`, `download/file/IO_<uuid>`), no key | **Server-side only**, through `/api/photo`: resized to 900 px, CDN-cached, credited "…, Courtesy of the Municipal Archives, City of New York". Non-commercial use is exempt from licensing (DORIS Permission to Publish); owner approved showing them on 30 Nov 2026. Gentle: one search per lot ever, 800 lookups a day, 4 at once. All five boroughs since 1 Dec 2026: a lot outside Manhattan only with its Photo_Token (nyc-map task 27). Landmarks show their own photo from the hand-checked 1940 lots of `data/ref/landmark_photos.json` (task 28) |
| NYC Planning Labs GeoSearch (NYC DCP; Property Address Directory, NYC Open Data) | `https://geosearch.planninglabs.nyc/v2/reverse?point.lat=…&point.lon=…&size=1`, no key | **Server-side only**, from the Here_Route for a tap outside Manhattan: the tapped point only, generic User-Agent, 3.5 s, 50 m; its label is never shown (modern co-names). Fixture_Mode uses `app/tests/fixtures/geosearch/points.json` |

## Hosting and cost
- Everything on free tiers.
- Runtime cost target: about $0.10 per new lookup; the Anthropic key has a hard spend limit.
