"""Small synthetic inputs for the Map_Data builder property tests (nyc-map tasks 6.9 to 6.11).

A regular grid: AVENUES[j] runs north-south at lon LON0 + j * DLON (about 250 m apart); street W <60 + i>th St runs
east-west at lat LAT0 + i * DLAT (about 77 m apart). A block (s, j) is street s between avenues j and j + 1. An
outline "rect" (r, j) is the rectangle between streets r and r + 1 and avenues j and j + 1, so its boundary runs along
blocks (r, j) and (r + 1, j) and touches the neighbouring blocks only at a corner, more than 30 m from their middle
half.
"""
import block_rule
from build_street_labels import Edge, Outline

LON0, DLON = -73.99, 0.003
LAT0, DLAT = 40.77, 0.0007
AVENUES = ("Columbus Ave", "Amsterdam Ave", "West End Ave")
STREETS = (60, 61, 62, 63)


def suffix(n):
    return "th" if 10 <= n % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")


def street_name(n):
    return f"W {n}{suffix(n)} St"


def side_name(n):
    """As the 1950 ED descriptions write it."""
    return f"W. {n}{suffix(n)}"


def corner(n, j):
    """(lon, lat) of street n at avenue j."""
    return (round(LON0 + j * DLON, 6), round(LAT0 + (n - STREETS[0]) * DLAT, 6))


def rule_doc(streets=STREETS):
    inter = {}
    for n in streets:
        for j, av in enumerate(AVENUES):
            lon, lat = corner(n, j)
            inter[block_rule.intersection_key(block_rule.street_key_for("W", n), av)] = [lat, lon]
    return {"schema_version": 1, "source": "synthetic",
            "rules": [{"side": "W", "streets": [streets[0], streets[-1]],
                       "blocks": [{"from": 1, "to": 99, "avenues": [AVENUES[0], AVENUES[1]]},
                                  {"from": 100, "to": 199, "avenues": [AVENUES[1], AVENUES[2]]}]}],
            "intersections": inter}


def block_edge(tlid, n, j, mtfcc="S1400"):
    """A TIGER edge along block (n, j)."""
    return Edge(tlid, mtfcc, street_name(n), 10_000 + 10 * n + j, 10_000 + 10 * n + j + 1,
                (corner(n, j), corner(n, j + 1)))


def rect_outline(ed, r, j, sides):
    """The outline between streets r and r + 1 and avenues j and j + 1, with the given Side texts."""
    (x0, y0), (x1, y1) = corner(r, j), corner(r + 1, j + 1)
    ring = ((y0, x0), (y0, x1), (y1, x1), (y1, x0), (y0, x0))
    return Outline(ed, tuple(sides), (ring,))
