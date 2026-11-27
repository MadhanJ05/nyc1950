"""Property 26: the map data builders are deterministic (nyc-map task 6.11; Requirements 38.8, 41.7). Offline, free.
Any permutation of edges, Sides and table entries gives byte-identical files and reports. Task 7.5 adds the
Landmark_Builder half."""
import json
from hypothesis import given, settings, strategies as st

import build_street_labels as L
import build_vanished_streets as V
import map_data
import map_synth as S
from test_label_provenance import inputs, _edges, _table


def _bytes(obj):
    return map_data.data_bytes(json.loads(json.dumps(obj, sort_keys=True, default=list)))


def _street_labels(d, perm):
    edges = _edges(d["choices"])
    table = _table(d["renamed"], d["labels"], d["display"], d["exclude"])
    outlines = [S.rect_outline(f"31-{k + 1}", r, j, sorted(names)) for k, ((r, j), names) in enumerate(d["outlines"])]
    if perm is not None:
        edges = perm.permutation(edges)
        outlines = [o._replace(sides=tuple(perm.permutation(list(o.sides)))) for o in perm.permutation(outlines)]
        table = {**table, **{k: perm.permutation(table[k]) for k in ("renames", "display", "major", "exclude")}}
    b = L.build(edges, {}, outlines, [], table)
    return {k: map_data.data_bytes(v) for k, v in b.sets.items()}, _bytes(b.extents), _bytes(b.report)


@settings(max_examples=100, deadline=None)
@given(inputs, st.randoms(use_true_random=False))
def test_property_26_street_label_builder_is_order_free(d, rnd):
    class Perm:
        @staticmethod
        def permutation(xs):
            xs = list(xs)
            rnd.shuffle(xs)
            return xs
    assert _street_labels(d, None) == _street_labels(d, Perm)


BLOCKS = [(n, j) for n in S.STREETS for j in (0, 1)]
RECTS = [(r, j) for r in S.STREETS[:-1] for j in (0, 1)]


@settings(max_examples=100, deadline=None)
@given(st.sets(st.sampled_from(BLOCKS)),
       st.lists(st.tuples(st.sampled_from(RECTS), st.sets(st.sampled_from(S.STREETS), min_size=1, max_size=3)),
                max_size=5),
       st.randoms(use_true_random=False))
def test_property_26_vanished_street_builder_is_order_free(present, outlines, rnd):
    def run(shuffle):
        edges = [S.block_edge(i + 1, n, j) for i, (n, j) in enumerate(sorted(present))]
        outs = [S.rect_outline(f"31-{k + 1}", r, j, [S.side_name(s) for s in sorted(names)])
                for k, ((r, j), names) in enumerate(outlines)]
        doc = S.rule_doc()
        if shuffle:
            rnd.shuffle(edges)
            rnd.shuffle(outs)
            outs = [o._replace(sides=tuple(rnd.sample(list(o.sides), len(o.sides)))) for o in outs]
            items = list(doc["intersections"].items())
            rnd.shuffle(items)
            doc = {**doc, "intersections": dict(items)}
        b = V.build(doc, edges, {}, outs, [])
        return map_data.data_bytes(b.public), _bytes(b.server), _bytes(b.report)
    assert run(False) == run(True)


# ---------- Landmark_Builder half (nyc-map task 7.5; Requirement 48.6) ----------
import build_landmarks as BL  # noqa: E402
from test_landmark_table import table as landmark_tables  # noqa: E402


@settings(max_examples=100, deadline=None)
@given(landmark_tables(), st.randoms(use_true_random=False))
def test_property_26_landmark_builder_is_order_free(t, rnd):
    def run(shuffle):
        tt = json.loads(json.dumps(t))
        if shuffle:
            rnd.shuffle(tt["landmarks"])
            rnd.shuffle(tt["neighborhoods"])
        fc, server, report = BL.build(tt, [], {}, {})
        return map_data.data_bytes(fc), _bytes(server), _bytes(report)
    assert run(False) == run(True)
