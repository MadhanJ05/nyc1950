"""Shared helpers for the half-day check: metadata, page download, cropping."""
import json, os, io, time, urllib.request
from PIL import Image

Image.MAX_IMAGE_PIXELS = None
ROOT = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(ROOT)
DATA = os.path.join(REPO, "data")
CENSUS = os.path.join(DATA, "nara")            # NARA 1950 metadata JSON (data/fetch_data.sh)
TIGER_DIR = os.path.join(DATA, "tiger")        # Census TIGER/Line zips (data/fetch_data.sh)
CACHE = os.path.join(DATA, "cache", "pages")   # downloaded page images (gitignored)
FIXTURES = os.path.join(REPO, "tests", "fixtures")
BASELINES = os.path.join(REPO, "tests", "baselines")
RESULTS = os.path.join(REPO, "tests", "results")  # new run outputs (gitignored)
os.makedirs(RESULTS, exist_ok=True)
os.makedirs(CACHE, exist_ok=True)
S3 = "https://nara-1950-census.s3.us-east-2.amazonaws.com/"

STATE_FILES = {"IL": "il.json", "MI": "mi.json", "DC": "dc.json", "MN": "mn.json", "NY": "ny.json", "MA": "ma.json"}
_meta = {}


def meta(abbr):
    if abbr not in _meta:
        path = os.path.join(CENSUS, STATE_FILES[abbr])
        if not os.path.exists(path):
            raise FileNotFoundError(path)
        _meta[abbr] = json.load(open(path))
    return _meta[abbr]


def eds(abbr, place_filter=None):
    """Yield (county_name, ed_record) for a state, optionally filtered by county/city name substring."""
    for c in meta(abbr)["county/city"]:
        if place_filter and place_filter.lower() not in c["name"].lower():
            continue
        for e in c["enumeration"]:
            yield c["name"], e


def find_ed(abbr, ed):
    for cname, e in eds(abbr):
        if e["ed"] == ed:
            return cname, e
    raise KeyError(ed)


def page_path(e, idx):
    """Local path of page image idx (0-based) of an ED record, downloading from S3 if needed."""
    si = e["schedule_image"]
    f = si["files"][idx]
    local = os.path.join(CACHE, f)
    if not os.path.exists(local):
        url = S3 + si["folder"] + "/" + f
        t = time.time()
        data = urllib.request.urlopen(url, timeout=60).read()
        with open(local + ".part", "wb") as fh:
            fh.write(data)
        os.replace(local + ".part", local)
    return local


def crop(path, box_pct, max_edge=2576, max_px=3_750_000):
    """Crop by percentage box (x, y, w, h) and downscale to API limits. Returns PIL image."""
    im = Image.open(path).convert("L")
    W, H = im.size
    x, y, w, h = box_pct
    c = im.crop((int(W * x / 100), int(H * y / 100), int(W * (x + w) / 100), int(H * (y + h) / 100)))
    s = min(1.0, max_edge / max(c.size), (max_px / (c.size[0] * c.size[1])) ** 0.5)
    if s < 1.0:
        c = c.resize((int(c.size[0] * s), int(c.size[1] * s)), Image.LANCZOS)
    return c


def jpeg_bytes(im, quality=85):
    b = io.BytesIO()
    im.save(b, "JPEG", quality=quality)
    return b.getvalue()


# Crop boxes (percent of page), calibrated on several rolls; generous margins for scan offsets.
BOX_STRIP = (5, 17, 13, 52)      # line numbers, street, house number, serial: the page-finder input
BOX_LEFT = (5, 17, 30, 52)       # strip + names + relationship (for my answer key)
BOX_TOP = (5, 17, 88, 52)        # lines 1-30, all person columns: household reader input
BOX_PAGE = (0, 0, 100, 100)
