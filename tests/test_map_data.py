"""Shared Map_Data writer (pipeline/map_data.py). Offline, free. nyc-map Requirements 39.2, 39.5, 39.6, 54.4, 54.5."""
import gzip, hashlib, json, math, os, random
import pytest
import map_data as M


@pytest.fixture
def dirs(tmp_path):
    out = tmp_path / "map-data"
    manifest = tmp_path / "lib" / "dataManifest.json"
    manifest.parent.mkdir()
    manifest.write_text("{}\n")
    return out, manifest


def fc(n):
    return {"type": "FeatureCollection",
            "features": [{"type": "Feature", "properties": {"n": f"W {n}th St", "c": "street"},
                          "geometry": {"type": "LineString", "coordinates": [[-73.99, 40.75], [-73.98, 40.76]]}}]}


def test_bytes_are_compact_sorted_and_deterministic():
    a = {"z": 1, "a": {"y": [1, 2], "b": "Mott St"}}
    b = {"a": {"b": "Mott St", "y": [1, 2]}, "z": 1}
    assert M.data_bytes(a) == M.data_bytes(b) == b'{"a":{"b":"Mott St","y":[1,2]},"z":1}'
    assert M.data_bytes({"n": "Caf\u00e9"}) == '{"n":"Caf\u00e9"}'.encode("utf-8")
    with pytest.raises(ValueError):
        M.data_bytes({"x": float("nan")})


def test_name_carries_sha8_of_the_bytes():
    data = M.data_bytes(fc(52))
    assert M.sha8(data) == hashlib.sha256(data).hexdigest()[:8]
    name = M.hashed_name("streets", data)
    assert name == f"streets.{M.sha8(data)}.json" and M.DATA_FILE.match(name)
    with pytest.raises(ValueError):
        M.hashed_name("glyphs", data)  # glyphs are .pbf stacks written by the Glyph_Builder, not a JSON set


def test_write_removes_the_previous_file_of_the_same_set_only(dirs):
    out, manifest = dirs
    first = M.write_sets({"streets": M.data_bytes(fc(52)), "avenues": M.data_bytes(fc(1))}, str(out), str(manifest))
    (out / "streets_extra.0123abcd.json").write_text("{}")  # another set's name pattern: untouched
    second = M.write_sets({"streets": M.data_bytes(fc(53))}, str(out), str(manifest))
    files = sorted(os.listdir(out))
    assert second["streets"] != first["streets"]
    assert files == sorted([first["avenues"], second["streets"], "streets_extra.0123abcd.json"])
    for name in (first["avenues"], second["streets"]):
        data = (out / name).read_bytes()
        assert name.split(".")[1] == M.sha8(data)  # Req 54.5: the name's hash matches the content
    # Writing the same data again is a no-op on disk.
    again = M.write_sets({"streets": M.data_bytes(fc(53))}, str(out), str(manifest))
    assert again == second and sorted(os.listdir(out)) == files
    # "landmarks" and "landmarks_fixture" share a prefix: rewriting one never removes the other.
    lm = M.write_sets({"landmarks": b"[1]", "landmarks_fixture": b"[2]"}, str(out), str(manifest))
    lm2 = M.write_sets({"landmarks": b"[3]"}, str(out), str(manifest))
    assert lm["landmarks_fixture"] in os.listdir(out) and lm["landmarks"] not in os.listdir(out)
    assert lm2["landmarks"] in os.listdir(out)


def test_manifest_merge_is_sorted_and_keeps_other_keys(dirs):
    out, manifest = dirs
    manifest.write_text(json.dumps({"glyphs": {"mono": "plex-mono-500.3fa2c1d0", "text": "inter-tight-600.0badf00d"},
                                    "landmarks_fixture": None}))
    names = M.write_sets({"vanished": b"[]", "districts": b"{}"}, str(out), str(manifest))
    text = manifest.read_text()
    m = json.loads(text)
    assert list(m) == sorted(m) == ["districts", "glyphs", "landmarks_fixture", "vanished"]
    assert m["vanished"] == names["vanished"] and m["landmarks_fixture"] is None
    assert m["glyphs"]["mono"] == "plex-mono-500.3fa2c1d0"
    assert text.endswith("}\n")
    with pytest.raises(ValueError):
        M.merge_manifest({"tiles": "x"}, str(manifest))


