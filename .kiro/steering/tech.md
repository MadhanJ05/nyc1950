---
inclusion: always
---
# Tech stack and constraints

## Runtime app
- **Framework:** Next.js (App Router) + TypeScript, deployed on Vercel Hobby (free).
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

## Hosting and cost
- Everything on free tiers.
- Runtime cost target: about $0.10 per new lookup; the Anthropic key has a hard spend limit.
