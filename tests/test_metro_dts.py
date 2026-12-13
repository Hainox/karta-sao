"""Подходы ДТС к метро. Данные сверяются с исходными картами без подключения к сети."""
import importlib.util
import json
from itertools import pairwise
from pathlib import Path

import shapely as geo
from shapely.geometry import LineString, box, shape

ROOT = Path(__file__).resolve().parents[1]
DISTRICTS = ROOT / "districts"
OUT = DISTRICTS / "metro-dts"
SPEC = importlib.util.spec_from_file_location(
    "metro_dts", ROOT / "projects/pedestrian-paths/work/build_metro_dts.py")
metro = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(metro)


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def test_new_control_replaces_all_old_markers_and_badges():
    files = [ROOT / "work/district_page_template.html"]
    files.extend(DISTRICTS / (p.parent.name + ".html") for p in (DISTRICTS / "layers").glob("*/boundary.geojson"))
    assert len(files) == 17
    for page in files:
        text = page.read_text(encoding="utf-8")
        assert text.count("Наибольшая проходимость ДТС") == 1, page
        assert 'src="metro-dts.js' in text and 'state.metroDts.setVisible(isPrefecture())' in text
        for stale in ("popular", "Самые проходные", "популярн", "Популярная"):
            assert stale not in text, page


def test_routing_respects_direction_limit_and_disconnected_paths():
    stops = {"Станция": {1: ("1", "entrance", None), 2: ("2", "exit", None)}}
    fwd = {3: {1: 8}, 2: {3: 7}, 4: {5: 1}}
    rev = {1: {3: 8}, 3: {2: 7}, 5: {4: 1}}
    trips = list(metro.journeys(stops, [(3, 2), (4, 0), (3, 3)], fwd, rev, 10))
    assert trips == [(0, "Станция", "to", [3, 1]), (0, "Станция", "from", [3, 2]),
                     (2, "Станция", "from", [3, 2])]
    assert not metro.walkable({"highway": "footway", "access": "private"})
    assert not metro.walkable({"highway": "service", "foot": "no"})
    assert metro.walkable({"highway": "steps"})
    assert not metro.surface({"tunnel": "yes"})
    assert not metro.surface({"bridge": "yes"})


def test_transverse_or_parallel_nearby_way_is_not_a_match():
    area = box(0, 0, 20, 2)
    assert not list(metro.matches(LineString([(5, -10), (5, 15)]), area))
    assert not list(metro.matches(LineString([(0, 2.1), (20, 2.1)]), area))
    assert list(metro.matches(LineString([(-5, 1), (35, 1)]), area))[0].length == 20


def check_no_loops(route):
    # У этих трёх пересечений в OSM разные уровни, общих узлов нет.
    # Пары way: 101592312/125353963, 548113960/406948433, 1283185046/1543955965.
    overpasses = [(37.55403653, 55.77402806), (37.49289127, 55.82472542), (37.52696707, 55.87523623)]
    assert route.is_valid and len(set(route.coords)) == len(route.coords)
    if route.is_simple:
        return
    segments = [LineString(pair) for pair in pairwise(route.coords)]
    tree = geo.STRtree(segments)
    crossings = []
    for i, a in enumerate(segments):
        for j in tree.query(a, predicate="intersects"):
            if j > i + 1:
                assert a.crosses(segments[j])
                crossings.append(a.intersection(segments[j]))
    assert crossings and all(any(p.distance(geo.Point(xy)) < 1e-7 for xy in overpasses) for p in crossings)


def test_routes_match_dts_and_end_at_real_metro_gates():
    stats = load(OUT / "summary.json")
    slugs = {p.parent.name for p in (DISTRICTS / "layers").glob("*/boundary.geojson")}
    assert {p.stem for p in OUT.glob("*.geojson")} == slugs == set(stats["districts"])
    assert stats["inputPaths"] == 11944 and stats["inputEntrances"] == 10035
    assert stats["limitM"] == 2000
    assert not stats["unassignedGates"]
    gates = {(name, g["id"]): g for name, row in stats["stations"].items() for g in row["gates"]}
    seen = set()
    for slug in slugs:
        fc = load(OUT / (slug + ".geojson"))
        expected = stats["districts"][slug]
        assert fc["district"] == expected["district"]
        assert len(fc["features"]) == expected["count"]
        registry = {str(f["properties"]["id"]): f for f in metro.read_features(
            DISTRICTS / "layers" / slug / "paths.geojson")}
        for feature in fc["features"]:
            p = feature["properties"]
            assert p["pathId"] not in seen and p["origins"] > 0
            seen.add(p["pathId"])
            source = registry[p["pathId"]]
            assert source["properties"]["parent_type_id"] == 38
            assert source["properties"]["object_type_name"] == "Пешеходная дорожка"
            assert source["properties"]["district"] == fc["district"]
            # Допуск на округление выходного WGS84 до семи знаков.
            area = shape(source["geometry"]).buffer(0)
            assert area.buffer(0.0000002).covers(shape(feature["geometry"]))
            lines = feature["geometry"]["coordinates"]
            assert lines and all(len(set(map(tuple, line))) >= 2 for line in lines)
            assert {i for link in p["links"] for i in link["lines"]} == set(range(len(lines)))
            for link in p["links"]:
                gate = gates[link["station"], link["gate"]]
                assert gate["connected"] and gate["matched"] and gate["number"] == link["number"]
                assert link["direction"] in ("to", "from")
                assert gate["kind"] != ("exit" if link["direction"] == "to" else "entrance")
                assert 0 < link["origins"] <= p["origins"]
                route = LineString(link["route"])
                check_no_loops(route)
                assert geo.distance(geo.Point(gate["coordinates"]), geo.Point(route.coords[-1])) < 1e-7
                assert 0 < LineString([metro.TO_M(*xy) for xy in route.coords]).length <= stats["limitM"] + 0.1
                corridor = route.buffer(0.0000002)
                assert any(corridor.intersection(LineString(lines[i])).length > 0.00002
                           for i in link["lines"])
    assert len(seen) == stats["total"] > 0