def test_unknown_set_writes_nothing(dirs):
    out, manifest = dirs
    with pytest.raises(ValueError):
        M.write_sets({"streets": b"{}", "roads": b"{}"}, str(out), str(manifest))
    assert not out.exists() and manifest.read_text() == "{}\n"


def test_douglas_peucker_on_the_ground():
    # A 1 km line east-west at 40.8 N with a 1.5 m bump in the middle and points 10 m apart.
    lat = 40.8
    kx = 111320.0 * math.cos(math.radians(lat))
    line = [[-73.95 + i * 10 / kx, lat] for i in range(101)]
    line[50][1] += 1.5 / 110540.0
    assert M.simplify_ground(line, 2.0) == [line[0], line[-1]]  # bump below 2 m: gone
    kept = M.simplify_ground(line, 1.0)
    assert line[50] in kept and len(kept) < 10  # bump above 1 m: kept, with its 1 m shoulders
    # A noisy north-south line: every dropped point lies within tol of the kept polyline, on the ground.
    rnd = random.Random(7)
    noisy = [[-73.97 + rnd.uniform(-1, 1) * 3e-6, 40.75 + i * 1e-4] for i in range(200)]
    for tol in (0.5, 2.0, 8.0):
        s = M.simplify_ground(noisy, tol)
        assert s[0] == noisy[0] and s[-1] == noisy[-1]
        assert all(p in noisy for p in s)
        for p in noisy:
            assert min(seg_dist(p, a, b) for a, b in zip(s, s[1:])) <= tol + 1e-6


def seg_dist(p, a, b):
    lat0 = 40.75
    kx = 111320.0 * math.cos(math.radians(lat0))
    P, A, B = [(q[0] * kx, q[1] * 110540.0) for q in (p, a, b)]
    dx, dy = B[0] - A[0], B[1] - A[1]
    L2 = dx * dx + dy * dy
    t = 0.0 if L2 == 0 else max(0.0, min(1.0, ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / L2))
    return math.hypot(P[0] - A[0] - t * dx, P[1] - A[1] - t * dy)


def test_five_decimal_rounding_and_duplicates():
    assert M.round_coords([[-73.987654321, 40.7512349], [[-0.000001, 1.0]]]) == [[-73.98765, 40.75123], [[0.0, 1.0]]]
    assert json.dumps(M.round_coords([-0.000001])) == "[0.0]"
    line = [[-73.9876541, 40.7512341], [-73.9876542, 40.7512342], [-73.98, 40.76]]
    assert M.simplify_line(line, 0.1) == [[-73.98765, 40.75123], [-73.98, 40.76]]
    for p in M.simplify_line([[-73.9 + i * 1.234567e-4, 40.7 + (i % 3) * 3.3e-5] for i in range(50)], 2.0):
        assert all(abs(v * 1e5 - round(v * 1e5)) < 1e-6 for v in p)


def test_gzip_limits_and_exit_codes(dirs, capsys):
    out, manifest = dirs
    big = os.urandom(25 * 1024)  # incompressible: above the 20 KB Vanished_Street_Set limit
    with pytest.raises(M.CheckFailed, match=r"vanished \d+ bytes gzip, limit 20480"):
        M.check_gzip_limits({"vanished": big, "streets": big})
    assert M.gzip_size(b"x" * 1000) == len(gzip.compress(b"x" * 1000, 9, mtime=0))

    def failing(_argv):
        M.check_gzip_limits({"vanished": big})
        M.write_sets({"vanished": big}, str(out), str(manifest))

    def missing(_argv):
        raise M.MissingInput("data/ref/street_names_1950.json")

    def ok(_argv):
        M.write_sets({"vanished": b"[]"}, str(out), str(manifest))

    assert M.run(failing) == 1 and not out.exists() and manifest.read_text() == "{}\n"
    assert M.run(missing) == 2
    assert M.run(ok) == 0 and json.loads(manifest.read_text())["vanished"].startswith("vanished.")
    assert "nothing written" in capsys.readouterr().err


def test_committed_manifest_is_valid():
    m = M.read_manifest()
    assert set(m) <= set(M.MANIFEST_KEYS)
    for k, v in m.items():
        if k == "glyphs" or v is None:
            continue
        assert M.DATA_FILE.match(v) and v.startswith(k + ".")
