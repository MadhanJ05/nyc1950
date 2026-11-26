"""Shoreline_Builder (nyc-map task 6B.2; Requirements 59.1 to 59.6; design section 24.2).

`.venv/bin/python pipeline/build_shoreline_1950.py`, offline, no network. Writes `data/ref/shoreline_1950.json`, the
1950 water of the Manhattan_Tile_Bounds: `{ version, sha8, source, water: [Polygon], piers: [Polygon] }`, polygons as
lists of rings of `[lon, lat]` at 6 decimals (even-odd), sorted.

Inputs:
- TIGER 2024 AREAWATER of the six counties the bounds reach (the seed, and the fallback);
- `data/ref/shoreline_corrections.json`: sourced water polygons for land made after 1950 (Battery Park City at least),
  applied last;
- the Shoreline_Tile_Set (`data/shoreline-tiles/1951/15/<x>/<y>.jpg`, recorded once by the coordinator, design 24.1).

Without the Shoreline_Tile_Set (Req 59.3) the water is TIGER water plus the corrections, there are no pier polygons,
and the report says `shoreline_tiles_missing`. The photo classification of design 24.2 (seeded grow of dark, smooth
water within 400 m of the TIGER shore, piers as land) runs only when that tile set is present.

Report: `tests/results/tmp/shoreline-report.json` with the source, the counts and each correction's area. Exit codes as
map_data.run.
"""
import argparse, json, math, os, sys
from collections import deque

import build_colour_masks as C
import map_data
from lib import DATA, REPO, RESULTS, TIGER_DIR

OUT = os.path.join(DATA, "ref", "shoreline_1950.json")
TILES = os.path.join(DATA, "shoreline-tiles", "1951", "15")
REPORT = os.path.join(RESULTS, "tmp", "shoreline-report.json")


def ring_area_m2(ring):
    """Absolute area (m²) of a closed [lon, lat] ring, equirectangular at its mean latitude."""
    lat0 = sum(p[1] for p in ring) / len(ring)
    kx = 111320.0 * math.cos(math.radians(lat0))
    s = 0.0
    for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
        s += (x1 * kx) * (y2 * 110540.0) - (x2 * kx) * (y1 * 110540.0)
    return abs(s) / 2


def tiles_present(path=TILES):
    if not os.path.isdir(path):
        return 0
    return sum(1 for x in os.listdir(path) if os.path.isdir(os.path.join(path, x))
               for f in os.listdir(os.path.join(path, x)) if f.endswith(".jpg"))


# ---------- the photo pass (design 24.2), Pillow only ----------
Z = 15
TILE = 256
BAND_M = 400.0           # piers are looked for within this distance of TIGER land
DIFF = 22                # a pixel this far (gray levels) from the local water level is a structure
RANGE = 34               # or one whose 5 x 5 gray range is this large (pier edges, ships)
NO_DATA_GRAY = 232       # the blank survey area is near-white and is never a structure
MIN_PIER_PX = 70         # about 1,600 m² at zoom 15 (4.8 m px): smaller pieces are noise, buoys or small boats
RIVER_M2 = 1_000_000     # piers are looked for only on water bodies this large (rivers, harbour), not park lakes
NO_DATA_MARGIN_PX = 12   # the bright fringe at the edge of the blank survey area is never a structure
REVIEW = os.path.join(RESULTS, "tmp", "shoreline-review.png")


def _world_px(lon, lat):
    n = 2 ** Z * TILE
    phi = math.radians(lat)
    return ((lon + 180) / 360 * n, (1 - math.log(math.tan(phi) + 1 / math.cos(phi)) / math.pi) / 2 * n)


def _lonlat(px, py):
    n = 2 ** Z * TILE
    lon = px / n * 360 - 180
    lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * py / n))))
    return lon, lat


def read_tiles(path=TILES):
    """{(x, y): path} of the recorded zoom 15 tiles."""
    out = {}
    if not os.path.isdir(path):
        return out
    for x in sorted(os.listdir(path)):
        d = os.path.join(path, x)
        if not os.path.isdir(d):
            continue
        for f in sorted(os.listdir(d)):
            if f.endswith(".jpg"):
                out[(int(x), int(f[:-4]))] = os.path.join(d, f)
    return out


