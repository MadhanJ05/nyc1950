"""Quick mock: colourise the 1951 aerial from luminance + data masks (parks, streets) + texture (water, no-data)."""
import math, sys, os
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage
import shapefile

REPO = "/Users/madhan/kiroween/previous-occupants"
TILES = f"{REPO}/app/tests/fixtures/map-tiles"
OUT = os.path.dirname(os.path.abspath(__file__))


def stitch(layer, z, xs, ys):
    im = Image.new("L", (256 * len(xs), 256 * len(ys)), 255)
    for i, x in enumerate(xs):
        for j, y in enumerate(ys):
            p = f"{TILES}/{layer}/{z}/{x}/{y}.jpg"
            if os.path.exists(p):
                im.paste(Image.open(p).convert("L"), (i * 256, j * 256))
    return im


def proj(z, x0, y0):
    n = 2 ** z * 256
    def f(lon, lat):
        px = (lon + 180) / 360 * n - x0 * 256
        py = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n - y0 * 256
        return px, py
    return f


def signed_area(ring):
    a = 0.0
    for (x1, y1), (x2, y2) in zip(ring, ring[1:] + ring[:1]):
        a += x1 * y2 - x2 * y1
    return a / 2


def fill_shape(d, sh, f):
    pts = sh.points
    parts = list(sh.parts) + [len(pts)]
    rings = [pts[a:b] for a, b in zip(parts[:-1], parts[1:])]
    # shapefile: outer rings clockwise (negative area in lon/lat), holes counter-clockwise
    for r in rings:
        if signed_area(r) < 0:
            d.polygon([f(*p) for p in r], fill=255)
    for r in rings:
        if signed_area(r) > 0:
            d.polygon([f(*p) for p in r], fill=0)


def masks(z, x0, y0, w, h):
    f = proj(z, x0, y0)
    mpp = 156543.03 * math.cos(math.radians(40.76)) / 2 ** z  # metres per pixel
    park = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(park)
    r = shapefile.Reader(f"{REPO}/data/tiger/tl_2024_36_arealm.zip")
    for sr in r.iterShapeRecords():
        if sr.record["MTFCC"] not in ("K2180", "K2181", "K2182", "K2183", "K2184", "K2185", "K2186", "K2187", "K2188", "K2189", "K2190"):
            continue
        b = sr.shape.bbox
        if b[2] < -74.06 or b[0] > -73.88 or b[3] < 40.68 or b[1] > 40.90:
            continue
        fill_shape(d, sr.shape, f)
    road = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(road)
    e = shapefile.Reader(f"{REPO}/data/tiger/tl_2024_36061_edges.zip")
    for sr in e.iterShapeRecords():
        m = sr.record["MTFCC"]
        if not m.startswith("S1"):
            continue
        width_m = 26 if m in ("S1100", "S1200") else 16
        name = sr.record["FULLNAME"] or ""
        if "Ave" in name or "Broadway" in name or "Blvd" in name:
            width_m = 30
        wpx = max(1, int(round(width_m / mpp)))
        d.line([f(*p) for p in sr.shape.points], fill=255, width=wpx, joint="curve")
    water = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(water)
    import glob
    for zp in glob.glob("/private/tmp/claude-501/-Users-madhan-kiroween/d300a224-568c-444c-8908-f98b5902a2f3/scratchpad/dl/*_areawater.zip"):
        r = shapefile.Reader(zp)
        for sh in r.iterShapes():
            b = sh.bbox
            if b[2] < -74.10 or b[0] > -73.85 or b[3] < 40.65 or b[1] > 40.92:
                continue
            fill_shape(d, sh, f)
    return np.asarray(park, np.float32) / 255, np.asarray(road, np.float32) / 255, mpp, np.asarray(water, np.float32) / 255


def ramp(L, stops):
    """stops: list of (l, (r,g,b)); L in 0..1 -> rgb float."""
    ls = [s[0] for s in stops]
    out = np.zeros(L.shape + (3,), np.float32)
    for c in range(3):
        out[..., c] = np.interp(L, ls, [s[1][c] for s in stops])
    return out


def hexrgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


PALETTES = {
    "stone": {  # modern, calm: warm limestone city, slate-teal water, sage parks
        "built": [(0, "#1a1918"), (0.30, "#4a4540"), (0.58, "#8f857a"), (0.82, "#d4cabb"), (1, "#f5f0e7")],
        "brick": [(0, "#1b1614"), (0.30, "#4d3a32"), (0.58, "#8e6c5c"), (0.82, "#cfb7a5"), (1, "#f1e7dd")],
        "road": [(0, "#222325"), (0.4, "#5d5f60"), (0.7, "#9c9d9a"), (1, "#e6e6e2")],
        "park": [(0, "#141c15"), (0.30, "#2c3f2c"), (0.58, "#5a7550"), (0.82, "#a3b38a"), (1, "#dde3c8")],
        "water": [(0, "#0c1f27"), (0.35, "#1b3c48"), (0.65, "#356170"), (1, "#7fa3ad")],
        "nodata": "#121110",
    },
    "warm": {  # hand-tinted postcard, warm
        "built": [(0, "#1c1916"), (0.35, "#5e4c3e"), (0.62, "#a68e74"), (0.85, "#e2d3bb"), (1, "#f6eee0")],
        "brick": [(0, "#1c1512"), (0.35, "#5a3a2e"), (0.62, "#9a6a52"), (0.85, "#d7b8a0"), (1, "#f2e6da")],
        "road": [(0, "#26262a"), (0.4, "#6b6a68"), (0.7, "#a9a59d"), (1, "#e9e6df")],
        "park": [(0, "#121c14"), (0.35, "#2f4630"), (0.6, "#5f7a4c"), (0.85, "#a9b585"), (1, "#dfe2c4")],
        "water": [(0, "#0b1a22"), (0.4, "#1f3c4a"), (0.7, "#3f6474"), (1, "#8fb0b8")],
        "nodata": "#141210",
    },
}


