"""data/fetch_data.sh and the landmark downloads (Requirements 7.7-7.9). Offline and free: nothing is downloaded.

The first group reads the script as text. The last two run a COPY of the script in a temp directory with a fake
`curl` first on PATH (no network is used; the fake only records the URL and writes a file or fails), to check that a
failed download makes the script exit non-zero and name that file.
"""
import os, re, shutil, stat, subprocess

import pytest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPT = os.path.join(REPO, "data", "fetch_data.sh")
BASE = "https://www2.census.gov/geo/tiger/TIGER2024"
LANDMARK_FILES = {   # file -> its TIGER2024 directory
    "tl_2024_25_cousub.zip": "COUSUB", "tl_2024_36_cousub.zip": "COUSUB",
    "tl_2024_25_arealm.zip": "AREALM", "tl_2024_36_arealm.zip": "AREALM",
}


AREAWATER_COUNTIES = ("36061", "36047", "36081", "36005", "34017", "34003", "36085")   # nyc-map task 6A.1; 36085 task 25


@pytest.fixture(scope="module")
def text():
    with open(SCRIPT, encoding="utf-8") as f:
        return f.read()


def test_the_script_lists_the_four_landmark_files_under_their_tiger_directories(text):
    assert f'TIGER="{BASE}"' in text                     # the official TIGER2024 root, as for the edges and featnames
    for fname, directory in LANDMARK_FILES.items():
        assert re.search(rf"\b{directory}:{re.escape(fname)}\b", text), f"{directory}:{fname} is not listed"
    assert re.search(r'fetch "\$TIGER/\$dir/\$file" "tiger/\$file"', text)   # they land in data/tiger/, next to the others


def test_the_script_stops_or_checks_each_file(text):
    strict = re.search(r"^set -[A-Za-z]*e", text, re.M) is not None
    per_file = "|| " in text or "if curl" in text
    assert strict or per_file
    # a failed download is removed, named on stderr, and ends in a non-zero exit
    assert re.search(r'echo "download failed: .*>&2', text) and re.search(r"^\s*exit 1\b", text, re.M)
    assert "set -euo pipefail" in text and "$dest.part" in text   # no half-downloaded file is left as the result


def test_the_script_is_valid_bash():
    bash = shutil.which("bash")
    if bash is None:
        pytest.skip("bash not available")
    r = subprocess.run([bash, "-n", SCRIPT], capture_output=True, text=True)    # parse only; runs nothing
    assert r.returncode == 0, r.stderr


# ---------- the copy of the script with a fake curl ----------
FAKE_CURL = """#!/bin/sh
# records the URL; fails for the files named in $FAKE_CURL_FAIL, else writes a small file to the -o target
out=""; url=""
while [ $# -gt 0 ]; do
  case "$1" in -o) out="$2"; shift 2;; -*) shift;; *) url="$1"; shift;; esac
done
echo "$url" >> "$FAKE_CURL_LOG"
for f in $FAKE_CURL_FAIL; do case "$url" in */"$f") echo "curl: (22) The requested URL returned error: 404" >&2; exit 22;; esac; done
echo "fake download of $url" > "$out"
"""


@pytest.fixture
def sandbox(tmp_path):
    """A copy of the script in tmp/data/, the files it would skip already there, and a fake curl on PATH."""
    if shutil.which("bash") is None:
        pytest.skip("bash not available")
    data = tmp_path / "data"
    (data / "nara").mkdir(parents=True)
    (data / "tiger").mkdir()
    shutil.copy(SCRIPT, data / "fetch_data.sh")
    for st in ("ny", "ma", "il", "mi", "dc", "mn"):
        (data / "nara" / f"{st}.json").write_text("{}")
    for c in ("36061", "25025"):
        for kind in ("edges", "featnames"):
            (data / "tiger" / f"tl_2024_{c}_{kind}.zip").write_text("zip")
    for c in AREAWATER_COUNTIES:                                  # the water zips are there too: skipped
        (data / "tiger" / f"tl_2024_{c}_areawater.zip").write_text("zip")
    (data / "pluto").mkdir()
    (data / "pluto" / "pluto_manhattan.json").write_text("[]")   # PLUTO_Extract already there: skipped
    bin_ = tmp_path / "bin"
    bin_.mkdir()
    curl = bin_ / "curl"
    curl.write_text(FAKE_CURL)
    curl.chmod(curl.stat().st_mode | stat.S_IEXEC)
    log = tmp_path / "curl.log"
    log.write_text("")

    def run(fail=""):
        env = {"PATH": f"{bin_}:/usr/bin:/bin", "FAKE_CURL_LOG": str(log), "FAKE_CURL_FAIL": fail, "HOME": str(tmp_path)}
        r = subprocess.run([shutil.which("bash"), str(data / "fetch_data.sh")], capture_output=True, text=True, env=env,
                           timeout=60)
        return r, [u for u in log.read_text().split("\n") if u]
    return data, run


