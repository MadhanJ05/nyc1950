"""Landmark_Builder (nyc-map task 7.3; Requirements 46.5, 48.1 to 48.8, 54.1; design section 18).

`.venv/bin/python pipeline/build_landmarks.py`, offline, no network. Reads the committed Landmark_Table
(`data/ref/landmarks_1950.json`), the TIGER 2024 Manhattan edges and featnames, and the Block_Rule intersections.

- A Landmark with a Point keeps it. One with no geometry, no route and a Corner_Text `location_text` ("A & B") is
  placed at that corner: the Block_Rule intersection, else the TIGER node shared by edges of both streets (corners.py,
  within 15 m), with `coord_source` "corner of A and B, TIGER/Line 2024"; else it is reported `unplaced`.
- A Landmark with a `route` becomes a Landmark_Line: each leg follows the TIGER edges of its `along` street between the
  corners of `from` and `to` (the street labels' Dijkstra walk), legs in order, simplified at 5 m. A leg that cannot be
  followed leaves the Landmark out as `route_unresolved`.
- Neighbourhoods with a point become Neighbourhood points (`nb: true`).

Landmark_Photo_Table (nyc-map task 28): `data/ref/landmark_photos.json`, the hand-checked 1939-41 tax photo of a
Landmark by its 1940 block and lot; a listed Landmark gets `photo` (that BBL) on both copies. An entry for an unknown
id, a malformed BBL, or a file that is not that lot's photo stops the build.

Writes `app/public/map-data/landmarks.<sha8>.json` (the map's fields only), the server copy `data/ref/landmarks.json`
(the card's fields, for the Here_Route and the Landmark_Card), and `tests/results/tmp/landmarks-report.json`. 40 KB gzip
limit. With no table, an empty set and `landmark_table_missing`. Exit codes as map_data.run.
"""
import argparse, json, os, re, sys
from collections import defaultdict

import block_rule
import landmark_table
import map_data
import street_key
from build_street_labels import _node_xy, corner_nodes, join_runs, read_tiger, stretch_edges
from lib import DATA, REPO, RESULTS, TIGER_DIR
from map_data import CheckFailed

TABLE = os.path.join(DATA, "ref", "landmarks_1950.json")
SERVER = os.path.join(DATA, "ref", "landmarks.json")
PHOTOS = os.path.join(DATA, "ref", "landmark_photos.json")
PHOTO_BBL_RE = re.compile(r"^1\d{9}$")
REPORT = os.path.join(RESULTS, "tmp", "landmarks-report.json")
BOUNDS = (-74.028207, 40.693425, -73.895365, 40.886811)
LINE_TOL_M = 5.0
ID_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
CORNER_RE = re.compile(r"^\s*([^&]+?)\s*&\s*([^&]+?)\s*$")
CARD_FIELDS = ("id", "name", "name_today", "kind", "status_1950", "fate", "fate_kind", "built", "note", "sources",
               "confidence", "location_text", "route_text")


def _latin(t):
    """A map label's text in U+0020-U+00FF: en and em dashes set as hyphens (Req 42.4); None stays None."""
    return t.replace("\u2013", "-").replace("\u2014", "-") if isinstance(t, str) else t


def validate(table):
    """A sorted list of (path, rule) violations (a compact Landmark_Validator: the rules the builder relies on)."""
    out = []
    ids = set()
    for i, e in enumerate(table.get("landmarks", ())):
        p = f"landmarks[{i}]"
        if not isinstance(e.get("id"), str) or not ID_RE.match(e["id"]):
            out.append((f"{p}.id", "id"))
        elif e["id"] in ids:
            out.append((f"{p}.id", "unique"))
        ids.add(e.get("id"))
        if not e.get("name"):
            out.append((f"{p}.name", "required"))
        srcs = e.get("sources") or []
        if not srcs or not all(isinstance(s, dict) and str(s.get("url", "")).startswith("https://") and s.get("title") for s in srcs):
            out.append((f"{p}.sources", "https source"))
        g = e.get("geometry")
        if g is not None:
            lon, lat = g.get("coordinates", [None, None])
            if not (isinstance(lon, (int, float)) and isinstance(lat, (int, float))):
                out.append((f"{p}.geometry", "a [lon, lat] Point"))
        if e.get("kind") in ("el", "highway") and not e.get("route"):
            out.append((f"{p}.route", "el and highway need a route"))
    return sorted(out)


