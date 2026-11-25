"""Map_Builder: one Map_Tile per ED with a non-null outline. Spec: .kiro/specs/experience/design.md section 10, Requirement 13.

usage: .venv/bin/python pipeline/build_map_tiles.py [--tiger-dir data/tiger] [--outlines data/outlines] [--out app/public/map]

Offline: reads only the local TIGER edges/featnames zips (data/fetch_data.sh) and the committed outlines, no network.
For each ED the tile holds today's road (MTFCC S1100-S1740), railroad (R1011) and water (H*) edges, clipped to the Frame_Box
of the outline (see frame_box: the outline's bbox grown to at least 500 m across, or 1.6x its size when larger, and
never less than 150 m beyond the outline on a side, with the
aspect kept between 0.6 and 1.2; the web map frames its view with the same rule), simplified (Douglas-Peucker, 2 m; for a tile that is
still over the gzip limit the tolerance is raised and pieces shorter than it are dropped), quantized to a 4096 grid over that box and delta-encoded.

Tile (`<ed>.<sha8>.json`, compact JSON, sorted keys, no timestamp):
  {"bbox": [minlon, minlat, maxlon, maxlat], "ed": "31-533", "q": 4096, "streets": [{"c": 1, "l": [[x0, y0, dx1, dy1, ...]], "n": "E 7th St"}], "v": 1}
  decode: lon = minlon + x / q * (maxlon - minlon), lat = minlat + y / q * (maxlat - minlat) (y grows northwards);
  x0, y0 are absolute grid values, every later pair is the step from the previous point.
  c (street class): 0 primary/secondary (S1100, S1200), 1 local (S1400), 2 other road, 3 rail, 4 water.
`manifest.json` is {"<ed>": "<ed>.<sha8>.json"} with sorted keys.

Exit codes: 0 ok; 2 preflight (missing TIGER or outline file); 1 a limit is exceeded (a tile above 30 KB gzip or the tiles
together above 20 MB): the 10 largest files are printed and nothing is written.
"""
import argparse, gzip, hashlib, json, math, os, re, sys
from collections import defaultdict
from typing import NamedTuple
from lib import DATA, REPO, RESULTS, TIGER_DIR
from tiger_test import read_shp, read_dbf

COUNTIES = {"manhattan": "36061", "boston": "25025"}
# The map frame rule (mirrored in app/src/lib/ui/mapGeometry.ts, makeFrame): metres per degree, and the least extent.
FRAME_M_PER_DEG = 111000.0
FRAME_MIN_M = 500.0
FRAME_MARGIN_M = 150.0  # never less than this beyond the outline: the Vanished_Street test reads streets 150 m out
FRAME_SCALE = 1.6
FRAME_MIN_ASPECT = 0.6
FRAME_MAX_ASPECT = 1.2
SIMPLIFY_M = 2.0
SIMPLIFY_STEPS = (1.0, 1.5, 2.25, 3.4, 5.0, 7.5, 11.0, 17.0, 25.0, 40.0)  # multipliers of SIMPLIFY_M, tried in order
Q = 4096
MAX_TILE_GZIP = 30 * 1024
MAX_TOTAL = 20 * 1024 * 1024
OUTLINES_DIR = os.path.join(DATA, "outlines")
OUT_DIR = os.path.join(REPO, "app", "public", "map")
REPORT = os.path.join(RESULTS, "tmp", "map-tiles-report.json")
M_PER_DEG_LAT = 110540.0
M_PER_DEG_LON_EQ = 111320.0
TILE_FILE = re.compile(r"^[0-9A-Za-z-]+\.[0-9a-f]{8}\.json$")
CELL = 0.01  # degrees, edge index grid


class TileEdge(NamedTuple):
    cls: int       # street class, see the module docstring
    name: str
    pts: tuple     # ((lon, lat), ...)


def edge_class(mtfcc):
    """Street class of a TIGER MTFCC, or None when the edge is not drawn."""
    m = mtfcc or ""
    if m[:1] == "S" and "S1100" <= m <= "S1740":
        return 0 if m in ("S1100", "S1200") else 1 if m == "S1400" else 2
    if m == "R1011":
        return 3
    if m[:1] == "H":
        return 4
    return None


