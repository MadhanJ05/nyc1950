# Reading the 1950 pages: what we measured (21 Nov 2026)

Input to Spec 2 (page reader). Measured against hand-made answer keys in `tests/fixtures/` (`house_numbers_key.json`: 29 sheets, 371 house numbers; `households_key.json`: 82 people). Reference outputs are in `tests/baselines/pages_*.json` and `households_*.json`. Prototype code: `pipeline/run_pages.py` (address-column scan), `pipeline/run_households.py` (household reader), `pipeline/score.py`, `pipeline/latency.py`.

## Accuracy

| Task | Model | Input | Result |
|---|---|---|---|
| House numbers on the address column | Sonnet 5.5 | address-column crop | **367/369 (99.5%)** |
| | Haiku 5.5 | address-column crop | 357/367 (97.3%) |
| | Haiku 5.5 | whole page downscaled | 81%: never send a downscaled whole page |
| Household reading | Sonnet 5.5 | lines 1–30 crop | surnames 91% exact / 96% close, given names 96%, relationship / age / birthplace / occupation 100% |
| | Haiku 5.5 | lines 1–30 crop | surnames 74% exact: not good enough for names people read |

**Rules that came out of it:**
- A lone 1–2 digit number in column 2 is an apartment, not a house number. Post-process with that rule; models sometimes put apartments in the house-number field.
- House numbers are written only on a dwelling's first line. Later lines inherit them (carry forward) until a new number appears, including across consecutive sheets of the same district.
- Street names in column 1 are written vertically and apply until a new street name is written.
- The same house number can appear on several pages: callback sheets numbered 71+ at the end of the district hold households first marked "No one home: see sheet 71". A lookup must return every page and line where the address appears.

## Cost and latency (one full live lookup, cold, home connection)

| Step | Time / cost |
|---|---|
| Download 43 page images (2 candidate districts) from S3 | 10.5 s (about 0.7 s per 6 MB page; parallel) |
| Haiku scan of 43 address-column crops (parallel 16) | 26 s, about $0.04 |
| Sonnet household read of the matching page(s) | 10 s, about $0.03 per page |
| **Total** | **about 47 s, about $0.10**. Expected about 25 s when running next to the S3 bucket |

**Token usage:**
- An address-column crop (about 558 × 2,564 px) costs about 2,700 input and 900 output tokens on Haiku.
- A lines 1–30 full-width crop costs about 4,800 input tokens on Sonnet.

## Practical constraints
- **Vercel function limit:** about 60 s, so a lookup must be split into short requests (scan pages in parallel batches; read households separately). The client orchestrates them and streams progress to the séance UI.
- **Image source:** S3 (`https://nara-1950-census.s3.us-east-2.amazonaws.com/<folder>/<file>`) is fast and reliable. NARA's IIIF server is flaky and has errored on out-of-bounds regions.
- **Image layout:**
  - `schedule_image.files[0]` is the district cover sheet; census sheets start at index 1.
  - Pages are about 4,300 × 4,900 px.
  - Crop boxes (percent of page) are in `pipeline/lib.py`:
    - `BOX_STRIP (5, 17, 13, 52)`: address column.
    - `BOX_TOP (5, 17, 88, 52)`: lines 1–30, all person columns.
- **Evidence:** every person shown needs the handwritten line as proof. A line crop is cut from the page image using the line's vertical position. Lines are evenly spaced between the line-1 and line-30 rows, and scans vary slightly in offset.
- **Race:** never extract race. The household prompt must not ask for column 9, and the response schema must not contain it.
- **Caching:** cache every address-column scan (per page) and household reading (per page and line range). Repeat lookups cost $0, and pre-read showcase streets are just a warm cache.
- **Showcase pre-reads** (West End: 21 districts / 552 pages; San Juan Hill: 20 districts / 647 pages): use the Message Batches API (50% off). About $0.55 with Haiku for the address scans. The owner has approved this spend.
- **Model IDs:** `claude-haiku-5-5` (scan), `claude-sonnet-5-5` (households), with structured outputs (`output_config.format` JSON schema).

## NYC_Boston_Key before -> after