def card_sources(sources):
    """The Landmark_Card's source links: one per URL, in table order. The table keeps one source per claim (each with
    its own evidence), so an article backing two facts appears twice there; the card lists it once, under its shortest
    title (a research note such as "(station table)" is dropped when a plain title for the same URL exists)."""
    order, best = [], {}
    for x in sources:
        url, title = x.get("url"), x.get("title")
        if url not in best:
            order.append(url)
            best[url] = title
        elif len(title or "") < len(best[url] or ""):
            best[url] = title
    return [{"title": best[u], "url": u} for u in order]


def photo_bbls(photos, table):
    """{Landmark id: BBL} of the Landmark_Photo_Table; raises CheckFailed on an entry the build cannot trust."""
    ids = {e.get("id") for e in table.get("landmarks", ())}
    out, bad = {}, []
    for i, p in enumerate((photos or {}).get("photos", ())):
        bbl, f = str(p.get("bbl", "")), str(p.get("file", ""))
        # The Archives' file name of a Manhattan lot (lib/photos/archive.ts archiveFileName), a letter for a second photo.
        name = f"nynyma_rec0040_1_{bbl[1:6]}_{bbl[6:10]}" if PHOTO_BBL_RE.match(bbl) else None
        if p.get("id") not in ids:
            bad.append(f"photos[{i}].id: not a Landmark")
        elif p["id"] in out:
            bad.append(f"photos[{i}].id: listed twice")
        elif name is None:
            bad.append(f"photos[{i}].bbl: a Manhattan BBL")
        elif not re.fullmatch(re.escape(name) + r"[a-z]?", f):
            bad.append(f"photos[{i}].file: the lot's own photo")
        else:
            out[p["id"]] = bbl
    if bad:
        raise CheckFailed("; ".join(bad))
    return out


def _names_index(edges, alt):
    """{Street_Key: [edges]} over FULLNAME and featnames names."""
    by = defaultdict(list)
    for e in edges:
        for n in {e.fullname} | set(alt.get(e.tlid, ())):
            k = street_key.normalize(n) if n else None
            if k is not None:
                by[k].append(e)
    return by


def _street(by, name):
    k = street_key.normalize(name)
    if k is None:
        return []
    out = list(by.get(k, ()))
    if not out:  # compatible types ("Bowery" vs "Bowery St")
        out = [e for kk, es in by.items() if kk.dir == k.dir and kk.core == k.core and (not kk.type or not k.type) for e in es]
    return sorted(set(out), key=lambda e: e.tlid)


def corner_point(a, b, by, node_xy, intersections):
    """(lon, lat) of the corner of streets a and b, or None."""
    ka, kb = street_key.normalize(a), street_key.normalize(b)
    for s, av in ((ka, b), (kb, a)):
        if s is not None:
            p = intersections.get(block_rule.intersection_key(s, av))
            if p is not None:
                return (float(p[1]), float(p[0]))
    nodes = corner_nodes(_street(by, a), _street(by, b), node_xy)
    if not nodes:
        return None
    lat, lon = node_xy[sorted(nodes)[0]]
    return (lon, lat)


ROUTE_MIN_SHARE = 0.75   # a route draws when at least this share of its legs can be followed (Req 48.4 as amended)