def load_edges(county, tiger_dir=None):
    """Drawn edges of one county from the local TIGER zips, in shapefile order. Read the way tiger2.load reads them
    (same reader, same files); tiger2.load itself drops the MTFCC that the street class needs."""
    tiger_dir = tiger_dir or TIGER_DIR
    base = f"tl_2024_{county}_edges"
    r = read_shp(os.path.join(tiger_dir, base + ".zip"), base)
    fields = [f[0] for f in r.fields[1:]]
    fb = f"tl_2024_{county}_featnames"
    fr = read_dbf(os.path.join(tiger_dir, fb + ".zip"), fb)
    ff = [f[0] for f in fr.fields[1:]]
    alt = defaultdict(set)
    for rec in fr.iterRecords():
        d = dict(zip(ff, rec))
        if d.get("FULLNAME"):
            alt[int(d["TLID"])].add(d["FULLNAME"])
    out = []
    for sr in r.iterShapeRecords():
        d = dict(zip(fields, sr.record))
        cls = edge_class(d.get("MTFCC"))
        pts = tuple((round(x, 6), round(y, 6)) for (x, y) in sr.shape.points)
        if cls is None or len(pts) < 2:
            continue
        name = d.get("FULLNAME") or min(alt.get(int(d["TLID"]), ()), default="")
        out.append(TileEdge(cls, name, pts))
    return out


# ---------- geometry ----------
def geometry_bbox(geometry):
    """(minlon, minlat, maxlon, maxlat) of a Polygon or MultiPolygon."""
    xs, ys = [], []

    def walk(c):
        if c and isinstance(c[0], (int, float)):
            xs.append(c[0]); ys.append(c[1])
        else:
            for k in c:
                walk(k)
    walk(geometry["coordinates"])
    return (min(xs), min(ys), max(xs), max(ys))


def frame_box(bbox):
    """The Frame_Box of an outline bbox: grown (about its centre) to at least FRAME_MIN_M across, or FRAME_SCALE times
    its size when that is larger, each way; then the height/width ratio is kept within 0.6 and 1.2 by widening the
    short side. Lengths are in degrees of latitude (lon scaled by cos of the middle latitude), as in the web map, so
    that the browser frames exactly this box. Rounded to 6 dp (the tile stores this rounded box)."""
    x0, y0, x1, y1 = bbox
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    k = math.cos(math.radians(cy))
    min_deg = FRAME_MIN_M / FRAME_M_PER_DEG
    pad = 2 * FRAME_MARGIN_M / FRAME_M_PER_DEG
    w = max(FRAME_SCALE * (x1 - x0) * k, (x1 - x0) * k + pad, min_deg)
    h = max(FRAME_SCALE * (y1 - y0), (y1 - y0) + pad, min_deg)
    if h / w < FRAME_MIN_ASPECT:
        h = FRAME_MIN_ASPECT * w
    elif h / w > FRAME_MAX_ASPECT:
        w = h / FRAME_MAX_ASPECT
    return (round(cx - w / 2 / k, 6), round(cy - h / 2, 6), round(cx + w / 2 / k, 6), round(cy + h / 2, 6))


def clip_segment(p, q, box):
    """Liang-Barsky. Returns (a, b, a_is_p) or None. a is p itself when p is inside, so pieces chain exactly."""
    x0, y0, x1, y1 = box
    dx, dy = q[0] - p[0], q[1] - p[1]
    t0, t1 = 0.0, 1.0
    for pk, qk in ((-dx, p[0] - x0), (dx, x1 - p[0]), (-dy, p[1] - y0), (dy, y1 - p[1])):
        if pk == 0:
            if qk < 0:
                return None
            continue
        t = qk / pk
        if pk < 0:
            if t > t1:
                return None
            t0 = max(t0, t)
        else:
            if t < t0:
                return None
            t1 = min(t1, t)
    a = p if t0 == 0.0 else (p[0] + t0 * dx, p[1] + t0 * dy)
    b = q if t1 == 1.0 else (p[0] + t1 * dx, p[1] + t1 * dy)
    return a, b, t0 == 0.0


def clip_polyline(pts, box):
    """Pieces of a polyline inside the box (each a list of points)."""
    pieces, cur = [], None
    for p, q in zip(pts, pts[1:]):
        c = clip_segment(p, q, box)
        if c is None:
            cur = None
            continue
        a, b, joined = c
        if cur is not None and joined:
            cur.append(b)
        else:
            cur = [a, b]
            pieces.append(cur)
        if b != q:  # left the box inside this segment
            cur = None
    return pieces


def douglas_peucker(pts, tol):
    """Douglas-Peucker on planar points (same unit as tol); iterative, ties keep the first farthest point."""
    n = len(pts)
    if n < 3:
        return list(pts)
    keep = [False] * n
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        i, j = stack.pop()
        ax, ay = pts[i]; bx, by = pts[j]
        dx, dy = bx - ax, by - ay
        L2 = dx * dx + dy * dy
        far, fd = -1, tol
        for k in range(i + 1, j):
            px, py = pts[k]
            if L2 == 0:
                d = math.hypot(px - ax, py - ay)
            else:
                t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / L2))
                d = math.hypot(px - ax - t * dx, py - ay - t * dy)
            if d > fd:
                far, fd = k, d
        if far >= 0:
            keep[far] = True
            stack.append((i, far)); stack.append((far, j))
    return [p for p, k in zip(pts, keep) if k]


