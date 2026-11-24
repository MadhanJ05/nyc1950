# The Previous Occupants: art direction

The bar is a top-0.1% submission. A judge watching a 3-minute video should feel within 5 seconds that this is a finished product made with care, not a hackathon demo. Every pixel either shows real history or gets out of its way.

## Concept: "The house remembers"

The 1950 census survives because the National Archives **microfilmed it**. Our interface is a modern **microfilm reader for one address**: you type where you live, the reader winds through the actual reels, and the people who lived there in April 1950 come back into the light, each one tied to the line of ink that recorded them.

Two moods, one product:

| | **The Reading Room** (search, scan) | **The Record** (results, evidence) |
|---|---|---|
| Feeling | Night. A single lamp. Anticipation. | Daylight on archival paper. Calm, factual, intimate. |
| Ground | Ink black `#0E0D0B` with a soft lamp vignette | Paper `#F3EDE1` with fine grain |
| Light | Lamp amber `#E8B45A` glow, very subtle flicker | Sepia ink `#2E241B` type, amber only for focus |
| Motion | Microfilm strips gliding past; slow, continuous | Still; motion only when the user acts |

The séance is a feeling, never a gimmick: no ghosts, skulls, cobwebs or spooky fonts. Halloween lives in the premise ("who lived in your house before you?") and the candle-lit reading room.

## Signature moments (the things people remember and the video shows)

1. **The question.** A near-empty dark screen, one line in a large display serif: *"Who lived here before you?"* The address field is the only control. Placeholder cycles through real examples (74 E 7th St, Manhattan / 200 Bremen St, East Boston).
2. **The reels.** While the scan runs, the real address-column strips of the pages being read slide past horizontally, like microfilm through a reader. They are dimmed, with the lamp glow on the strip currently being read. A quiet ledger line counts real facts only: *"District 31-533 · sheet 9 of 27 · bounded by E. 7th St, 1st Ave, E. 6th St"*. When the house number is found, the reel stops and the matching line lights up in amber.
3. **The arrival.** The screen warms from night to paper, cross-fading around the found line. The household appears as a typeset record, names first. Names "develop" in like a photographic print, a 400–600 ms ink fade. This is not a typewriter effect.
4. **Ink to type.** Beside every person sits the crop of their handwritten line. Hover or focus brings it forward; click zooms smoothly (shared-element transition) into the full page in a deep-zoom viewer, with the line outlined. The proof is always one gesture away.
5. **Then and now.** A custom-drawn map from Census TIGER street lines in an etched style, with fine hairlines and no tile provider and no brand. The 1950 district outline glows in amber over today's streets. For an address that no longer exists, the street segment is drawn dashed in oxblood `#7A2E2A` with the label *"not on today's map"*.
6. **The share card.** Every result gets an Open Graph image: *"Who lived at 74 E 7th St in 1950?"*, set in the display serif over a crop of the handwritten page. It's made for the video's closing frame and for anyone sharing their own house.

## Visual system

### Type (Google Fonts via `next/font`, self-hosted at build, no runtime requests)
| Role | Font | Use |
|---|---|---|
| Display | **Instrument Serif** (italic for emphasis) | The question, names, section titles, 32–96 px |
| Text | **Inter Tight** | UI and body text, 15–18 px, generous line height |
| Data | **IBM Plex Mono** | District, sheet and line references and ages, 12–14 px, letter-spaced small caps for labels |

- **Names** are set as written in the record ("Wronkiewicz, Joseph L."), never "corrected".
- **Small caps labels** carry the archival voice: SHEET 1 · LINE 25 · DISTRICT 103-4373.

### Color tokens
| Token | Value |
|---|---|
| `--ink` | #0E0D0B |
| `--paper` | #F3EDE1 |
| `--paper-2` | #E9E1D2 |
| `--sepia` | #2E241B |
| `--smoke` | #8C8478 |
| `--lamp` | #E8B45A |
| `--lamp-soft` | rgba(232,180,90,.14) |
| `--oxblood` | #7A2E2A |
| `--rule` | rgba(46,36,27,.16) |