BRIDGE_NAME = __import__("re").compile(r"\b(Brg|Bridge|Viaduct)\b")
BRIDGE_PX = 11           # about 50 m: a bridge deck and its shadow
BRIDGE_REACH_M = 1200.0  # each end of a Manhattan bridge line is carried this far on, across the county line mid-river


def bridge_lines(tiger_dir=TIGER_DIR):
    """[lon, lat] polylines of the Manhattan edges named as bridges or viaducts (TIGER 2024)."""
    base = "tl_2024_36061_edges"
    r = C._reader(os.path.join(tiger_dir, base + ".zip"), base)
    fields = [f[0] for f in r.fields[1:]]
    out = []
    for sr in r.iterShapeRecords():
        name = dict(zip(fields, sr.record)).get("FULLNAME")
        if isinstance(name, str) and BRIDGE_NAME.search(name) and len(sr.shape.points) >= 2:
            out.append([list(p) for p in sr.shape.points])
    return out


def _extend(line, reach_m):
    """The line with its two end segments carried on by reach_m on the ground."""
    def far(a, b):
        lat0 = (a[1] + b[1]) / 2
        kx = 111320.0 * math.cos(math.radians(lat0))
        dx, dy = (b[0] - a[0]) * kx, (b[1] - a[1]) * 110540.0
        L = math.hypot(dx, dy) or 1.0
        return [b[0] + dx / L * reach_m / kx, b[1] + dy / L * reach_m / 110540.0]
    return [far(line[1], line[0])] + line + [far(line[-2], line[-1])]


