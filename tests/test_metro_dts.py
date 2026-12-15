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
ODH_OUT = DISTRICTS / "metro-odh"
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
        assert "Дворовые дорожки (ДТС)" in text and "Тротуары ОДХ" in text, page
        assert 'data-station' in text and 'data-direction' in text, page
        assert 'src="metro-dts.js' in text and 'state.metroDts.setVisible(isPrefecture())' in text
        assert 'sidewalks: () => state.layers.sidewalks?.features' in text, page
        assert 'input[data-key="metro_dts"]' in text, page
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


def test_walk_limit_includes_door_connection_and_accepts_exactly_500_m():
    stops = {"Станция": {1: ("1", "entrance", None), 2: ("2", "exit", None)}}
    fwd = {3: {1: 490}, 2: {3: 490}}
    rev = {1: {3: 490}, 3: {2: 490}}
    starts = [(3, 10), (3, 10.01)]
    assert list(metro.journeys(stops, starts, fwd, rev, 500)) == [
        (0, "Станция", "to", [3, 1]), (0, "Станция", "from", [3, 2])]


def test_transverse_or_parallel_nearby_way_is_not_a_match():
    area = box(0, 0, 20, 2)
    assert not list(metro.matches(LineString([(5, -10), (5, 15)]), area))
    assert not list(metro.matches(LineString([(0, 2.1), (20, 2.1)]), area))
    assert list(metro.matches(LineString([(-5, 1), (35, 1)]), area))[0].length == 20


def check_no_loops(route):
    # У этих четырёх пересечений в OSM разные уровни, общих узлов нет.
    # Пары way: 101592312/125353963, 548113960/406948433,
    # 1283185046/1543955965, 1283185046/451873693.
    overpasses = [
        (37.55403653, 55.77402806),
        (37.49289127, 55.82472542),
        (37.52696707, 55.87523623),
        (37.52596643, 55.87494284),
    ]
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
    assert stats["limitM"] == 500
    assert not stats["unassignedGates"]
    gates = {(name, g["id"]): g for name, row in stats["stations"].items() for g in row["gates"]}
    seen = set()
    for slug in slugs:
        fc = load(OUT / (slug + ".geojson"))
        assert fc["limitM"] == stats["limitM"]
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


def test_odh_id_matching_handles_single_and_ambiguous_overlaps():
    odh_items = [
        ("a", "1001", box(0, 0, 100, 10)),
        ("a", "1002", box(0, 0, 100, 10)),
        ("b", "2001", box(200, 0, 300, 10)),
        ("b", "2002", box(300, 0, 400, 10)),
    ]
    tree = geo.STRtree([poly for _, _, poly in odh_items])
    # Однозначное попадание в один контур ОДХ (>=90%).
    oid, cands = metro.match_odh_id(LineString([(210, 5), (290, 5)]), odh_items, tree)
    assert oid == "2001" and cands == []
    # Перекрытие двух контуров ОДХ — фиктивный выбор одного ID запрещён.
    oid2, cands2 = metro.match_odh_id(LineString([(10, 5), (90, 5)]), odh_items, tree)
    assert oid2 is None and set(cands2) == {"1001", "1002"}
    # Стык двух контуров ОДХ (70% / 30%, ниже порога 90%) — тоже без фиктивного выбора одного ID.
    oid3, cands3 = metro.match_odh_id(LineString([(230, 5), (330, 5)]), odh_items, tree)
    assert oid3 is None and cands3 == ["2001", "2002"]


