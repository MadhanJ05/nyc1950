"""Map_Builder on a synthetic network. Offline, free. Experience requirements 13.1-13.3 (frame rule: 13.13)."""
import gzip, json, math, random
import pytest
import build_map_tiles as B


def feature(ed, x0, y0, x1, y1):
    ring = [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]
    return {"properties": {"ed": ed}, "geometry": {"type": "Polygon", "coordinates": [ring]}}


def wiggle(seed, x0, y0, n=400, step=0.00004):
    """A noisy long street: many points, so that simplification matters."""
    rnd = random.Random(seed)
    pts, x, y = [], x0, y0
    for _ in range(n):
        pts.append((round(x, 6), round(y, 6)))
        x += step
        y += rnd.uniform(-1, 1) * step * 0.6
    return B.TileEdge(1, f"Wiggle {seed}", tuple(pts))


LON, LAT = -73.98, 40.72
NETWORK = [B.TileEdge(0, "Avenue A", ((LON, LAT - 0.01), (LON, LAT + 0.01))), B.TileEdge(3, "", ((LON - 0.01, LAT), (LON + 0.01, LAT)))]
FEATURES = {"manhattan": [feature("31-2", LON - 0.001, LAT - 0.001, LON + 0.001, LAT + 0.001), feature("31-1", LON, LAT, LON + 0.002, LAT + 0.001)]}


def test_frame_box_is_500_m_across_for_a_small_district():
    x0, y0, x1, y1 = B.frame_box((LON, LAT, LON + 0.0005, LAT + 0.0005))  # about 40 m
    k = math.cos(math.radians(LAT))
    assert (x1 - x0) * k * B.FRAME_M_PER_DEG == pytest.approx(500, rel=0.01)
    assert (y1 - y0) * B.FRAME_M_PER_DEG == pytest.approx(500, rel=0.01)


def test_frame_box_is_1_6_times_a_large_district_and_keeps_the_aspect():
    k = math.cos(math.radians(LAT))
    bw, bh = 0.02 / k, 0.015  # about 2.2 km by 1.7 km
    x0, y0, x1, y1 = B.frame_box((LON, LAT, LON + bw, LAT + bh))
    assert (x1 - x0) * k == pytest.approx(1.6 * 0.02, rel=1e-3)
    assert (y1 - y0) == pytest.approx(1.6 * 0.015, rel=1e-3)
    # A tall thin district is widened to an aspect of 1.2 at most.
    x0, y0, x1, y1 = B.frame_box((LON, LAT, LON + 0.0002, LAT + 0.01))
    assert (y1 - y0) / ((x1 - x0) * k) == pytest.approx(B.FRAME_MAX_ASPECT, rel=1e-3)


def test_frame_box_reaches_150_m_beyond_the_outline_on_every_side():
    k = math.cos(math.radians(LAT))
    for metres in (200, 312, 400, 480, 600):
        d = metres / B.FRAME_M_PER_DEG
        x0, y0, x1, y1 = B.frame_box((LON, LAT, LON + d / k, LAT + d))
        assert (LON - x0) * k * B.FRAME_M_PER_DEG >= 149.5 and (LAT - y0) * B.FRAME_M_PER_DEG >= 149.5
        assert (x1 - LON - d / k) * k * B.FRAME_M_PER_DEG >= 149.5 and (y1 - LAT - d) * B.FRAME_M_PER_DEG >= 149.5


def test_frame_box_contains_the_outline_and_is_centred_on_it():
    bbox = (LON, LAT, LON + 0.003, LAT + 0.001)
    x0, y0, x1, y1 = B.frame_box(bbox)
    assert x0 < bbox[0] and y0 < bbox[1] and x1 > bbox[2] and y1 > bbox[3]
    assert (x0 + x1) / 2 == pytest.approx(LON + 0.0015, abs=2e-6)


def test_one_tile_per_outlined_ed_and_the_null_outline_is_skipped():
    feats = {"manhattan": FEATURES["manhattan"] + [{"properties": {"ed": "31-3"}, "geometry": None}]}
    tiles, skipped = B.build(feats, {"manhattan": NETWORK})
    assert sorted(tiles) == ["31-1", "31-2"] and skipped == ["31-3"]
    tile = json.loads(tiles["31-2"])
    assert tile["bbox"] == list(B.frame_box(B.geometry_bbox(FEATURES["manhattan"][0]["geometry"])))
    assert {s["n"] for s in tile["streets"]} == {"Avenue A", ""}


def test_build_is_byte_identical_on_the_same_input_and_in_any_input_order():
    a, _ = B.build(FEATURES, {"manhattan": NETWORK})
    b, _ = B.build({"manhattan": list(reversed(FEATURES["manhattan"]))}, {"manhattan": list(NETWORK)})
    assert a == b


def test_write_outputs_is_byte_identical_across_runs(tmp_path):
    tiles, _ = B.build(FEATURES, {"manhattan": NETWORK})
    B.write_outputs(tiles, str(tmp_path / "a"))
    B.write_outputs(tiles, str(tmp_path / "b"))
    names = sorted(p.name for p in (tmp_path / "a").iterdir())
    assert names == sorted(p.name for p in (tmp_path / "b").iterdir()) and "manifest.json" in names
    for n in names:
        assert (tmp_path / "a" / n).read_bytes() == (tmp_path / "b" / n).read_bytes()


def test_tolerance_rises_for_a_tile_over_the_gzip_limit(monkeypatch):
    edges = [wiggle(i, LON - 0.003, LAT - 0.002 + i * 0.00002, n=2000, step=0.0000025) for i in range(60)]
    feats = {"manhattan": [feature("31-9", LON - 0.001, LAT - 0.001, LON + 0.001, LAT + 0.001)]}
    monkeypatch.setattr(B, "MAX_TILE_GZIP", 10**9)
    loose, _ = B.build(feats, {"manhattan": edges})
    limit = int(B.gzip_size(loose["31-9"]) * 0.8)
    monkeypatch.setattr(B, "MAX_TILE_GZIP", limit)
    tight, _ = B.build(feats, {"manhattan": edges})
    assert B.gzip_size(tight["31-9"]) <= limit < B.gzip_size(loose["31-9"])


def test_check_limits_reports_a_tile_over_the_gzip_limit_and_a_total_over_20_mb():
    rnd = random.Random(1)
    noisy = bytes(rnd.randrange(256) for _ in range(B.MAX_TILE_GZIP + 5000))
    problems, largest, _, _ = B.check_limits({"31-1": noisy, "31-2": b"{}"})
    assert any("KB gzip" in p for p in problems) and largest[0][2] == "31-1"
    problems, _, _, _ = B.check_limits({"a": b"x" * (B.MAX_TOTAL + 1)})
    assert any("MB" in p for p in problems)
    assert gzip.compress(b"{}") and B.check_limits({"31-2": b"{}"})[0] == []