def find_piers(tiles, tiger_water, bridges=()):
    """Pier polygons ([lon, lat] rings, even-odd) traced from the recorded tiles, and the review image."""
    from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageMath
    xs = [x for x, _ in tiles]
    ys = [y for _, y in tiles]
    x0, y0 = min(xs), min(ys)
    W, H = (max(xs) - x0 + 1) * TILE, (max(ys) - y0 + 1) * TILE
    ox, oy = x0 * TILE, y0 * TILE
    gray = Image.new("L", (W, H), 255)
    have = Image.new("L", (W, H), 0)
    for (x, y), f in sorted(tiles.items()):
        with Image.open(f) as im:
            gray.paste(im.convert("L"), ((x - x0) * TILE, (y - y0) * TILE))
        have.paste(255, ((x - x0) * TILE, (y - y0) * TILE, (x - x0 + 1) * TILE, (y - y0 + 1) * TILE))
    # TIGER water in mosaic pixels (outer ring filled, holes cleared).
    water = Image.new("L", (W, H), 0)
    d = ImageDraw.Draw(water)
    rivers = [p for p in tiger_water if p and ring_area_m2(p[0]) >= RIVER_M2]
    for poly in rivers:
        for i, ring in enumerate(poly):
            pts = [(_world_px(lon, lat)[0] - ox, _world_px(lon, lat)[1] - oy) for lon, lat in ring]
            if len(pts) >= 3:
                d.polygon(pts, fill=255 if i == 0 else 0)
    land = ImageChops.invert(water)
    # The band: land grown by BAND_M, at 1/8 scale (about 38 m px), then back to full size.
    small = land.resize((max(1, W // 8), max(1, H // 8)), Image.BOX).point(lambda v: 255 if v > 0 else 0)
    steps = max(1, round(BAND_M / (8 * 4.77)))
    for _ in range(steps):
        small = small.filter(ImageFilter.MaxFilter(3))
    band = small.resize((W, H), Image.NEAREST)
    # The local water level: the mean gray of smooth water pixels over about 300 m, at 1/16 scale.
    rng = ImageChops.subtract(gray.filter(ImageFilter.MaxFilter(5)), gray.filter(ImageFilter.MinFilter(5)))
    smooth = rng.point(lambda v: 255 if v < 18 else 0)
    calm = ImageChops.multiply(ImageChops.multiply(water, smooth), gray.point(lambda v: 255 if v < NO_DATA_GRAY else 0))
    sw, sh = max(1, W // 16), max(1, H // 16)
    num = ImageMath.lambda_eval(lambda a: a["g"] * a["m"] / 255.0, g=gray.convert("F"), m=calm.convert("F")).resize((sw, sh), Image.BOX)
    den = calm.convert("F").resize((sw, sh), Image.BOX)
    level = ImageMath.lambda_eval(lambda a: a["n"] * 255.0 / (a["d"] + 0.001), n=num, d=den).resize((W, H), Image.BILINEAR)
    diff = ImageMath.lambda_eval(lambda a: abs(a["g"] - a["l"]), g=gray.convert("F"), l=level).convert("L")
    struct = ImageChops.lighter(diff.point(lambda v: 255 if v > DIFF else 0), rng.point(lambda v: 255 if v > RANGE else 0))
    # The blank survey area (and anything not recorded), grown by NO_DATA_MARGIN_PX at 1/4 scale.
    blank = ImageChops.lighter(gray.point(lambda v: 255 if v >= NO_DATA_GRAY else 0), ImageChops.invert(have))
    bs = blank.resize((max(1, W // 4), max(1, H // 4)), Image.BOX).point(lambda v: 255 if v > 0 else 0)
    bs = bs.filter(ImageFilter.MaxFilter(2 * (NO_DATA_MARGIN_PX // 4) + 1))
    clear = ImageChops.invert(bs.resize((W, H), Image.NEAREST))
    # Bridge decks over the rivers are not piers.
    deck = Image.new("L", (W, H), 0)
    dd = ImageDraw.Draw(deck)
    for line in bridges:
        pts = [(_world_px(lon, lat)[0] - ox, _world_px(lon, lat)[1] - oy) for lon, lat in _extend(line, BRIDGE_REACH_M)]
        dd.line(pts, fill=255, width=BRIDGE_PX)
    for m in (water, band, clear, ImageChops.invert(deck)):
        struct = ImageChops.multiply(struct, m)
    # Closing then opening by one pixel: fill pier interiors, drop specks.
    struct = struct.filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.MinFilter(3))
    struct = struct.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.MaxFilter(3))
    struct = ImageChops.multiply(struct, water)
    # Components joined to TIGER land (the bulkhead) and large enough are piers.
    sp = struct.tobytes()
    lp = land.tobytes()
    seen = bytearray(W * H)
    keep = bytearray(W * H)
    for start in range(W * H):
        if sp[start] == 0 or seen[start]:
            continue
        comp, touches = [], False
        q = deque([start])
        seen[start] = 1
        while q:
            p = q.popleft()
            comp.append(p)
            x, y = p % W, p // W
            for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
                if 0 <= nx < W and 0 <= ny < H:
                    np_ = ny * W + nx
                    if lp[np_]:
                        touches = True
                    elif sp[np_] and not seen[np_]:
                        seen[np_] = 1
                        q.append(np_)
        if touches and len(comp) >= MIN_PIER_PX:
            for p in comp:
                keep[p] = 1
    # Every traced ring (outer edges and holes, consistently wound) in one even-odd polygon: it fills back to the mask.
    rings = []
    for ring in trace_rings(keep, W, H):
        ll = [list(_lonlat(px + ox, py + oy)) for px, py in ring]
        s2 = C.simplify_ring(ll, 2.0)
        if s2:
            rings.append(s2)
    piers = [rings] if rings else []
    review = gray.convert("RGB")
    over = Image.new("RGB", (W, H), (232, 180, 90))
    review.paste(over, (0, 0), Image.frombytes("L", (W, H), bytes(255 if v else 0 for v in keep)))
    edge = ImageChops.subtract(water.filter(ImageFilter.MaxFilter(3)), water)
    review.paste(Image.new("RGB", (W, H), (60, 140, 220)), (0, 0), edge)
    return piers, review.resize((W // 2, H // 2), Image.BOX), sum(keep)


def trace_rings(mask, W, H):
    """Closed rings along pixel edges around the set pixels of a W x H mask (inside on the left), as pixel-corner points
    with collinear runs merged. Outer boundaries and holes both come out; even-odd fill gives the mask back."""
    on = lambda x, y: 0 <= x < W and 0 <= y < H and mask[y * W + x] == 1
    nxt = {}
    for y in range(H):
        row = y * W
        for x in range(W):
            if not mask[row + x]:
                continue
            if not on(x, y - 1):
                nxt.setdefault((x, y), []).append((x + 1, y))
            if not on(x + 1, y):
                nxt.setdefault((x + 1, y), []).append((x + 1, y + 1))
            if not on(x, y + 1):
                nxt.setdefault((x + 1, y + 1), []).append((x, y + 1))
            if not on(x - 1, y):
                nxt.setdefault((x, y + 1), []).append((x, y))
    rings = []
    for start in sorted(nxt):
        while nxt.get(start):
            ring = [start]
            cur = nxt[start].pop()
            while cur != start:
                ring.append(cur)
                cur = nxt[cur].pop()
            ring.append(start)
            # merge collinear points
            out = [ring[0]]
            for i in range(1, len(ring) - 1):
                a, b, c = out[-1], ring[i], ring[i + 1]
                if (b[0] - a[0]) * (c[1] - b[1]) != (b[1] - a[1]) * (c[0] - b[0]):
                    out.append(b)
            out.append(ring[-1])
            if len(out) >= 4:
                rings.append(out)
    return rings


def build(tiger_water, corrections, tiles=0, piers=()):
    """The Shoreline_1950 object and its report from in-memory inputs. Order-free: polygons are sorted."""
    key = lambda p: json.dumps(p, separators=(",", ":"))
    water = list(tiger_water)
    fixes = []
    for c in corrections.get("water", ()):
        ring = C.simplify_ring(c["ring"]) or c["ring"]
        water.append([ring])
        fixes.append({"id": c.get("id"), "kind": "water in 1950", "area_m2": round(ring_area_m2(ring))})
    source = "tiger_areawater+corrections" if tiles == 0 else "tiger_areawater+corrections+1951_piers"
    doc = {"piers": sorted(piers, key=key), "source": source, "version": 1, "water": sorted(water, key=key)}
    doc["sha8"] = map_data.sha8(map_data.data_bytes(doc))
    report = {
        "corrections": sorted(fixes, key=lambda f: (str(f["id"]), f["area_m2"])),
        "counts": {"water_polygons": len(doc["water"]), "pier_rings": sum(len(p) for p in doc["piers"]), "shoreline_tiles": tiles},
        "notes": ["shoreline_tiles_missing"] if tiles == 0 else ["1950 piers traced from the Shoreline_Tile_Set"],
        "pier_rings": [{"area_m2": round(ring_area_m2(r)), "at": [round(r[0][0], 5), round(r[0][1], 5)]}
                       for p in doc["piers"] for r in p if ring_area_m2(r) > 2000],
        "source": source,
    }
    return doc, report


def run_build(argv=None):
    ap = argparse.ArgumentParser(description="Build Shoreline_1950 (nyc-map Req 59).")
    ap.add_argument("--tiger-dir", default=TIGER_DIR)
    ap.add_argument("--out", default=OUT)
    ap.add_argument("--report", default=REPORT)
    args = ap.parse_args(argv)
    box = C.grown_bounds()
    tiger = C.read_water(args.tiger_dir, box)
    corrections = C.read_json(C.CORRECTIONS, {"water": []})
    tiles = read_tiles()
    piers, review, px = (find_piers(tiles, tiger, bridge_lines(args.tiger_dir)) if tiles else ([], None, 0))
    doc, report = build(tiger, corrections, len(tiles), piers)
    if review is not None:
        os.makedirs(os.path.dirname(REVIEW), exist_ok=True)
        review.save(REVIEW)
        report["review_image"] = os.path.relpath(REVIEW, REPO)
    map_data._write_atomic(args.out, map_data.data_bytes(doc) + b"\n")
    os.makedirs(os.path.dirname(args.report), exist_ok=True)
    with open(args.report, "w", encoding="utf-8") as fh:
        json.dump(report, fh, sort_keys=True, indent=1)
        fh.write("\n")
    print(f"shoreline 1950: {len(doc['water'])} water polygons, {report['counts']['pier_rings']} pier rings ({doc['source']}); "
          f"{', '.join(report['notes'])}; sha8 {doc['sha8']}")
    print(f"report: {os.path.relpath(args.report, REPO)}")


def main(argv=None):
    return map_data.run(run_build, argv)


if __name__ == "__main__":
    sys.exit(main())