Scored offline from the committed recording `tests/baselines/pages_haiku_nyc_boston.json` (Haiku, scan prompt `scan-2026-11-24a`) against `tests/fixtures/house_numbers_key_nyc_boston.json` (27 key lines on 2 sheets: Manhattan ED 31-533 and Boston ED 15-1029). The counts are printed by `npm --prefix app run eval:reader`. These measures are reported only: no floor, not in the baseline. The "after" column was filled in by task 28.4.

**Before** (2026-11-24, recorded in `tests/fixtures/nyc_boston_rescore_before.json`, before any change of tasks 25 to 27) **-> after** (printed by `npm --prefix app run eval:reader` after tasks 25 to 28.3, offline, no `--update-baseline`):

| Measure | Before -> after |
|---|---|
| House number | 26/27 -> 27/27 |
| Unit | 24/27 -> 25/27 |
| Street as written | 17/27 -> 17/27 |
| Street effective (street carried by `interpretPages`, with Street_Continuity and Street_Snap) | 17/27 -> 26/27 |

The printed counts equal the hand-calculated expectations of design section 20.8 for all four measures. No measure fell. The harness also printed `NYC_Boston key lines with no scan entry: 0`.

**Chicago and Detroit gated measures** (Req 14.30). Unchanged from the baseline, all at or above their floors:

| Measure | Before -> after | Floor |
|---|---|---|
| House numbers (Sonnet) | 367/369 -> 367/369 | 0.99 |
| House numbers (Haiku) | 357/367 -> 357/367 | 0.97 |
| Surname Close_Match (Sonnet) | 67/70 -> 67/70 | 0.95 |
| Given name Close_Match (Sonnet) | 72/75 -> 72/75 | 0.95 |

**Remaining wrong lines** (street effective 26/27 and unit 25/27):

| Sheet and line | Measure | Read | Key | Reason |
|---|---|---|---|---|
| Manhattan line 6 | unit | `4E` | `4F` | The model read the letter wrong. Not an interpretation error. |
| Manhattan line 20 | unit | `23` | `22` | The model read the digit wrong. Not an interpretation error. |
| Boston line 29 | street effective | `Blue Quill Ave` (snapped to `Blue Hill Ave`) | `Hiawatha Rd` | The model wrote `Blue Quill Ave` on this line. Street_Snap maps it to the nearest known street, `Blue Hill Ave`, and never to `Hiawatha Rd` (Req 22.8, 14.29). It stays wrong by design. |

Street as written stays at 17/27 by design: the Written_Street is never changed (Req 22.4). The ten wrong lines are Manhattan lines 1, 3, 4 (no street written, now inherited) and Boston lines 19, 20, 21, 23, 27, 28, 29 (`Blue Quill Ave` for `Blue Hill Ave` or `Hiawatha Rd`).

**Notes and open questions for the coordinator** (recorded here, not fixed by task 28.4):

- Req 21.10 says lines 6 to 14 of the Manhattan sheet have basis `written`. That holds for the lines that have a Scan_Entry. Manhattan lines 8 and 10 are blank on the sheet and have no Scan_Entry, so they do not appear in the scan; where a line is shown for them it has basis `inherited`.
- Req 22.6 and Req 9.4 word the note for a `street_snapped` match differently. Req 9.4 says "street read differently, matched to the nearest known street". Req 22.6 says "street read as written, matched to the nearest known street". The reader returns the Req 9.4 text. The two criteria need one wording.
- `OUTCOME_MESSAGES.found_unconfirmed` (`app/src/lib/reader/lookup.ts`) still says "the house number appears on the census page, but the street name could not be read on the page", also when every match is `street_snapped`. For a snapped match the street was read, but as a different name. The outcome message does not say that.

Street effective did not exist in the harness at that point. Its "before" value comes from a scratch script that scores the carried street with `streetMatch`. It equals the as-written count because every wrong line is either a line with no street written and nothing earlier to carry (Manhattan lines 1, 3, 4) or a street misread by the model and carried unchanged (Boston "Blue Quill Ave" for "Blue Hill Ave", including line 29 where the key has "Hiawatha Rd").

## Final verification (25 Nov 2026)

Task 29 of the page-reader spec. Test results below were printed on 2026-11-25 on this machine. The `verify:geometry` numbers were printed again while writing this section and match. No live Claude call and no network request was made.

### Test runs

