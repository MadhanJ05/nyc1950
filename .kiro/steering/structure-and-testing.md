---
inclusion: always
---
# Repository structure and testing

```
app/                 Next.js app (to be created by specs)
pipeline/            offline Python: resolver prototype (tiger2.py), readers, scoring
data/fetch_data.sh   downloads public NARA metadata + TIGER files into data/ (gitignored)
data/outlines/       generated district outlines (GeoJSON), committed
tests/fixtures/      hand-made answer keys + 64 real 1950 addresses with known districts
tests/baselines/     measured results; new versions must match or beat them
tests/results/       local run outputs (gitignored); scratch files go in tests/results/tmp/, never /tmp
docs/                findings and design notes
.kiro/               steering, specs, hooks
```

## Answer keys (transcribed by hand from the original pages; do not edit them to make a test pass)
- `house_numbers_key.json`: 29 sheets, 371 written house numbers (Chicago ED 103-4373, Detroit ED 85-254).
- `households_key.json`: 82 people on 3 sheets. Fields marked `"?"` are illegible and not scored.
- `resolver_addresses_round1.json` (29: Chicago, Detroit, DC, Minneapolis, Hutchinson MN) and `resolver_addresses_nyc_boston.json` (35: Manhattan, Boston). Format: `[id, state, city, truth_ed, address, "City, ST"]`.

## Accuracy floors (regressions fail the build)
| Measure | Floor |
|---|---|
| House numbers (Sonnet) | ≥ 99% |
| Names, close match | ≥ 95% |
| Manhattan resolver | ≥ 15 / 17 |
| Boston resolver | ≥ 7 / 18 today; target ≥ 13 / 18 |

## Commands
- `.venv/bin/pytest -q`: offline, free, about 2 s. Run after every change.
- `RUN_SLOW=1 .venv/bin/pytest -q tests/test_resolver_regression.py`: resolver regression, free (Census geocoder plus cache), about 1 min.
- Any script that calls Claude costs money: needs approval first.