def simplify(piece, lat0, tol=SIMPLIFY_M):
    kx = M_PER_DEG_LON_EQ * math.cos(math.radians(lat0))
    xy = [(x * kx, y * M_PER_DEG_LAT) for x, y in piece]
    kept = douglas_peucker(xy, tol)
    out, j = [], 0
    # map kept points back to the source points (kept is an ordered subsequence)
    for p, s in zip(xy, piece):
        if j < len(kept) and p == kept[j]:
            out.append(s); j += 1
    return out


def path_length_m(piece, lat0):
    kx = M_PER_DEG_LON_EQ * math.cos(math.radians(lat0))
    return sum(math.hypot((b[0] - a[0]) * kx, (b[1] - a[1]) * M_PER_DEG_LAT) for a, b in zip(piece, piece[1:]))


def quantize(piece, box):
    """Grid points of a piece with consecutive duplicates removed."""
    x0, y0, x1, y1 = box
    sx, sy = Q / (x1 - x0), Q / (y1 - y0)
    out = []
    for x, y in piece:
        g = (min(Q, max(0, round((x - x0) * sx))), min(Q, max(0, round((y - y0) * sy))))
        if not out or out[-1] != g:
            out.append(g)
    return out


def delta_encode(grid):
    flat = [grid[0][0], grid[0][1]]
    for (ax, ay), (bx, by) in zip(grid, grid[1:]):
        flat += [bx - ax, by - ay]
    return flat


def chain(lines):
    """Join lines of one street that meet end to start (deterministic: lines are sorted first, ties broken by order)."""
    lines = sorted(lines)
    by_start = defaultdict(list)
    for i, l in enumerate(lines):
        by_start[l[0]].append(i)
    used, out = set(), []
    for i, l in enumerate(lines):
        if i in used:
            continue
        used.add(i)
        cur = list(l)
        while True:
            nxt = next((j for j in by_start.get(cur[-1], ()) if j not in used), None)
            if nxt is None:
                break
            used.add(nxt)
            cur += lines[nxt][1:]
        out.append(cur)
    return out


def make_tile(ed, box, edges, tol=SIMPLIFY_M):
    """Tile dict of one ED from the edges that reach `box`, simplified at `tol` metres."""
    lat0 = (box[1] + box[3]) / 2
    groups = defaultdict(list)
    for e in edges:
        for piece in clip_polyline(e.pts, box):
            kept = simplify(piece, lat0, tol)
            if tol > SIMPLIFY_M and path_length_m(kept, lat0) < tol:
                continue  # dust at this tolerance: the lines of the largest districts, where a stub is not a street
            grid = quantize(kept, box)
            if len(grid) >= 2:
                groups[(e.cls, e.name)].append(tuple(grid))
    streets = [{"c": c, "l": [delta_encode(g) for g in chain(ls)], "n": n} for (c, n), ls in sorted(groups.items())]
    return {"bbox": list(box), "ed": ed, "q": Q, "streets": streets, "v": 1}


def tile_bytes(tile):
    return json.dumps(tile, sort_keys=True, separators=(",", ":")).encode("ascii")


# ---------- edge index ----------
class EdgeIndex:
    """Uniform grid over edge bboxes, so one ED query does not scan the county."""

    def __init__(self, edges):
        self.edges = edges
        self.cells = defaultdict(list)
        for i, e in enumerate(edges):
            xs = [p[0] for p in e.pts]; ys = [p[1] for p in e.pts]
            for cx in range(math.floor(min(xs) / CELL), math.floor(max(xs) / CELL) + 1):
                for cy in range(math.floor(min(ys) / CELL), math.floor(max(ys) / CELL) + 1):
                    self.cells[(cx, cy)].append(i)

    def query(self, box):
        ids = set()
        for cx in range(math.floor(box[0] / CELL), math.floor(box[2] / CELL) + 1):
            for cy in range(math.floor(box[1] / CELL), math.floor(box[3] / CELL) + 1):
                ids.update(self.cells.get((cx, cy), ()))
        return [self.edges[i] for i in sorted(ids)]


# ---------- build ----------
def build(features_by_city, edges_by_city):
    """{ed: bytes} for every feature with a non-null geometry, plus the ED ids skipped for a null outline.
    features_by_city: {city: [feature, ...]}; edges_by_city: {city: [TileEdge, ...]}."""
    tiles, skipped = {}, []
    for city in sorted(features_by_city):
        index = EdgeIndex(edges_by_city[city])
        for f in sorted(features_by_city[city], key=lambda f: f["properties"]["ed"]):
            ed = f["properties"]["ed"]
            if not f.get("geometry"):
                skipped.append(ed)
                continue
            if ed in tiles:
                raise ValueError(f"ED {ed} appears twice")
            box = frame_box(geometry_bbox(f["geometry"]))
            edges = index.query(box)
            # The tolerance rises only for a tile that is still over the gzip limit (the largest districts).
            for step in SIMPLIFY_STEPS:
                data = tile_bytes(make_tile(ed, box, edges, SIMPLIFY_M * step))
                if gzip_size(data) <= MAX_TILE_GZIP:
                    break
            tiles[ed] = data
    return tiles, skipped