| Command | Result |
|---|---|
| `bash scripts/regression-check.sh` | pytest PASS 9 s, vitest PASS 61 s, typecheck PASS, eval-resolver PASS, eval-reader PASS. Total 71 s, failed steps 0. |
| `npm --prefix app test` | Test Files 66 passed (66). Tests 1761 passed (1761). 0 failed, 0 skipped. The vitest summary line printed no skipped count. |
| `.venv/bin/pytest -q` | 602 passed, 2 skipped. |
| `npm --prefix app run typecheck` | Exit 0, no errors. |
| `npm --prefix app run verify:geometry` | Status passed: 16 pages verified, 0 failures. |

### Geometry: committed list of 16 pages

Detected share on the New York, Massachusetts, Illinois and Michigan list pages: 9 of 14 (64.3%). The run printed a warning because the target is 90%. It is a warning, not a failure.

| Group | Detected |
|---|---|
| New York + Massachusetts | 5 of 8 |
| Illinois + Michigan | 4 of 6 |

| State | Detected | Calibrated |
|---|---|---|
| District of Columbia | 0 | 1 |
| Illinois | 2 | 1 |
| Massachusetts | 3 | 1 |
| Michigan | 2 | 1 |
| Minnesota | 1 | 0 |
| New York | 2 | 2 |

Reasons for the six calibrated pages:

| Page | Reason |
|---|---|
| NY 163775-0013 | tilt 0.627 (needs <= 0.5) |
| MA 061237-0015 | interior 0.468 (needs >= 0.5) |
| IL 073966-0012 | interior 0.424 (needs >= 0.5) |
| MI 126351-0005 | interior 0.465 (needs >= 0.5) |
| NY 163688-0004 | margin 0.019 (needs >= 0.02), edge position -0.805 (needs -0.7 to 0.3), tilt 0.611 (needs <= 0.5) |
| DC 082656-0007 | interior 0.445 (needs >= 0.5) |

### Geometry: all 116 cached pages (`verify:geometry -- --all`)

Status passed, 116 pages verified, 0 failures. 89 pages detected (76.7%). **The 90% target is not met.**

| State | Detected / pages |
|---|---|
| New York | 26 / 29 |
| Massachusetts | 14 / 20 |
| Illinois | 15 / 28 |
| Michigan | 18 / 22 |
| Minnesota | 10 / 10 |
| District of Columbia | 6 / 7 |

| Group | Detected |
|---|---|
| New York, Massachusetts, Illinois, Michigan (Manhattan, Boston, Chicago, Detroit) | 73 of 99 (73.7%) |
| Product pages, New York + Massachusetts | 40 of 49 (81.6%) |
| Illinois + Michigan | 33 of 50 (66.0%) |

Reasons for the 27 fallbacks to the calibrated geometry. A page can fail more than one condition, so the counts add up to more than 27.

| Condition | Pages |
|---|---|
| Tilt above 0.5 pitch | 11 |
| Interior strength below 0.5 | 16 |
| Edge strength below 0.55 | 4 |
| Margin below 0.02 | 3 |
| Edge position outside -0.7 to 0.3 | 3 |
| Fewer than 18 rules | 2 |
| Rival edge above 0.8 | 1 |

Of the 89 detected pages, 29 have line 1 more than 3.0 points away from 28.5%. All 29 are inside the 22.0% to 35.0% range of Req 19.4. The per-page list is printed by the `--all` run.

### Line crops on the contact sheet (task 24.18: reviewed by the coordinator, 24 Nov 2026)

`tests/results/tmp/line_contact_sheet.jpg` (with `.txt`): 16 pages, lines 1, 15 and 30, 48 rows, 1600 x 4940 px, 2.17 MB. The coordinator reported it byte-identical on regeneration.

Observation recorded by the coordinator's agent while viewing the sheet:

- Sheet 7 of ED 31-533 and the Boston key page (ED 15-1029, image 10) are `detected`. Their crops of lines 1, 15 and 30 are correct.
- On the six `calibrated` list pages (NY 163775-0013, NY 163688-0004, MI 126351-0005, MA 061237-0015, DC 082656-0007, IL 073966-0012), the crops of lines 1, 15 and 30 were off by one to several lines. Some showed the column headings or the neighbouring row. A calibrated crop therefore shows the wrong line on most such pages.
- The Evidence marks these pages `geometry_source` = `calibrated`. The UI must show their line position as approximate.