def test_odh_sidewalks_exclude_yard_sidewalks_and_satisfy_spatial_rules():
    stats = load(ODH_OUT / "summary.json")
    slugs = {p.parent.name for p in (DISTRICTS / "layers").glob("*/boundary.geojson")}
    assert {p.stem for p in ODH_OUT.glob("*.geojson")} == slugs == set(stats["districts"])
    assert stats["inputPaths"] == 15282 and stats["inputEntrances"] == 10035
    assert stats["limitM"] == 500
    assert not stats["unassignedGates"]
    assert stats["districts"]["molzhaninovskiy"]["count"] == 0
    assert stats["uniqueOdhIds"] > 0 and stats["totalLengthM"] > 0

    # Загружаем все контуры ОДХ и границы районов для строгой пространственной проверки.
    odh_by_id = {}
    odh_polys_ll = []
    boundaries_ll = {}
    for slug in slugs:
        b = metro.read_features(DISTRICTS / "layers" / slug / "boundary.geojson")[0]
        boundaries_ll[slug] = shape(b["geometry"]).buffer(0)
        for f in metro.read_features(DISTRICTS / "layers" / slug / "odh.geojson"):
            oid = str(f["properties"]["id"])
            poly_ll = shape(f["geometry"]).buffer(0)
            odh_by_id[oid] = metro.project(f["geometry"]).buffer(0)
            odh_polys_ll.append(poly_ll)
    odh_tree_ll = geo.STRtree(odh_polys_ll)

    gates = {(name, g["id"]): g for name, row in stats["stations"].items() for g in row["gates"]}
    seen = set()
    cross_district = set()
    for slug in sorted(slugs):
        fc = load(ODH_OUT / (slug + ".geojson"))
        assert fc["limitM"] == stats["limitM"]
        expected = stats["districts"][slug]
        assert fc["district"] == expected["district"]
        assert len(fc["features"]) == expected["count"]
        registry = {str(f["properties"]["id"]): f for f in metro.read_features(
            DISTRICTS / "layers" / slug / "sidewalks.geojson")}
        dts_fc = load(OUT / (slug + ".geojson"))
        dts_geoms_m = [metro.project(f["geometry"]) for f in dts_fc["features"]]
        dts_tree_m = geo.STRtree(dts_geoms_m) if dts_geoms_m else None
        boundary_ll = boundaries_ll[slug].buffer(0.0000005)
        geo.prepare(boundary_ll)

        for feature in fc["features"]:
            p = feature["properties"]
            sid = p["sidewalkId"]
            assert sid not in seen and p["origins"] > 0
            seen.add(sid)
            source = registry[sid]
            sp = source["properties"]
            assert sp["source"] == "sidewalk"
            assert sp["type_id"] == 14
            assert sp["parent_type_id"] == 1
            assert sp["object_type_name"] in metro.ODH_SIDEWALK_TYPES
            assert sp["district"] == fc["district"]
            assert p["objectType"] == sp["object_type_name"]
            assert p["address"] == (sp.get("parent_object_name") or "")

            geom_ll = shape(feature["geometry"])
            geom_m = geo.union_all(list(metro.project(feature["geometry"]).geoms))
            # 1. В пределах исходного тротуара.
            sw_area = shape(source["geometry"]).buffer(0)
            assert sw_area.buffer(0.0000002).covers(geom_ll)
            # 2. В пределах границы района.
            assert boundary_ll.covers(geom_ll)
            # 3. В пределах полигонов ОДХ.
            odh_idx = odh_tree_ll.query(geom_ll, predicate="intersects")
            assert len(odh_idx) > 0
            assert geo.union_all([odh_polys_ll[i] for i in odh_idx]).buffer(0.0000005).covers(geom_ll)
            # Если установлен ID ОДХ — он реальный и покрывает >=90% участка.
            if p.get("odhId") is not None:
                assert p["odhId"] in odh_by_id
                cov = geom_m.intersection(odh_by_id[p["odhId"]].buffer(0.05)).length / geom_m.length
                assert cov >= 0.9
            # Не дублируется с выделением ДТС.
            if dts_tree_m is not None:
                for i in dts_tree_m.query(geom_m, predicate="intersects"):
                    assert geom_m.intersection(dts_geoms_m[i]).length <= 0.5

            lines = feature["geometry"]["coordinates"]
            assert lines and all(len(set(map(tuple, line))) >= 2 for line in lines)
            assert len(p["branchLengths"]) == len(lines)
            assert geom_m.length >= 4.0 and abs(p["lengthM"] - geom_m.length) < 0.5
            assert {i for link in p["links"] for i in link["lines"]} == set(range(len(lines)))

            for link in p["links"]:
                gate = gates[link["station"], link["gate"]]
                if not boundary_ll.covers(geo.Point(gate["coordinates"])):
                    cross_district.add((slug, link["station"]))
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
    # В пределах 500 м есть маршруты через границу Головинского района.
    assert ("golovinskiy", "Водный стадион") in cross_district