def test_a_failed_landmark_download_exits_non_zero_and_names_the_file(sandbox):
    data, run = sandbox
    r, urls = run(fail="tl_2024_36_arealm.zip")
    assert r.returncode == 1
    assert "download failed: tiger/tl_2024_36_arealm.zip" in r.stderr and "1 download(s) failed" in r.stderr
    assert sorted(urls) == sorted(f"{BASE}/{d}/{f}" for f, d in LANDMARK_FILES.items())   # official URLs, only these
    names = sorted(os.listdir(data / "tiger"))
    assert "tl_2024_36_arealm.zip" not in names and not any(n.endswith(".part") for n in names)
    assert {"tl_2024_25_cousub.zip", "tl_2024_36_cousub.zip", "tl_2024_25_arealm.zip"} <= set(names)  # the rest went on


def test_every_landmark_file_is_downloaded_once_and_then_skipped(sandbox):
    data, run = sandbox
    r, urls = run()
    assert r.returncode == 0, r.stderr
    assert set(os.listdir(data / "tiger")) >= set(LANDMARK_FILES) and len(urls) == 4
    r2, urls2 = run()                                     # the log is cumulative: nothing new was requested
    assert r2.returncode == 0 and urls2 == urls


# nyc-map Requirement 19.1: the PLUTO_Extract, copied verbatim from the requirement (the endpoint, then the query)
REQS = os.path.join(REPO, ".kiro", "specs", "nyc-map", "requirements.md")
PLUTO_ENDPOINT = "https://data.cityofnewyork.us/resource/64uk-42ks.json"
PLUTO_QUERY = ("$select=bbl,address,zipcode,yearbuilt,yearalter1,yearalter2,numfloors,unitsres,bldgclass,landuse,"
               "latitude,longitude&$where=borough='MN'&$limit=50000")


def test_the_pluto_extract_is_downloaded_from_the_req_19_1_url_once_and_then_skipped(sandbox):
    with open(REQS, encoding="utf-8") as f:
        reqs = f.read()
    assert f"`{PLUTO_ENDPOINT}` with the Socrata query `{PLUTO_QUERY}`" in reqs   # the constants match Req 19.1
    data, run = sandbox
    for fname in LANDMARK_FILES:                            # the landmark zips are there too ...
        (data / "tiger" / fname).write_text("zip")
    (data / "pluto" / "pluto_manhattan.json").unlink()      # ... so the PLUTO_Extract is the only file missing
    r, urls = run()
    assert r.returncode == 0, r.stderr
    assert urls == [f"{PLUTO_ENDPOINT}?{PLUTO_QUERY}"]        # exactly that URL, once, and nothing else
    out = data / "pluto" / "pluto_manhattan.json"
    assert out.stat().st_size > 0 and not (data / "pluto" / "pluto_manhattan.json.part").exists()
    r2, urls2 = run()                                       # the log is cumulative: nothing new was requested
    assert r2.returncode == 0 and urls2 == urls


def test_the_water_areas_of_every_county_in_the_tile_bounds_are_fetched_once(sandbox):
    """nyc-map task 6A.1: TIGER AREAWATER for the six counties the Manhattan_Tile_Bounds reach."""
    data, run = sandbox
    for fname in LANDMARK_FILES:
        (data / "tiger" / fname).write_text("zip")
    for c in ("36047", "34003"):
        (data / "tiger" / f"tl_2024_{c}_areawater.zip").unlink()
    r, urls = run()
    assert r.returncode == 0, r.stderr
    assert sorted(urls) == sorted(f"{BASE}/AREAWATER/tl_2024_{c}_areawater.zip" for c in ("36047", "34003"))
    r2, urls2 = run()
    assert r2.returncode == 0 and urls2 == urls