**Coordinator review (checkpoint 24.18, closed 24 Nov 2026):**
- **Pages reviewed:** all 16 pages on the contact sheet, lines 1, 15 and 30. They include sheet 7 of ED 31-533, the Boston key page and the `households_key.json` pages.
- **Sheet 7 against the hand-cut preview:** the Line_Crops of lines 1 to 14 were compared one by one with `docs/design-preview/assets/line_01.jpg` to `line_14.jpg`, rendered with `npm --prefix app run contact-sheet -- --lines 1,...,14`. All 14 show the same handwritten line, with the printed line number in the margin: Prostak, Sylvia, Fukman, Zuback, Pazinets, Liptak, Felix, Fields, Reeko, Julia, then four "No one at home" lines.
- **Wrong line, `detected`:** none. Every `detected` crop reviewed shows the right line.
- **Wrong line, `calibrated`:** all six calibrated pages (NY 163775-0013, NY 163688-0004, MI 126351-0005, MA 061237-0015, DC 082656-0007, IL 073966-0012) show the wrong line at line 1, line 30 or both. Some are off by one line, and some show printed headings or "HOUSEHOLD CONTINUED ON NEXT SHEET".
- **Decision, carried into the `experience` spec:**
  - A `calibrated` crop is never shown as a person's line.
  - For calibrated evidence the UI shows a thumbnail of the whole page with "Sheet S · line N (line numbers are printed in the left margin)", and the viewer opens with no outline.
  - Only `detected` evidence gets the tight crop and the outline.
- The evidence defect from smoke test #2 is closed for `detected` pages: 40 of 49 NY/MA cached pages, 89 of 116 overall.

### Reader accuracy (`npm --prefix app run eval:reader`)

All measures are ok against the floors and the baseline.

| Measure | Result |
|---|---|
| Sonnet house number | 367 / 369 |
| Haiku house number | 357 / 367 |
| Surname Close_Match | 67 / 70 |
| Given name Close_Match | 72 / 75 |

NYC_Boston, before -> after. No scan entry is missing.

| Measure | Before | After |
|---|---|---|
| House number | 26/27 | 27/27 |
| Unit | 24/27 | 25/27 |
| Street as written | 17/27 | 17/27 |
| Street effective | 17/27 | 26/27 |

### Known weak spots of the detector

The property tests found cases the detector does not reject. Read "no wrong fit" with these in mind.

- (a) Column-line ends displaced about 0.8 to 1.2 pitch above the last rule, or 0.9 to 1.5 pitch below it, give a grid shifted by one line. It is returned as `detected`.
- (b) A noisy page with only 2 to 5 drawn rules can be read as a grid with 17 to 27 located rules and returned as `detected`.
- (c) A pitch 12% to 14% above the calibrated pitch was accepted in about 1 of 40 synthetic cases. The Req 20.6 example "pitch 12% above falls back" is covered by the property only from +18%.
- (d) Small pages (under 2,000 px wide) may not show the column-line end and fall back.

All 89 detected real pages were checked by eye with no wrong fit. A new kind of page could still pass.

### Spec changes made in this run

- Requirements 19.3 to 19.5 and design 22.x: rule strips and the column-line end, at least 18 rules, line 1 range 22.0% to 35.0%.
- Req 20.2: line 1 within 3.0% of 28.5% for calibrated pages, within 22.0% to 35.0% for detected pages. 29 of the 89 correct fits are more than 3.0 points from 28.5%.
- Req 20.6 and design 23.3: synthetic cases.
- Design 20.8: printed values.
- Open questions are listed in the NYC_Boston section above: Req 21.10 wording, Req 22.6 against Req 9.4 note text, and the `found_unconfirmed` message.

### Git and state checks

Confirmed with `git status --short` and `git diff --stat` while writing this section.