def sha8(data):
    return hashlib.sha256(data).hexdigest()[:8]


def gzip_size(data):
    return len(gzip.compress(data, 9, mtime=0))


def check_limits(tiles):
    """(problems, ten largest) for {ed: bytes}. The largest are by gzip size, then name."""
    sizes = sorted(((gzip_size(b), len(b), ed) for ed, b in tiles.items()), key=lambda s: (-s[0], s[2]))
    total = sum(len(b) for b in tiles.values())
    problems = []
    over = [s for s in sizes if s[0] > MAX_TILE_GZIP]
    if over:
        problems.append(f"{len(over)} tile(s) above {MAX_TILE_GZIP // 1024} KB gzip")
    if total > MAX_TOTAL:
        problems.append(f"tiles total {total} bytes, above {MAX_TOTAL // (1024 * 1024)} MB")
    return problems, sizes[:10], sizes, total


def write_outputs(tiles, out_dir):
    """Write tiles and manifest.json; delete stale tile files. Returns the manifest."""
    os.makedirs(out_dir, exist_ok=True)
    manifest = {ed: f"{ed}.{sha8(b)}.json" for ed, b in sorted(tiles.items())}
    for ed, name in manifest.items():
        path = os.path.join(out_dir, name)
        with open(path + ".part", "wb") as fh:
            fh.write(tiles[ed])
        os.replace(path + ".part", path)
    mpath = os.path.join(out_dir, "manifest.json")
    with open(mpath + ".part", "w", encoding="ascii", newline="\n") as fh:
        json.dump(manifest, fh, sort_keys=True, separators=(",", ":"))
        fh.write("\n")
    os.replace(mpath + ".part", mpath)
    keep = set(manifest.values())
    for f in os.listdir(out_dir):
        if TILE_FILE.match(f) and f not in keep:
            os.remove(os.path.join(out_dir, f))
    return manifest


def write_report(report, path=REPORT):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(report, fh, indent=1, sort_keys=True)
        fh.write("\n")


def main(argv=None):
    ap = argparse.ArgumentParser(description="Build the per-ED Map_Tiles (offline).")
    ap.add_argument("--tiger-dir", default=TIGER_DIR)
    ap.add_argument("--outlines", default=OUTLINES_DIR)
    ap.add_argument("--out", default=OUT_DIR)
    ap.add_argument("--report", default=REPORT)
    a = ap.parse_args(argv)

    features, edges = {}, {}
    for city, county in COUNTIES.items():
        opath = os.path.join(a.outlines, f"{city}.geojson")
        missing = [p for p in [opath] + [os.path.join(a.tiger_dir, f"tl_2024_{county}_{k}.zip") for k in ("edges", "featnames")]
                   if not os.path.isfile(p)]
        if missing:
            print("missing input(s) (run data/fetch_data.sh and build_outlines.py): " + ", ".join(missing), file=sys.stderr)
            return 2
        with open(opath, encoding="utf-8") as fh:
            features[city] = json.load(fh)["features"]
        edges[city] = load_edges(county, a.tiger_dir)

    tiles, skipped = build(features, edges)
    problems, largest, sizes, total = check_limits(tiles)
    report = {
        "tiles": len(tiles), "skipped_null_outline": len(skipped), "total_bytes": total,
        "total_gzip_bytes": sum(s[0] for s in sizes),
        "largest": [{"ed": ed, "gzip": g, "bytes": n} for g, n, ed in largest],
        "largest_raw": [{"ed": ed, "gzip": g, "bytes": n} for g, n, ed in sorted(sizes, key=lambda s: (-s[1], s[2]))[:3]],
        "problems": problems,
    }
    write_report(report, a.report)
    if problems:
        print("Map_Builder: " + "; ".join(problems) + ". Nothing written. Largest 10 (gzip bytes, raw bytes, ED):", file=sys.stderr)
        for g, n, ed in largest:
            print(f"  {g:>7} {n:>8} {ed}", file=sys.stderr)
        return 1
    write_outputs(tiles, a.out)
    print(f"{len(tiles)} tiles, {total} bytes raw, largest gzip {largest[0][0] if largest else 0} bytes; {len(skipped)} EDs have no outline")
    return 0


if __name__ == "__main__":
    sys.exit(main())
