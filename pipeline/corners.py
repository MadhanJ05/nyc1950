"""Corner resolution and the offline Corner_Cache. Spec: .kiro/specs/district-resolver/design.md
sections 1.7 and 1.8, Data Models "Corner_Cache"; Requirement 4.

Reading and resolving corners is offline: nothing there opens a network connection. The only networked code is
the batch client at the end of this file (`http_post`, called through `geocode_missing`). Only
`build_outlines.py --geocode`, which the user runs explicitly, reaches it; tests pass a mocked `post`.

    key = cache_key("160", "E. 103rd", "New York", "NY")   # '160 E. 103RD, NEW YORK, NY'
    cache = CornerCache.load()                              # read-only
    corners = resolve_corners(sides, node_sets, cache, net.node_xy, "New York", "NY")
"""
import csv, io, json, math, os, re, tempfile, time, urllib.request, uuid
from typing import NamedTuple, Optional
import street_key
from lib import DATA

CACHE_PATH = os.path.join(DATA, "ref", "corner_cache.json")
SCHEMA_VERSION = 1
STATUSES = ("matched", "direction_flip", "no_match", "failed")
FLIP_DIRS = ("e", "w")  # the Direction_Flip rule applies only to E/W requests (design 1.8, 3.1)
EARTH_RADIUS_M = 6371008.8
NEAR_MISS_M = 150.0  # two Sides that share no node still make a corner when their closest nodes are this near
BOUNDARY_M = 15.0    # design 1.6: a street node is on a boundary polyline (rail, water, city ring, landmark) within this
_HOUSE_NUMBER = re.compile(r"^\s*\d+\S*\s+")


class CornerCacheError(ValueError):
    pass


# ---------- key (Requirement 4.4) ----------
def normalize_key(text):
    """Uppercase, whitespace collapsed to single spaces, trimmed."""
    return " ".join(str(text).upper().split())


def cache_key(hn, street, city, state):
    """Corner_Cache key of one Split_Point: '160 E. 103RD, NEW YORK, NY'. The street keeps its pre-direction
    as written. It equals normalize_key() of the prototype's lookup string f"{hn} {street}, {city}, {state}"."""
    return normalize_key(f"{str(hn).strip()} {str(street).strip()}, {str(city).strip()}, {str(state).strip()}")


def address_dir(address):
    """Pre-direction of a one-line address ('118 W. 103rd, New York, NY' -> 'w'), via the Street_Normalizer.
    Works for both requested and Census-matched addresses ('128 CENTRAL PARK S, ...' -> 's')."""
    k = street_key.normalize(_HOUSE_NUMBER.sub("", str(address).split(",")[0]))
    return k.dir if k else ""


def is_flip(requested_dir, match_pre):
    """Direction_Flip (Requirement 4.5): an E/W request answered with a different, non-empty pre-direction."""
    return requested_dir in FLIP_DIRS and bool(match_pre) and match_pre != requested_dir


def flip_filter(matches, requested_dir):
    """Direction-flip filter (Requirements 4.5, 11.8; design Property 20), the Python twin of the runtime's
    flipFilter. When requested_dir is e or w, keep the matches whose `pre` equals it or is empty, in the order
    given, and drop the others. For any other requested direction keep every match. Always a new list.
    Both sides are compared in lower case. Filtering twice gives the same list."""
    want = (requested_dir or "").lower()
    return [m for m in matches if not is_flip(want, (m.get("pre") or "").lower())]


# ---------- cache file ----------
def _check_entry(key, e):
    if not isinstance(e, dict) or e.get("status") not in STATUSES:
        raise CornerCacheError(f"entry {key!r}: status must be one of {', '.join(STATUSES)}")
    if e["status"] == "matched":
        for f in ("lat", "lon"):
            v = e.get(f)
            if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
                raise CornerCacheError(f"entry {key!r}: matched entry needs a finite {f}")


