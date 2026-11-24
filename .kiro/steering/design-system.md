---
inclusion: fileMatch
fileMatchPattern: ["app/src/**/*.tsx", "app/src/**/*.css", "app/src/app/**/*", "app/src/components/**/*"]
---
# Design system (owner-approved art direction: docs/design-direction.md)

The UI must feel like a finished, premium product: a top-0.1% hackathon submission. Read `docs/design-direction.md` before building any screen.

- **Concept:** a modern microfilm reader for one address.
  - "Reading Room" (dark, lamp-lit) for search and scan.
  - "Record" (paper, daylight) for results.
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
- **Maps:** custom SVG drawn from TIGER street lines (etched hairlines, no tile provider). The 1950 district outline is amber; a vanished street segment is dashed oxblood.
- **Layout:** editorial 12-column grid, one focal point per screen, excellent on mobile.
- **Accessibility:**
  - WCAG AA contrast and visible amber focus rings.
  - Fully keyboard operable.
  - Screen-reader text for each person (name, age, relationship, source sheet and line).
- **Performance:** Lighthouse ≥ 95 (mobile) on Home and Record, LCP under 2 s, CLS under 0.05. No layout shift when results arrive.
- **States:** design every state (empty, loading, partial, error, rate-limited, budget-exhausted, not placed, no longer exists) as carefully as the happy path.
- **Never:**
  - a person without page and line;
  - race as text;
  - a "corrected" name;
  - a record without the removal link.