- **Contrast:** at least WCAG AA everywhere.
- **Amber is for focus, never decoration.** Oxblood is only for "no longer exists / erased".

### Texture and depth
- **Paper grain:** a tiny inline SVG `feTurbulence` noise at 3–5% opacity (no image download).
- **Reading Room vignette:** a radial gradient from the lamp, not a flat black.
- **Shadows:** soft, low and warm, as for photographs on a table. No glassmorphism, no neon, no gradients-for-their-own-sake.

### Layout
- **Editorial grid:** 12 columns, wide margins, one strong focal point per screen.
- **The record page** reads like a museum label: the address big, the district and date small, then the household. Evidence sits on the right on desktop and inline below each person on mobile.
- **Mobile:** must be excellent. Most people will try their own address on a phone.

### Motion
- **Easing:** `cubic-bezier(.2,.7,.1,1)`, 300–700 ms.
- **Lamp flicker:** luminance noise under 3%, never strobing.
- **Reduced motion:** with `prefers-reduced-motion`, reels become a static stack and fades become instant. Nothing essential depends on motion.
- **Library:** Motion (framer-motion) only if CSS can't do it. Keep the bundle lean.

## Screens
1. **Home / The question.** Address field, city auto-detected (Manhattan or Boston, with neighborhood names and ZIP accepted), two "try" chips and the two showcase doors: *West End, Boston* and *San Juan Hill, Manhattan*.
   - **Address suggestions as you type** (owner request, 24 Nov), like a maps search box, but built locally and free:
     - **Source:** a small prebuilt index (target ≤ 250 KB gzipped) loaded in the browser, with no third-party service, no key and no per-request cost. What people type about their home never leaves the page.
     - **Today's streets:** every current Manhattan and Boston street name from Census TIGER (edges + featnames), with aliases (6th Ave / Avenue of the Americas).
     - **1950-only streets:** names found in NARA's 1950 district descriptions that don't exist today, labelled *"1950 street · no longer on the map"* in oxblood. They open the erased-neighborhood path (street-name fallback).
     - **House numbers:** the number the person typed is kept and shown in each suggestion ("74 E 7th St, Manhattan"). The suggestions don't claim the house exists; the resolver decides.
     - **Behaviour:** full keyboard support (arrow keys, Enter, Escape), ARIA combobox semantics, 8 suggestions at most, and a match that tolerates "7th"/"7", "St"/"Street", "Mt"/"Mount" and missing directions. Suggestions appear in under 50 ms.
2. **Reading.** The reels (signature 2), with honest progress and a cancel link.
3. **Record.** The household(s), evidence, map and callback note ("the enumerator came back on a later sheet"). Several households at one address are grouped by apartment and floor as written.
4. **Choose a district.** When the resolver returns 2–4 candidates and the scan found nothing conclusive: the candidate districts drawn on the etched map, each with its boundary description, plus "read this district".
5. **Couldn't place it.** An honest, kind page that explains why (outside coverage, not found in the pages read), suggests the showcase streets, and never shows a wrong family.
6. **Erased neighborhoods.** A quiet exhibition page per neighborhood:
   - a short factual introduction (sources cited);
   - a street index of 1950 addresses found in the records;
   - each address opens its record.
   - Tone: respectful, no effects.
7. **How it works.** The method in plain words:
   - the measured accuracy numbers;
   - the data sources and credits;
   - "Built with Kiro" (specs, steering, hooks);
   - privacy and removal.
8. **Removal request.** A simple form or mailto. No account.

## Quality bar (checked before submission)
- **Lighthouse:** at least 95 for performance, accessibility, best practices and SEO on Home and Record (mobile).
- **Core Web Vitals:** LCP under 2.0 s, CLS under 0.05, and no layout shift when results arrive.
- **States:** every state designed (empty, loading, partial, error, rate-limited, budget-exhausted) with the same care as the happy path.
- **Keyboard:** fully operable, with visible focus (amber ring).
- **Screen readers:** each person announced with name, age, relationship and source.
- **Rules:** no person without the page and line; race never extracted or shown as text; the removal link on every record.