class CornerCache:
    """Read-only view of data/ref/corner_cache.json. Every status counts as present (Requirement 4.6)."""

    def __init__(self, entries=None):
        self._entries = dict(entries or {})

    @classmethod
    def load(cls, path=CACHE_PATH):
        """Missing file -> empty cache (every Split_Point is then corner_not_cached). A malformed file raises
        CornerCacheError naming the file, so a bad commit fails the build instead of dropping corners."""
        if not os.path.exists(path):
            return cls()
        try:
            with open(path, encoding="utf-8") as f:
                doc = json.load(f)
        except (OSError, ValueError) as ex:
            raise CornerCacheError(f"{path}: cannot read Corner_Cache ({ex})") from ex
        if not isinstance(doc, dict) or doc.get("schema_version") != SCHEMA_VERSION \
                or not isinstance(doc.get("entries"), dict):
            raise CornerCacheError(f"{path}: expected schema_version {SCHEMA_VERSION} with an 'entries' object")
        try:
            for k, e in doc["entries"].items():
                _check_entry(k, e)
        except CornerCacheError as ex:
            raise CornerCacheError(f"{path}: {ex}") from ex
        return cls(doc["entries"])

    def get(self, key):
        return self._entries.get(normalize_key(key))

    def __contains__(self, key):
        return normalize_key(key) in self._entries

    def __len__(self):
        return len(self._entries)

    def items(self):
        return self._entries.items()


def dumps(entries):
    """Serialized Corner_Cache: keys sorted, 1-space indent, UTF-8, LF, trailing newline (design 1.8)."""
    return json.dumps({"schema_version": SCHEMA_VERSION, "entries": entries},
                      indent=1, sort_keys=True, ensure_ascii=False) + "\n"


