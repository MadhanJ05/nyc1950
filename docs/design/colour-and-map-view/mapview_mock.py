"""Quick mock: the drawn 1950 'Map' view (vector), light and dark, same areas as the colour photo mock."""
import math, glob, os
from PIL import Image, ImageDraw, ImageFilter
import shapefile
import sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from mock import proj, fill_shape, REPO

OUT = os.path.dirname(os.path.abspath(__file__))
DL = "/private/tmp/claude-501/-Users-madhan-kiroween/d300a224-568c-444c-8908-f98b5902a2f3/scratchpad/dl"
SS = 2  # supersample

THEMES = {
    "light": dict(land="#EFE9DF", land_far="#E6E0D5", water="#AFC6CC", park="#C9D4B4", park_edge="#B4C29C",
                  street="#FFFDF8", street_case="#DCD3C4", ave="#FFFFFF", ave_case="#CFC4B2", rail="#A99F92",
                  el="#3A332C", el_tie="#3A332C", label="#2E241B"),
    "dark": dict(land="#1A1917", land_far="#141311", water="#0E1D22", park="#1C2A1E", park_edge="#24362A",
                 street="#3A3631", street_case="#1A1917", ave="#57504A", ave_case="#1A1917", rail="#4A453F",
                 el="#E8B45A", el_tie="#E8B45A", label="#F3EDE1"),
}


def render(name, z, x0, y0, wt, ht, theme):
    t = THEMES[theme]
    w, h = wt * 256 * SS, ht * 256 * SS
    f0 = proj(z, x0, y0)
    f = lambda lon, lat: tuple(v * SS for v in f0(lon, lat))
    mpp = 156543.03 * math.cos(math.radians(40.76)) / 2 ** z / SS
    im = Image.new("RGB", (w, h), t["land_far"])
    d = ImageDraw.Draw(im)
    # Manhattan land a touch brighter than the other boroughs: county outline from cousub (Manhattan borough)
    r = shapefile.Reader(f"{REPO}/data/tiger/tl_2024_36_cousub.zip")
    for sr in r.iterShapeRecords():
        if sr.record["COUNTYFP"] == "061":
            mask = Image.new("L", (w, h), 0)
            fill_shape(ImageDraw.Draw(mask), sr.shape, f)
            im.paste(Image.new("RGB", (w, h), t["land"]), (0, 0), mask)
    # water
    for zp in glob.glob(f"{DL}/*_areawater.zip"):
        for sh in shapefile.Reader(zp).iterShapes():
            b = sh.bbox
            if b[2] < -74.10 or b[0] > -73.85 or b[3] < 40.65 or b[1] > 40.92:
                continue
            mask = Image.new("L", (w, h), 0)
            fill_shape(ImageDraw.Draw(mask), sh, f)
            if mask.getbbox():
                im.paste(Image.new("RGB", (w, h), t["water"]), (0, 0), mask)
    # parks
    pm = Image.new("L", (w, h), 0)
    pd = ImageDraw.Draw(pm)
    for sr in shapefile.Reader(f"{REPO}/data/tiger/tl_2024_36_arealm.zip").iterShapeRecords():
        if not sr.record["MTFCC"].startswith("K218"):
            continue
        b = sr.shape.bbox
        if b[2] < -74.06 or b[0] > -73.88 or b[3] < 40.68 or b[1] > 40.90:
            continue
        fill_shape(pd, sr.shape, f)
    edge = pm.filter(ImageFilter.MaxFilter(3 * SS + 1))
    im.paste(Image.new("RGB", (w, h), t["park_edge"]), (0, 0), edge)
    im.paste(Image.new("RGB", (w, h), t["park"]), (0, 0), pm)
    # streets (Manhattan only), casing then fill; avenues wider
    edges = [sr for sr in shapefile.Reader(f"{REPO}/data/tiger/tl_2024_36061_edges.zip").iterShapeRecords()]
    roads = []
    for sr in edges:
        m = sr.record["MTFCC"]
        if not m.startswith("S1"):
            continue
        n = sr.record["FULLNAME"] or ""
        major = m in ("S1100", "S1200") or any(k in n for k in ("Ave", "Broadway", "Blvd", "Bowery", "Park Row", "Hwy", "Dr"))
        roads.append((major, [f(*p) for p in sr.shape.points]))
    scale = 1.0 if z >= 16 else (0.55 if z >= 15 else 0.35)
    for major, pts in sorted(roads, key=lambda r: r[0]):
        wm = (30 if major else 18) * scale
        wpx = max(SS, int(round(wm / mpp)))
        d.line(pts, fill=t["ave_case" if major else "street_case"], width=wpx + 2 * SS, joint="curve")
    for major, pts in sorted(roads, key=lambda r: r[0]):
        wm = (30 if major else 18) * scale
        wpx = max(SS, int(round(wm / mpp)))
        d.line(pts, fill=t["ave" if major else "street"], width=wpx, joint="curve")
    # rail
    for sr in edges:
        if sr.record["MTFCC"].startswith("R1"):
            d.line([f(*p) for p in sr.shape.points], fill=t["rail"], width=max(SS, int(4 / mpp * scale) or SS))
    # the Third Avenue El (rough for the mock: Bowery and 3rd Ave edges south of E 128th St)
    for sr in edges:
        n = sr.record["FULLNAME"] or ""
        if n in ("Bowery", "3rd Ave") and sr.shape.bbox[1] < 40.806:
            pts = [f(*p) for p in sr.shape.points]
            d.line(pts, fill=t["el"], width=max(SS, int(round(5 / mpp))), joint="curve")
    im = im.resize((wt * 256, ht * 256), Image.LANCZOS)
    im.save(f"{OUT}/{name}_{theme}.png")
    return im


if __name__ == "__main__":
    for theme in ("light", "dark"):
        a = render("map_z14", 14, 4822, 6154, 7, 7, theme)
        b = render("map_z16", 16, 19296, 24624, 5, 4, theme)
    print("done")
