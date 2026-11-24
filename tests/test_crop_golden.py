"""The committed crop geometry table equals a fresh run of lib.crop() geometry (page-reader task 2.4)."""
import json, os

import crop_golden
import lib


def test_committed_table_equals_fresh_computation():
    with open(crop_golden.OUT, "rb") as fh:
        committed = fh.read()
    assert committed == crop_golden.render(crop_golden.build()).encode("utf-8")
    assert b"\r" not in committed


def test_table_shape_and_limits():
    table = json.load(open(crop_golden.OUT))
    rows = table["rows"]
    per_box = {name: [r for r in rows if r["box"] == name] for name in ("strip", "top")}
    assert set(r["box"] for r in rows) == {"strip", "top"}
    assert len(per_box["strip"]) == len(per_box["top"]) >= 2000
    assert table["boxes"] == {"strip": list(lib.BOX_STRIP), "top": list(lib.BOX_TOP)}
    for r in rows:
        left, top, right, bottom, width, height = r["geometry"]
        assert 0 <= left < right <= r["W"] and 0 <= top < bottom <= r["H"]
        assert max(width, height) <= 2576 and width * height <= 3_750_000


def test_stand_in_geometry_matches_a_real_pil_image():
    """The pixel-free stand-in must give what lib.crop() gives on a real bitmap file."""
    from PIL import Image
    import tempfile

    tmp_dir = os.path.join(lib.RESULTS, "tmp")
    os.makedirs(tmp_dir, exist_ok=True)
    for W, H in ((1000, 1000), (4300, 4900), (3001, 2999)):
        with tempfile.TemporaryDirectory(dir=tmp_dir) as d:
            path = os.path.join(d, "blank.png")
            Image.new("L", (W, H)).save(path)
            for box in (lib.BOX_STRIP, lib.BOX_TOP):
                real = lib.crop(path, box).size
                assert tuple(crop_golden.geometry(W, H, box)[4:]) == real