def route_line(route, by, node_xy):
    """([[lon, lat], ...] lines, [failing leg indexes]) of a route; lines is None when too few legs resolve."""
    lines, failed = [], []
    for i, leg in enumerate(route):
        street = _street(by, leg["along"])
        fr = corner_nodes(street, _street(by, leg["from"]), node_xy)
        to = corner_nodes(street, _street(by, leg["to"]), node_xy)
        tl = stretch_edges(street, fr, to) if street and fr and to else None
        if not tl:
            failed.append(i)
            continue
        runs = join_runs([e for e in street if e.tlid in tl])
        lines += [map_data.simplify_line(r, LINE_TOL_M) for r in runs]
    if len(route) == 0 or (len(route) - len(failed)) / len(route) < ROUTE_MIN_SHARE:
        return None, failed
    return [l for l in lines if len(l) >= 2], failed


def build(table, edges, alt, intersections, photos=None):
    by = _names_index(edges, alt)
    node_xy = _node_xy(edges)
    feats, server, report = [], [], {"unplaced": [], "route_unresolved": [], "no_point": [], "placed_at_corner": [], "outside_bounds": [], "route_partial": []}
    entries = sorted(table.get("landmarks", ()), key=lambda e: e["id"])
    rank = {e["id"]: i for i, e in enumerate(entries)}
    for e in entries:
        geom = None
        coord_source = e.get("coord_source")
        if e.get("route"):
            lines, bad = route_line(e["route"], by, node_xy)
            if lines is None or not lines:
                report["route_unresolved"].append({"id": e["id"], "legs": bad})
                continue
            if bad:
                report["route_partial"].append({"id": e["id"], "legs": bad, "of": len(e["route"])})
            geom = {"type": "MultiLineString", "coordinates": lines}
        elif e.get("geometry"):
            lon, lat = e["geometry"]["coordinates"]
            if not (BOUNDS[0] <= lon <= BOUNDS[2] and BOUNDS[1] <= lat <= BOUNDS[3]):
                # The camera cannot reach it (Governors Island lies just south of the bounds): reported, not drawn.
                report["outside_bounds"].append(e["id"])
                continue
            geom = {"type": "Point", "coordinates": map_data.round_coords([lon, lat])}
        else:
            m = CORNER_RE.match(e.get("location_text") or "")
            pt = corner_point(m.group(1), m.group(2), by, node_xy, intersections) if m else None
            if pt is None:
                report["unplaced"].append({"id": e["id"], "location_text": e.get("location_text")})
                continue
            geom = {"type": "Point", "coordinates": map_data.round_coords(list(pt))}
            coord_source = f"corner of {m.group(1)} and {m.group(2)}, TIGER/Line 2024"
            report["placed_at_corner"].append(e["id"])
        # `title` is drawn (U+0020-U+00FF only, Req 42.4: an en dash is set as a hyphen); `name` is the card's heading.
        props = {"id": e["id"], "title": _latin(e["name"]), "name": e["name"], "kind": e["kind"], "fate_kind": e.get("fate_kind") or "standing",
                 "min_zoom": int(e.get("min_zoom") or 14), "rank": rank[e["id"]],
                 # The Landmark_Card's fields (Req 48.5, 50.2): the card reads them from the tapped feature's set.
                 # `today` (card text, drawn nowhere on the map, so its en dashes stay); `name_today` is a map label field.
                 "today": e.get("name_today"), "status_1950": e.get("status_1950"), "fate": e.get("fate"),
                 "built": e.get("built"), "note": e.get("note"), "confidence": e.get("confidence"),
                 "sources": json.dumps(card_sources(e.get("sources", [])), separators=(",", ":"))}
        if e.get("route"):
            props["from_route"] = True
        if e["id"] in (photos or {}):
            props["photo"] = photos[e["id"]]
        feats.append({"type": "Feature", "properties": props, "geometry": geom})
        card = {k: e.get(k) for k in CARD_FIELDS}
        card.update({"coord_source": coord_source, "from_route": bool(e.get("route")), "geometry": geom,
                     "photo": (photos or {}).get(e["id"])})
        server.append(card)
    for n in sorted(table.get("neighborhoods", ()), key=lambda n: n["id"]):
        pt = n.get("point")
        if not pt:
            report["no_point"].append(n["id"])
            continue
        coords = pt["coordinates"] if isinstance(pt, dict) else pt
        # Drawn labels hold only U+0020-U+00FF (Req 42.4): an en dash in a source name is set as a hyphen on the map.
        feats.append({"type": "Feature", "properties": {"id": n["id"], "name_1950": _latin(n["name_1950"]),
                      "name_today": _latin(n.get("name_today")), "nb": True},
                      "geometry": {"type": "Point", "coordinates": map_data.round_coords(list(coords))}})
    feats.sort(key=lambda f: (f["properties"].get("nb", False), f["properties"]["id"]))
    report["counts"] = {"landmarks": len(server), "neighbourhoods": sum(1 for f in feats if f["properties"].get("nb"))}
    return {"type": "FeatureCollection", "features": feats}, {"landmarks": server, "neighbourhoods": [
        {"id": n["id"], "name_1950": n["name_1950"], "name_today": n.get("name_today"),
         "point": (n["point"]["coordinates"] if isinstance(n.get("point"), dict) else n.get("point"))}
        for n in sorted(table.get("neighborhoods", ()), key=lambda n: n["id"]) if n.get("point")]}, report