def colorize(gray, park, road, mpp, pal, dwater):
    g = np.asarray(gray, np.float32) / 255
    # per-image contrast stretch on valid (non-blank) pixels
    lo, hi = np.percentile(g, [1, 99.5])
    L = np.clip((g - lo) / max(1e-3, hi - lo), 0, 1)
    # texture: local std at ~20 m
    k = max(3, int(round(20 / mpp)) | 1)
    mean = ndimage.uniform_filter(g, k)
    var = ndimage.uniform_filter(g * g, k) - mean * mean
    std = np.sqrt(np.clip(var, 0, None))
    # no-data: bright and flat
    big = max(9, int(round(120 / mpp)) | 1)
    meanb = ndimage.uniform_filter(g, big)
    stdb = np.sqrt(np.clip(ndimage.uniform_filter(g * g, big) - meanb ** 2, 0, None))
    nodata = ((meanb > 0.80) & (stdb < 0.035)).astype(np.float32)
    nodata = ndimage.binary_opening(nodata > 0.5, iterations=2)
    nodata = ndimage.binary_dilation(nodata, iterations=max(2, int(25 / mpp))).astype(np.float32)
    # water: today's TIGER water polygons, plus smooth photo water next to them (1951 shoreline differs: no
    # Battery Park City yet), minus bright structures standing in the water (piers, ships)
    tex = ((stdb < 0.055) & (meanb < 0.80))
    near = ndimage.binary_dilation(dwater > 0.5, iterations=max(1, int(300 / mpp)))
    water = (dwater > 0.5) | (tex & near)
    Ls = ndimage.gaussian_filter(L, max(0.8, 2 / mpp))
    wmed = float(np.median(L[water])) if water.any() else 0.4
    land = ~(dwater > 0.5)
    shore = ndimage.binary_dilation(land, iterations=max(1, int(350 / mpp)))
    structure = ndimage.binary_opening(Ls > wmed + 0.20, iterations=1) & shore
    water = water & ~structure & (nodata < 0.5)
    water = ndimage.binary_opening(water, iterations=1).astype(np.float32)
    # trees outside mapped parks: dark + textured blobs (street trees / backyards) -> slight green
    feather = lambda m, r: np.asarray(Image.fromarray((m * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(r)), np.float32) / 255
    fr = max(1.0, 3 / mpp)
    park_f = feather(park, fr)
    road_f = feather(road, fr) * (1 - park_f) * (0.0 if mpp > 5 else 0.55)
    water_f = feather(water, fr * 2)
    nodata_f = feather(nodata, fr * 3)
    # water: smooth the photo grain for a calm, modern surface
    Lw = ndimage.gaussian_filter(L, max(1, 6 / mpp)) * 0.6 + L * 0.4
    # rooftops: alternate warm stone and brick by local block brightness
    blockmean = ndimage.gaussian_filter(L, max(2, 25 / mpp))
    brickness = np.clip((0.55 - blockmean) * 3 + 0.5, 0, 1) * 0.45
    built = ramp(L, [(a, hexrgb(c)) for a, c in pal["built"]]) * (1 - brickness[..., None]) + \
        ramp(L, [(a, hexrgb(c)) for a, c in pal["brick"]]) * brickness[..., None]
    rgb = built
    rgb = rgb * (1 - road_f[..., None]) + ramp(L, [(a, hexrgb(c)) for a, c in pal["road"]]) * road_f[..., None]
    rgb = rgb * (1 - park_f[..., None]) + ramp(L, [(a, hexrgb(c)) for a, c in pal["park"]]) * park_f[..., None]
    rgb = rgb * (1 - water_f[..., None]) + ramp(Lw, [(a, hexrgb(c)) for a, c in pal["water"]]) * water_f[..., None]
    nd = np.array(hexrgb(pal["nodata"]), np.float32)
    rgb = rgb * (1 - nodata_f[..., None]) + nd * nodata_f[..., None]
    return Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8), "RGB")


def run(name, layer, z, xs, ys, pal="stone"):
    gray = stitch(layer, z, xs, ys)
    park, road, mpp, dwater = masks(z, xs[0], ys[0], gray.width, gray.height)
    col = colorize(gray, park, road, mpp, PALETTES[pal], dwater)
    col.save(f"{OUT}/{name}_color.png")
    gray.convert("RGB").save(f"{OUT}/{name}_gray.png")
    side = Image.new("RGB", (gray.width * 2 + 16, gray.height), (255, 255, 255))
    side.paste(gray.convert("RGB"), (0, 0))
    side.paste(col, (gray.width + 16, 0))
    side.save(f"{OUT}/{name}_side.png")
    print(name, gray.size, f"{mpp:.2f} m/px")


if __name__ == "__main__":
    run("z14_midtown", "1951", 14, list(range(4822, 4829)), list(range(6154, 6161)))
    run("z16_eastvillage", "1951", 16, list(range(19296, 19301)), list(range(24624, 24628)))