def write_cache(path, entries):
    """Validate and write the whole cache atomically (temp file + os.replace)."""
    for k, e in entries.items():
        if k != normalize_key(k):
            raise CornerCacheError(f"key {k!r} is not normalized")
        _check_entry(k, e)
    d = os.path.dirname(os.path.abspath(path))
    os.makedirs(d, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=d, prefix=".corner_cache.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            f.write(dumps(entries))
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


# ---------- legacy shape: {"addr, City, ST": [{lat, lon, matched, pre}]} ----------
def from_legacy(address, matches):
    """One old geocode_cache.json lookup -> Corner_Cache entry. Keeps the Census outcome and applies the
    E/W Direction_Flip rule: first non-flip match -> matched; only flipped matches -> direction_flip;
    no match -> no_match. Raises ValueError for a malformed value."""
    if not isinstance(matches, list) or not all(
            isinstance(m, dict) and {"lat", "lon", "matched", "pre"} <= set(m) for m in matches):
        raise ValueError("value is not a list of {lat, lon, matched, pre} matches")
    if not matches:
        return {"status": "no_match"}
    want = address_dir(address)
    for m in flip_filter(matches, want):
        return {"status": "matched", "lat": m["lat"], "lon": m["lon"], "matched": m["matched"]}
    return {"status": "direction_flip", "matched": matches[0]["matched"]}


def to_legacy(entry):
    """Corner_Cache entry -> the prototype's match list, for tiger2.geocode_all(). The pre-direction is read
    from the matched address with the Street_Normalizer, as the batch geocoder will (design 1.8)."""
    if entry.get("status") != "matched":
        return []  # direction_flip / no_match / failed: present, but no usable point
    return [{"lat": entry["lat"], "lon": entry["lon"], "matched": entry.get("matched", ""),
             "pre": address_dir(entry.get("matched", ""))}]


def _geocode_cache_lookups(doc):
    """Normalized key -> legacy match list, from tests/fixtures/geocode_cache.json in either the old
    (dict of lists) or the schema_version 2 (geographies) shape."""
    if isinstance(doc, dict) and doc.get("schema_version") == 2:
        out = {}
        for e in (doc.get("entries") or {}).values():
            r = e.get("request") or {}
            key = normalize_key(f"{r.get('street', '')}, {r.get('city') or ''}, {r.get('state', '')}")
            out[key] = [{"lat": m["lat"], "lon": m["lon"], "matched": m.get("matched", ""),
                         "pre": m.get("pre") or ""} for m in e.get("matches") or []]
        return out
    return {normalize_key(k): v for k, v in (doc or {}).items() if isinstance(v, list)}


def legacy_view(corner_path=CACHE_PATH, geocode_path=None, fixture_keys=()):
    """The prototype's GCACHE dict, keyed by normalize_key(address).
    Corner lookups come from the Corner_Cache (one point each). Fixture addresses (fixture_keys) come from
    the Geocode_Cache at geocode_path when present there, because they need every Census candidate, not
    only the first (Boston duplicate street names)."""
    view = {k: to_legacy(e) for k, e in CornerCache.load(corner_path).items()}
    if geocode_path and os.path.exists(geocode_path):
        with open(geocode_path, encoding="utf-8") as f:
            fixtures = _geocode_cache_lookups(json.load(f))
        keep = {normalize_key(k) for k in fixture_keys}
        view.update({k: v for k, v in fixtures.items() if k in keep})
    return view


# ---------- corners (design 1.7) ----------
class Corner(NamedTuple):
    point: Optional[tuple] = None   # (lat, lon) when resolved
    tnid: Optional[int] = None      # TIGER node ID for an intersection corner
    reason: Optional[str] = None    # Reason_Code when unresolved
    candidates: tuple = ()          # sorted node IDs of a multi-node intersection still to be chosen (4.8)
    source: str = ""                # 'a x b' or the Corner_Cache key, for ED notes
    gap_m: Optional[float] = None   # corner_near_miss only: distance between the two closest nodes
    points: tuple = ()              # sorted (lat, lon) candidates of a corner between two boundary polylines (4.8)

    @property
    def resolved(self):
        return self.point is not None


def haversine(p, q):
    """Great-circle distance in metres between two (lat, lon) points."""
    la1, lo1, la2, lo2 = map(math.radians, (p[0], p[1], q[0], q[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(min(1.0, math.sqrt(h)))


def closest_pair(nodes_a, nodes_b, node_xy, limit_m):
    """(distance_m, node_a, node_b) of the closest pair with one node from each set, or None when no pair is
    within limit_m. Ties go to the lowest node IDs, so the result does not depend on set order. A grid of
    limit_m cells over nodes_b keeps this near-linear for long streets."""
    pts_b = [(n, node_xy[n]) for n in sorted(nodes_b) if n in node_xy]
    if not pts_b or not nodes_a:
        return None
    lat0 = pts_b[0][1][0]
    dlat = limit_m / (math.radians(1) * EARTH_RADIUS_M)
    dlon = dlat / max(math.cos(math.radians(lat0)), 1e-6)
    grid = {}
    for n, (la, lo) in pts_b:
        grid.setdefault((math.floor(la / dlat), math.floor(lo / dlon)), []).append((n, (la, lo)))
    best = None
    for a in sorted(nodes_a):
        if a not in node_xy:
            continue
        pa = node_xy[a]
        gy, gx = math.floor(pa[0] / dlat), math.floor(pa[1] / dlon)
        for cy in (gy - 1, gy, gy + 1):
            for cx in (gx - 1, gx, gx + 1):
                for n, pb in grid.get((cy, cx), ()):
                    d = haversine(pa, pb)
                    if d <= limit_m and (best is None or (d, a, n) < best):
                        best = (d, a, n)
    return best


def intersection_corner(nodes_a, nodes_b, node_xy, source=""):
    """Corner of two Sides with no Split_Point at their shared end (Requirements 4.1, 4.9, 4.12).
    A shared node is the corner. With none, the midpoint of the closest node pair is the corner when the pair is
    at most NEAR_MISS_M apart (reason corner_near_miss, which keeps the ED from being exact); farther apart the
    corner is unresolved as corner_no_intersection."""
    shared = sorted(set(nodes_a or ()) & set(nodes_b or ()))
    if not shared:
        near = closest_pair(nodes_a or (), nodes_b or (), node_xy, NEAR_MISS_M)
        if near is None:
            return Corner(reason="corner_no_intersection", source=source)
        d, a, b = near
        mid = ((node_xy[a][0] + node_xy[b][0]) / 2, (node_xy[a][1] + node_xy[b][1]) / 2)
        return Corner(point=mid, reason="corner_near_miss", source=source, gap_m=d)
    if len(shared) == 1:
        return Corner(point=tuple(node_xy[shared[0]]), tnid=shared[0], source=source)
    return Corner(candidates=tuple(shared), source=source)  # deferred to choose_nodes()


def boundary_corner(nodes_a, line_a, nodes_b, line_b, node_xy, source=""):
    """Corner of two consecutive Sides when at least one is a boundary polyline (design 1.6, the 15 m rule).
    line_a / line_b is None for a street Side, else an index with near(point, limit) and vertices_near(other, limit)
    (landmarks.LineIndex). Street x polyline: the street's nodes within BOUNDARY_M of the polyline are the
    candidates. Polyline x polyline: the vertices of either within BOUNDARY_M of the other. One candidate is the
    corner, several are left to choose_nodes() (4.8), none is corner_no_intersection (4.9)."""
    if line_a is not None and line_b is not None:
        pts = sorted(set(line_a.vertices_near(line_b, BOUNDARY_M)) | set(line_b.vertices_near(line_a, BOUNDARY_M)))
        if not pts:
            return Corner(reason="corner_no_intersection", source=source)
        return Corner(point=tuple(pts[0]), source=source) if len(pts) == 1 else Corner(points=tuple(pts), source=source)
    nodes, line = (nodes_b, line_a) if line_a is not None else (nodes_a, line_b)
    cand = sorted(t for t in nodes or () if t in node_xy and line.near(node_xy[t], BOUNDARY_M))
    if not cand:
        return Corner(reason="corner_no_intersection", source=source)
    if len(cand) == 1:
        return Corner(point=tuple(node_xy[cand[0]]), tnid=cand[0], source=source)
    return Corner(candidates=tuple(cand), source=source)


def split_point_corner(cache, hn, street, city, state):
    """Corner at a Split_Point, read from the Corner_Cache only (Requirements 4.2, 4.6, 4.7). 0 network calls."""
    key = cache_key(hn, street, city, state)
    e = cache.get(key)
    if e is None:
        return Corner(reason="corner_not_cached", source=key)
    st = e["status"]
    if st == "matched":
        return Corner(point=(e["lat"], e["lon"]), source=key)
    if st == "direction_flip":
        return Corner(reason="direction_flip", source=key)
    return Corner(reason="corner_geocode_failed", source=key)  # no_match, failed


def choose_nodes(corners, node_xy):
    """Resolve deferred multi-node corners (Requirements 4.8, 4.11): the node nearest the centroid of the
    ED's unambiguous corners, ties to the lowest TIGER node ID; corner_ambiguous when there is no centroid.
    A corner_near_miss midpoint is not a node or a geocoded location, so it is not unambiguous and does not
    count toward the centroid."""
    fixed = [c.point for c in corners if c.point is not None and c.reason != "corner_near_miss"]
    if fixed:
        centre = (sum(p[0] for p in fixed) / len(fixed), sum(p[1] for p in fixed) / len(fixed))
    out = []
    for c in corners:
        if not (c.candidates or c.points) or c.point is not None:
            out.append(c)
        elif not fixed:
            out.append(c._replace(reason="corner_ambiguous"))
        elif c.candidates:
            t = min(c.candidates, key=lambda n: (haversine(node_xy[n], centre), n))
            out.append(c._replace(point=tuple(node_xy[t]), tnid=t))
        else:   # a corner between two boundary polylines: its vertices have no TIGER node ID, the coordinates break ties
            out.append(c._replace(point=min(c.points, key=lambda q: (haversine(q, centre), q))))
    return out


def resolve_corners(sides, node_sets, cache, node_xy, city, state, lines=None):
    """Corners of one ED in Boundary_Text order (design 1.7). sides: parse_sides() Side dicts; node_sets:
    the TIGER node IDs of each Side (after cluster selection), aligned with sides. Unresolved corners carry
    a Reason_Code and the caller continues with the rest (Requirement 4.9). lines (design 1.6), aligned with
    sides: None for a street Side, else the polyline index of a boundary Side (its node set is empty); a corner
    with a boundary Side at a shared end follows boundary_corner()."""
    n = len(sides)
    corners = []
    for i in range(n):
        a, b = sides[i], sides[(i + 1) % n]
        if a["to"] is None and b["from"] is None:
            if n == 2 and i == 1:
                break  # two Sides without Split_Points meet at one corner only (prototype)
            la, lb = (lines[i], lines[(i + 1) % n]) if lines else (None, None)
            src = f"{a['name']} x {b['name']}"
            corners.append(intersection_corner(node_sets[i], node_sets[(i + 1) % n], node_xy, src)
                           if la is None and lb is None else
                           boundary_corner(node_sets[i], la, node_sets[(i + 1) % n], lb, node_xy, src))
            continue
        for hn, side in ((a["to"], a), (b["from"], b)):
            if hn is not None:
                corners.append(split_point_corner(cache, hn, side["name"], city, state))
    return choose_nodes(corners, node_xy)


# ---------- batch geocoding of Split_Points (design 1.8; Requirements 4.3, 4.4, 4.5, 4.10) ----------
# NETWORK. Nothing above calls this. build_outlines.py --geocode is the only caller, and tests inject `post`.
BATCH_URL = "https://geocoding.geo.census.gov/geocoder/locations/addressbatch"
BENCHMARK = "Public_AR_Current"
CHUNK_SIZE = 1000       # design 1.8; Requirement 4.3 allows 1 to MAX_CHUNK_SIZE
MAX_CHUNK_SIZE = 10000
TIMEOUT_S = 300         # Requirement 4.10, per request
RETRIES = 3             # Requirement 4.10: after the first attempt, so a chunk gets up to 4 requests
BACKOFF_S = 10          # design 1.8, before each retry
KEY_PARTS = re.compile(r"^(?P<street>.+), (?P<city>[^,]+), (?P<state>[A-Z]{2})$")


class BatchItem(NamedTuple):
    key: str      # normalized Corner_Cache key, '160 E. 103RD, NEW YORK, NY'
    street: str   # '160 E. 103RD'
    city: str     # 'NEW YORK'
    state: str    # 'NY'


def split_key(key):
    """Corner_Cache key -> BatchItem. cache_key() joins 'HN STREET, CITY, ST' with ', ', and the parser never
    puts a comma inside a street name, so the key can be taken apart again. Raises ValueError otherwise."""
    nk = normalize_key(key)
    m = KEY_PARTS.match(nk)
    if not m:
        raise ValueError(f"not a Corner_Cache key: {key!r}")
    return BatchItem(nk, m["street"], m["city"], m["state"])


def plan_batches(keys, cache=None, retry_failed=False, chunk_size=CHUNK_SIZE):
    """Chunks of BatchItems to send: the keys the cache lacks (every status counts as present, 4.6), plus the
    `failed` ones when retry_failed. Sorted and de-duplicated by normalized key, in chunks of chunk_size (1 to
    10,000, Requirement 4.3). Pure: no network, no writes."""
    if isinstance(chunk_size, bool) or not isinstance(chunk_size, int) or not 1 <= chunk_size <= MAX_CHUNK_SIZE:
        raise ValueError(f"chunk_size must be 1 to {MAX_CHUNK_SIZE}, got {chunk_size!r}")
    todo = set()
    for k in keys:
        nk = normalize_key(k)
        e = cache.get(nk) if cache is not None else None
        if e is None or (retry_failed and e.get("status") == "failed"):
            todo.add(nk)
    items = [split_key(k) for k in sorted(todo)]
    return [items[i:i + chunk_size] for i in range(0, len(items), chunk_size)]


def batch_csv(items):
    """The addressFile body: no header, one row per item, `id,street,city,state,zip` (zip empty). The id is the
    1-based position in the chunk."""
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    for i, it in enumerate(items, 1):
        w.writerow([i, it.street, it.city, it.state, ""])
    return buf.getvalue()


def encode_multipart(fields, file_field, file_name, file_text, boundary=None):
    """(body bytes, Content-Type) of a multipart/form-data POST with plain fields and one CSV file."""
    b = boundary or uuid.uuid4().hex
    parts = []
    for name, value in fields.items():
        parts.append(f'--{b}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n')
    parts.append(f'--{b}\r\nContent-Disposition: form-data; name="{file_field}"; filename="{file_name}"\r\n'
                 f'Content-Type: text/csv\r\n\r\n{file_text}\r\n')
    parts.append(f"--{b}--\r\n")
    return "".join(parts).encode("utf-8"), f"multipart/form-data; boundary={b}"


def http_post(csv_text, timeout=TIMEOUT_S, url=BATCH_URL, urlopen=urllib.request.urlopen):
    """THE network call: POST one chunk to the Census batch endpoint and return the response text. Raises OSError
    (timeouts and HTTP errors included) or ValueError on any failure; the caller retries."""
    body, ctype = encode_multipart({"benchmark": BENCHMARK}, "addressFile", "addresses.csv", csv_text)
    req = urllib.request.Request(url, data=body, method="POST", headers={"Content-Type": ctype})
    with urlopen(req, timeout=timeout) as r:
        if r.status != 200:
            raise OSError(f"HTTP {r.status}")
        return r.read().decode("utf-8")


class ChunkError(Exception):
    """A whole-chunk failure: no usable response. Retried; after the last retry every key becomes `failed`."""


BATCH_FAILED = "batch request failed"


def _entry_from_row(item, row):
    """Corner_Cache entry of one response row (design 1.8). Row columns: id, input address, Match/No_Match/Tie,
    Exact/Non_Exact, matched address, 'lon,lat', TIGER line id, side."""
    ind = row[2].strip()
    if ind in ("No_Match", "Tie"):
        return {"status": "no_match"}
    if ind != "Match":
        return {"status": "failed", "error": f"unexpected match indicator {ind[:40]!r}"}
    try:
        matched = row[4].strip()
        lon, lat = (float(v) for v in row[5].split(","))
        if not (matched and math.isfinite(lon) and math.isfinite(lat)):
            raise ValueError
    except (IndexError, ValueError):
        return {"status": "failed", "error": "Match row without a matched address and coordinates"}
    if is_flip(address_dir(item.key), address_dir(matched)):   # 4.5: the pre-direction, read with the normalizer
        return {"status": "direction_flip", "matched": matched}
    return {"status": "matched", "lat": lat, "lon": lon, "matched": matched}


def parse_response(text, items):
    """{key: entry} for the items of one chunk from the response CSV. A row names its item by the id sent; an
    item with no row gets `failed`. Raises ChunkError when no row belongs to any item (an HTML error page, an
    empty body), so the caller retries."""
    rows = {}
    try:
        for row in csv.reader(io.StringIO(text)):
            if len(row) >= 3 and row[0].strip().isdigit() and 1 <= int(row[0]) <= len(items):
                rows[int(row[0])] = row
    except csv.Error as ex:
        raise ChunkError(f"response is not CSV ({ex})") from ex
    if not rows:
        raise ChunkError("response holds no row for any address sent")
    return {it.key: _entry_from_row(it, rows[i]) if i in rows
            else {"status": "failed", "error": "no row in the batch response"}
            for i, it in enumerate(items, 1)}


def geocode_chunk(items, post, sleep=time.sleep, retries=RETRIES, backoff=BACKOFF_S, timeout=TIMEOUT_S):
    """Geocode one chunk: ({key: entry}, requests_made). A failed request (an exception from `post`, or no usable
    response) is retried up to `retries` times, waiting `backoff` seconds before each retry. When every request
    fails, every key of the chunk becomes `failed` (Requirement 4.10). Nothing is raised, so the caller moves on."""
    text, last = batch_csv(items), None
    for attempt in range(retries + 1):
        if attempt:
            sleep(backoff)
        try:
            return parse_response(post(text, timeout), items), attempt + 1
        except (OSError, ValueError, ChunkError) as ex:
            last = ex
    err = f"{BATCH_FAILED} after {retries} retries ({type(last).__name__}: {str(last)[:100]})"
    return {it.key: {"status": "failed", "error": err} for it in items}, retries + 1


class GeocodeStats(NamedTuple):
    chunks: int
    failed_chunks: int
    requests: int
    counts: dict   # status -> number of entries written


def geocode_missing(keys, entries, post, retry_failed=False, chunk_size=CHUNK_SIZE, sleep=time.sleep,
                    save=None, progress=None, label=""):
    """Geocode the Split_Point `keys` that `entries` (a plain {key: entry} dict, updated in place) lacks, one chunk
    at a time, and store every outcome there (Requirement 4.4): matched, no_match, direction_flip, failed.
    `save(entries)` runs after each chunk so a long run can be resumed; `progress(text)` reports each chunk. A
    chunk that still fails after the retries is recorded as `failed` and the run goes on with the next (4.10)."""
    plan = plan_batches(keys, CornerCache(entries), retry_failed, chunk_size)
    counts, requests, failed_chunks = {s: 0 for s in STATUSES}, 0, 0
    for n, items in enumerate(plan, 1):
        got, made = geocode_chunk(items, post, sleep)
        requests += made
        failed_chunks += all(str(e.get("error", "")).startswith(BATCH_FAILED) for e in got.values())
        for k, e in got.items():
            _check_entry(k, e)
            entries[k] = e
            counts[e["status"]] += 1
        if save is not None:
            save(entries)
        if progress is not None:
            by = {s: sum(e["status"] == s for e in got.values()) for s in STATUSES}
            progress(f"{label}chunk {n}/{len(plan)}: {len(items)} addresses, {made} request(s): "
                     + ", ".join(f"{c} {s}" for s, c in by.items() if c))
    return GeocodeStats(len(plan), failed_chunks, requests, counts)