def run_build(argv=None):
    ap = argparse.ArgumentParser(description="Build the Landmark_Set (nyc-map Req 48).")
    ap.add_argument("--table", default=TABLE)
    ap.add_argument("--tiger-dir", default=TIGER_DIR)
    ap.add_argument("--photos", default=PHOTOS)
    args = ap.parse_args(argv)
    if not os.path.isfile(args.table):
        table, note = {"landmarks": [], "neighborhoods": []}, ["landmark_table_missing"]
    else:
        table, note = json.load(open(args.table, encoding="utf-8")), []
    bad = validate(table)
    if bad:
        raise CheckFailed("; ".join(f"{p}: {r}" for p, r in bad))
    # The full Landmark_Validator (pipeline/landmark_table.py, Req 47.6): its violations go to the report and stderr.
    # The build stops only on the rules above, which the build itself depends on; the others are the table's open
    # content fixes, which only the coordinator makes (Req 47.7).
    full = landmark_table.validate(table) if not note else []
    for p, r in full:
        print(f"landmark_table: {p}: {r}", file=sys.stderr)
    photos = photo_bbls(json.load(open(args.photos, encoding="utf-8")) if os.path.isfile(args.photos) else None, table)
    edges, alt = read_tiger(args.tiger_dir)
    inter = block_rule.load()["intersections"]
    fc, server, report = build(table, edges, alt, inter, photos)
    report["counts"]["photos"] = sum(1 for c in server["landmarks"] if c.get("photo"))
    report["notes"] = note
    report["validator"] = [f"{p}: {r}" for p, r in full]
    data = {"landmarks": map_data.data_bytes(fc)}
    map_data.check_gzip_limits(data)
    names = map_data.write_sets(data)
    map_data._write_atomic(SERVER, map_data.data_bytes(server) + b"\n")
    os.makedirs(os.path.dirname(REPORT), exist_ok=True)
    with open(REPORT, "w", encoding="utf-8") as fh:
        json.dump(report, fh, sort_keys=True, indent=1, ensure_ascii=False)
        fh.write("\n")
    c = report["counts"]
    print(f"landmarks: {c['landmarks']} landmarks ({c['photos']} with a photo), {c['neighbourhoods']} neighbourhoods; unplaced {len(report['unplaced'])}, "
          f"route_unresolved {len(report['route_unresolved'])}; {names['landmarks']} {len(data['landmarks'])} B, "
          f"{map_data.gzip_size(data['landmarks'])} B gzip")
    print(f"report: {os.path.relpath(REPORT, REPO)}")


def main(argv=None):
    return map_data.run(run_build, argv)


if __name__ == "__main__":
    sys.exit(main())
