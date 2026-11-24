"""Python reference counts for the page-reader scorer parity test (free, offline, no API calls).

Runs score.score, score.lookups and run_households.score on the 4 committed recordings against the
hand-made answer keys and writes tests/baselines/reader_python_reference.json. The TypeScript scorer
(app/scripts/reader-eval/score.ts) must reproduce these counts exactly (Requirements 5.11, 14.3, 14.4).

usage: .venv/bin/python pipeline/reader_reference.py          # (re)write the reference file
"""
import json, os
from lib import FIXTURES, BASELINES, RESULTS
import score as S
import run_households as RH  # importing only defines functions; the API client is created under __main__

REFERENCE = os.path.join(BASELINES, "reader_python_reference.json")

SCAN_RECORDINGS = {"haiku_strip": "pages_haiku_strip.json", "sonnet_strip": "pages_sonnet_strip.json"}
HOUSEHOLD_RECORDINGS = {"haiku": "households_haiku.json", "sonnet": "households_sonnet.json"}

SCAN_COUNT_FIELDS = ["entries", "missed", "extra", "house_entries", "house_ok", "unit_ok",
                     "apt_only", "apt_only_noinvent", "low_conf", "low_conf_wrong"]


def _load(path):
    with open(path) as f:
        return json.load(f)


def build_reference():
    key = _load(os.path.join(FIXTURES, "house_numbers_key.json"))
    hkey = _load(os.path.join(FIXTURES, "households_key.json"))
    out = {"scans": {}, "households": {}}
    for name, fname in SCAN_RECORDINGS.items():
        res = _load(os.path.join(BASELINES, fname))
        tags = [t for t in key if t in res]
        st, errs = S.score(key, res, list(key))
        out["scans"][name] = {
            "file": fname,
            "pages_scored": len(list(key)),
            "pages_in_recording": len([t for t in key if t in res]),
            "counts": {f: int(st.get(f, 0)) for f in SCAN_COUNT_FIELDS},
            "error_count": len(errs),
            "lookups": S.lookups(key, res, tags),
        }
    for name, fname in HOUSEHOLD_RECORDINGS.items():
        res = _load(os.path.join(BASELINES, fname))
        tot, errs = RH.score(hkey, res)
        out["households"][name] = {
            "file": fname,
            "fields": {f: [int(v[0]), int(v[1])] for f, v in tot.items()},
            "error_count": len(errs),
            "missed_persons": sum(1 for e in errs if e[2] == "MISSED"),
        }
    return out


def render(ref):
    return json.dumps(ref, indent=2, sort_keys=True) + "\n"


def write_reference(ref=None):
    text = render(ref if ref is not None else build_reference())
    tmp_dir = os.path.join(RESULTS, "tmp")
    os.makedirs(tmp_dir, exist_ok=True)
    tmp = os.path.join(tmp_dir, "reader_python_reference.json.tmp")
    with open(tmp, "w", newline="\n") as f:
        f.write(text)
    os.replace(tmp, REFERENCE)  # same filesystem (both under the repo)
    return REFERENCE


if __name__ == "__main__":
    print("wrote", write_reference())