- `git status --short .kiro/hooks .kiro/steering tests/baselines` printed nothing. `git diff --stat -- tests/baselines tests/fixtures` printed nothing. This covers the answer keys, `reader_baseline.json`, `reader_python_reference.json` and `pages_haiku_nyc_boston.json`.
- `tests/fixtures/crop_geometry_golden.json` has no diff. The `street_box` and `street_rows` extension of task 23.1 is not part of this run.
- New untracked files: `tests/fixtures/geometry_pages.json`, `tests/fixtures/nyc_boston_rescore_before.json`, `tests/fixtures/street_similarity_golden.json`, `data/ref/street_names.json`.
- A search for `preread`, `confirm-spend`, `paid-eval-reader` and `record:nyc-boston` in `.kiro/hooks`, `scripts/` and `app/package.json` has one match: the existing `record:nyc-boston` script entry at `app/package.json:19`. No test, hook or script calls it. No `.github`, `.circleci`, `.gitlab-ci.yml` or `.husky` exists in the repository.
- No live Claude call and no network request was made (money guard active).
- Scratch files are only under `tests/results/tmp/`.
- Nothing was committed.

## MCP crop audit

I compared the name-side crop of each of the 10 cached people on sheet 7 of ED 31-533 (Manhattan) with the cached surname and given name, using only the `census-mcp-fixtures` tools (`list_district_pages`, `get_cached_reading`, `read_page_region` with `{ line: N }`). I looked at each crop once and made no corrections to the cached data.

Only this page has cached people in the district, and it holds exactly 10, so all 10 were audited. `Geometry_Source` is a per-page value, `detected` for this page.

| ED | file | line | Geometry_Source | cached surname | cached given name | verdict | note |
|---|---|---|---|---|---|---|---|
| 31-533 | 43290879-New_York-009353-0008.jpg | 1 | detected | Prostak | John | match | Surname and given name both legible. |
| 31-533 | 43290879-New_York-009353-0008.jpg | 2 | detected | Prostak | Sylvia | match | Ditto dash stands for the surname, so the given name was judged: "Sylvia" matches. |
| 31-533 | 43290879-New_York-009353-0008.jpg | 3 | detected | Fukman | John | match | Ink reads Fukman. The "u" is a little open but not ambiguous. |
| 31-533 | 43290879-New_York-009353-0008.jpg | 4 | detected | Zuback | John | match | Clear. |
| 31-533 | 43290879-New_York-009353-0008.jpg | 5 | detected | Pazineta | Michael | unclear | The last letter could be "a" or "s" (Pazineta / Pazinets). Rest of the surname matches. |
| 31-533 | 43290879-New_York-009353-0008.jpg | 6 | detected | Liptak | Anna | match | Clear. |
| 31-533 | 43290879-New_York-009353-0008.jpg | 7 | detected | Felix | Fanny | match | Clear. |
| 31-533 | 43290879-New_York-009353-0008.jpg | 8 | detected | Fields | Betty | match | The "l" is tall and close to a "t" (Fields / Fietds). Read as Fields. |
| 31-533 | 43290879-New_York-009353-0008.jpg | 9 | detected | Reeko | Joseph | match | Clear. |
| 31-533 | 43290879-New_York-009353-0008.jpg | 10 | detected | Reeko | Julia | match | Ditto arrow stands for the surname, so the given name was judged: the initial is written like the "J" of Joseph on line 9. |

Result: 9 match, 0 mismatch, 1 unclear. The two ditto lines (2 and 10) were judged on the given name.

### Re-run through the `evidence-auditor` agent (25 Nov 2026)

The audit was re-run in a fresh Kiro session with the custom agent `.kiro/agents/evidence-auditor.json` (census-mcp requirement 12). The agent can read repository files and call the four `census-mcp-fixtures` tools, and nothing else. It used 1 `get_cached_reading` and 10 `read_page_region` `{ line: N }` calls, wrote no files, and declined to run the regression script because it has no shell. That refusal shows the restriction holds. It used about 1.2 credits.

Result: 8 match, 1 mismatch, 1 unclear. Two lines differ from the first audit:

| line | cached | first audit | auditor agent | coordinator, looking at the same crop |
|---|---|---|---|---|
| 5 | Pazineta, Michael | unclear | mismatch: the last letter is s/t-like, not "a" | The ink reads "Pazinets". Mismatch is fair. |
| 8 | Fields, Betty | match | unclear: the fourth letter has a crossbar, "l" or "t" | It is written "Fietds" with a crossed letter. Unclear is fair. |

As before, no cached reading was corrected. The record page shows the ink beside every name, so a reader can judge these two lines themselves. Two independent passes disagreeing on 2 of 10 hard letters is the kind of uncertainty the evidence crops exist to expose.
