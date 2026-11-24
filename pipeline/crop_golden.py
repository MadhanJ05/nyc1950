"""Write tests/fixtures/crop_geometry_golden.json: the crop geometry of lib.crop() for many page sizes.

Free and offline (page-reader task 2.4, Property 3). The TypeScript `cropBox` in
app/src/lib/reader/images.ts is checked against this table by app/tests/reader/cropParity.test.ts.

The geometry comes from the real `lib.crop()`. `lib.crop()` takes a file path and opens it with PIL, so
this script swaps `Image.open` for a stand-in that has a size but no pixels. `lib.crop()` itself runs
unchanged: `convert`, `size`, `crop` and `resize` are the only calls it makes on the image, and the
stand-in records the crop box and the resize size it is given. No 8,000 x 8,000 bitmap is allocated.

Usage: python pipeline/crop_golden.py [--check]
"""
import json, os, random, sys
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lib  # noqa: E402  (no network at import time; creates data/cache/pages and tests/results if missing)

OUT = os.path.join(lib.FIXTURES, "crop_geometry_golden.json")
SEED = 1950
N_RANDOM = 2000
LO, HI = 1000, 8000
# Corner sizes: every combination of these values for W and H.
CORNER_VALUES = (1000, 1001, 2575, 2576, 2577, 4300, 4900, 7999, 8000)
# Typical real scan sizes (width, height), added as fixed rows.
TYPICAL = ((4300, 4900),)
BOXES = {"strip": lib.BOX_STRIP, "top": lib.BOX_TOP}
# Street_Crop box (page-reader requirement 3.9, design 18.1). Defined here, not in lib.py, which stays unchanged.
# Column 1 (street names, written vertically in Manhattan and Boston); same vertical band as BOX_STRIP.
STREET_BOX = (7.4, 17, 1.9, 52)
# The Street_Crop is rotated 90 degrees clockwise, so its output width and height are the stand-in's height and width.
STREET_SIZE_STEP = 500


class _Sized:
    """An image with a size and no pixels. Records what lib.crop() asks of it."""

    def __init__(self, size, log):
        self.size = size
        self._log = log

    def convert(self, mode):
        return self

    def crop(self, box):
        self._log["box"] = tuple(box)
        return _Sized((box[2] - box[0], box[3] - box[1]), self._log)

    def resize(self, size, resample=None):
        self._log["resized"] = tuple(size)
        return _Sized(tuple(size), self._log)


def geometry(W, H, box_pct):
    """(left, top, right, bottom, width, height) from the real lib.crop() for a W x H page."""
    log = {}
    with mock.patch.object(lib.Image, "open", lambda path: _Sized((W, H), log)):
        out = lib.crop("<no file>", box_pct)
    left, top, right, bottom = log["box"]
    width, height = out.size
    return [left, top, right, bottom, width, height]


def sizes():
    rng = random.Random(SEED)
    out = {(rng.randint(LO, HI), rng.randint(LO, HI)) for _ in range(N_RANDOM)}
    while len(out) < N_RANDOM:  # a duplicate draw is replaced, so the count is always N_RANDOM
        out.add((rng.randint(LO, HI), rng.randint(LO, HI)))
    corners = {(w, h) for w in CORNER_VALUES for h in CORNER_VALUES}
    return sorted(out | corners | set(TYPICAL))


def street_geometry(W, H):
    """(left, top, right, bottom, out_width, out_height) of the Street_Crop: box from lib.crop(), size rotated."""
    left, top, right, bottom, width, height = geometry(W, H, STREET_BOX)
    return [left, top, right, bottom, height, width]


def street_sizes():
    multiples = range(LO, HI + 1, STREET_SIZE_STEP)
    return sorted(set(sizes()) | {(w, h) for w in multiples for h in multiples})


def build():
    rows = []
    for name in sorted(BOXES):
        for W, H in sizes():
            rows.append({"box": name, "W": W, "H": H, "geometry": geometry(W, H, BOXES[name])})
    return {
        "schema_version": 1,
        "seed": SEED,
        "geometry_order": ["left", "top", "right", "bottom", "width", "height"],
        "boxes": {name: list(b) for name, b in sorted(BOXES.items())},
        "max_edge": 2576,
        "max_pixels": 3_750_000,
        "rows": rows,
        "street_box": list(STREET_BOX),
        "street_rows": [{"W": W, "H": H, "geometry": street_geometry(W, H)} for W, H in street_sizes()],
    }


def render(table):
    return json.dumps(table, sort_keys=True, separators=(",", ":")) + "\n"


def main(argv):
    text = render(build())
    if "--check" in argv:
        with open(OUT, "rb") as fh:
            same = fh.read() == text.encode("utf-8")
        print("golden table is up to date" if same else "golden table is STALE")
        return 0 if same else 1
    tmp = OUT + ".tmp"
    with open(tmp, "wb") as fh:  # bytes, so the file has LF endings on every platform
        fh.write(text.encode("utf-8"))
    os.replace(tmp, OUT)
    print(f"wrote {OUT}: {len(text.encode('utf-8'))} bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
