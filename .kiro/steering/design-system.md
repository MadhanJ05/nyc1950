---
inclusion: fileMatch
fileMatchPattern: ["app/src/**/*.tsx", "app/src/**/*.css", "app/src/app/**/*", "app/src/components/**/*"]
---
# Design system (owner-approved art direction: docs/design-direction.md)

The UI must feel like a finished, premium product: a top-0.1% hackathon submission. Read `docs/design-direction.md` before building any screen.

- **Concept (New York, owner decision 25 Nov 2026):** "1950 New York", a full-screen 1951 aerial map in the manner of a premium map app. The approved first-pass mock is `docs/design-preview/map-mock-1440.jpg`; the spec is `.kiro/specs/nyc-map/`.
  - The map is full bleed: the NYC 1951 aerial toned in the duotone (`--sepia` to `--paper`), with grain, a vignette and a lamp glow at the pin.
  - An opaque dark (`--ink`) panel on the left (a bottom sheet on mobile) holds search, reading progress and the record. On map pages, the mock wins over the older paper Record layout.
  - Boston pages keep the original concept: a modern microfilm reader, with a dark lamp-lit "Reading Room" for search and scan and a paper, daylight "Record" for results.
  - No ghosts, skulls, spooky fonts or Halloween clichés.
- **Fonts** via `next/font/google` (self-hosted):
  - Instrument Serif: display and names.
  - Inter Tight: text and UI.
  - IBM Plex Mono: district/sheet/line references and labels in letter-spaced small caps.
- **Color tokens** (CSS custom properties, the only colors used):

  | Token | Value |
  |---|---|
  | `--ink` | #0E0D0B |
  | `--paper` | #F3EDE1 |
  | `--paper-2` | #E9E1D2 |
  | `--sepia` | #2E241B |
  | `--smoke` | #8C8478 |
  | `--lamp` | #E8B45A |
  | `--lamp-soft` | rgba(232,180,90,.14) |
  | `--oxblood` | #7A2E2A (only for "no longer exists / erased") |
  | `--rule` | rgba(46,36,27,.16) |

  Amber is for focus, not decoration.
- **Texture:** inline SVG noise grain at 3–5% opacity; a lamp vignette in the Reading Room. No glassmorphism, neon or decorative gradients.
- **Motion:** `cubic-bezier(.2,.7,.1,1)`, 300–700 ms; names "develop" with an ink fade. Everything must work under `prefers-reduced-motion` (static fallbacks).
- **Evidence:** every person shows their handwritten line crop beside the typeset record. Click zooms into the full page with the line outlined.
- **Maps:**
  - Manhattan map pages use MapLibre GL JS, pinned to an exact version.
    - Raster tiles come only through our own `/api/tiles` proxy: the NYC 1924, 1951 and 2024 aerials, keyed server-side.
    - The browser never calls a third-party map host, and there are no glyphs, sprites, Google or Mapbox.
    - Map labels:
      - Street, neighbourhood and landmark labels are MapLibre symbol layers.
      - Their glyph files are generated offline from our own OFL fonts and served from our origin.
      - The pin tag and notices are DOM text.
      - Labels use spaced capitals (true small caps are not available in glyph files).
    - The map is "Google Maps of 1950s New York" (owner, 25 Nov 2026): explorable anywhere, with 1950 street and neighbourhood names, tap-any-building place cards and a sourced landmarks layer.
  - Boston keeps the custom SVG map drawn from TIGER street lines (etched hairlines).
  - On both, the 1950 district outline is amber and a vanished street segment is dashed oxblood.
- **Layout:** editorial 12-column grid, one focal point per screen, excellent on mobile.
- **Accessibility:**
  - WCAG AA contrast and visible amber focus rings.
  - Fully keyboard operable.
  - Screen-reader text for each person (name, age, relationship, source sheet and line).
- **Performance:**
  - Boston pages: Lighthouse ≥ 95 (mobile), LCP under 2 s, CLS under 0.05.
  - Map pages follow the floors in nyc-map Req 29:
    - A pre-rendered hero image is the first paint.
    - The map chunk loads lazily and is budgeted separately.
    - CLS is 0.
  - No layout shift when results arrive.
- **States:** design every state (empty, loading, partial, error, rate-limited, budget-exhausted, not placed, no longer exists) as carefully as the happy path.
- **Never:**
  - a person without page and line;
  - race as text;
  - a "corrected" name;
  - a record without the removal link.
