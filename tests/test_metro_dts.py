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
PARKS_OUT = DISTRICTS / "metro-parks"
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
        assert "Дворовые дорожки (ДТС)" in text and "Парковые дорожки" in text and "Тротуары ОДХ" in text, page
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


def test_walk_limit_includes_door_connection_and_accepts_exactly_1000_m():
    stops = {"Станция": {1: ("1", "entrance", None), 2: ("2", "exit", None)}}
    fwd = {3: {1: 990}, 2: {3: 990}}
    rev = {1: {3: 990}, 3: {2: 990}}
    starts = [(3, 10), (3, 10.01)]
    assert list(metro.journeys(stops, starts, fwd, rev, 1000)) == [
        (0, "Станция", "to", [3, 1]), (0, "Станция", "from", [3, 2])]


def test_transverse_or_parallel_nearby_way_is_not_a_match():
    area = box(0, 0, 20, 2)
    assert not list(metro.matches(LineString([(5, -10), (5, 15)]), area))
    assert not list(metro.matches(LineString([(0, 2.1), (20, 2.1)]), area))
    assert list(metro.matches(LineString([(-5, 1), (35, 1)]), area))[0].length == 20


def test_matches_caps_wide_tpu_threshold_without_allowing_short_crossings():
    plaza = box(0, 0, 20, 20)
    # 1.8 * 2S/P = 18 м: без ограничения (ДТС) проход 10 м отсекается, с порогом 8 м (ОДХ/ТПУ) — засчитывается.
    walk_10m = LineString([(0, 10), (10, 10)])
    walk_5m = LineString([(0, 10), (5, 10)])
    assert not list(metro.matches(walk_10m, plaza))
    assert list(metro.matches(walk_10m, plaza, max_min_length=8.0))[0].length == 10
    assert not list(metro.matches(walk_5m, plaza, max_min_length=8.0))


def test_connect_indoor_vestibules_joins_multi_segment_gate_and_excludes_unrelated_mall():
    entries = {1: ("1", None, None)}
    indoor_fwd = {1: {2: 15.0}, 2: {1: 15.0, 3: 20.0}, 3: {2: 20.0}, 10: {11: 12.0}, 11: {10: 12.0}}
    indoor_rev = {2: {1: 15.0, 3: 20.0}, 1: {2: 15.0}, 3: {2: 20.0}, 11: {10: 12.0}, 10: {11: 12.0}}
    fwd, rev = {3: {4: 5.0}}, {4: {3: 5.0}}
    metro.connect_indoor_vestibules(entries, indoor_fwd, indoor_rev, fwd, rev, max_dist_m=80.0)
    assert fwd[1][2] == 15.0 and fwd[2][3] == 20.0 and rev[3][2] == 20.0
    assert 10 not in fwd and 11 not in fwd


def test_origins_deduplicates_exact_duplicate_door_coordinates():
    doors = [geo.Point(5.0, 1.0), geo.Point(5.0, 1.0), geo.Point(15.0, 1.0)]
    coords = {1: (0.0, 0.0), 2: (20.0, 0.0)}
    ground = {(1, 2)}
    fwd, rev = {1: {2: 20.0}, 2: {1: 20.0}}, {2: {1: 20.0}, 1: {2: 20.0}}
    on_foot = {(1, 2)}
    empty_tree = geo.STRtree([])
    starts, registered = metro.origins(
        doors, set(), coords, ground, (empty_tree, empty_tree), box(-10, -10, 30, 10),
        fwd, rev, on_foot,
    )
    assert registered == 2 and len(starts) == 2


def test_serialize_splits_overlapping_branches_into_disjoint_segments():
    coords = {1: (400000.0, 6180000.0), 2: (400100.0, 6180000.0)}
    entries = {10: ("1", None, None), 20: ("2", None, None)}
    groups = {
        ("Станция", "to", 10): {
            "origins": {1, 2},
            "parts": {LineString([(400000.0, 6180000.0), (400080.0, 6180000.0)])},
            "witness": (1, 2),
        },
        ("Станция", "from", 20): {
            "origins": {2, 3},
            "parts": {LineString([(400020.0, 6180000.0), (400100.0, 6180000.0)])},
            "witness": (1, 2),
        },
    }
    feat, merged = metro.serialize(
        123, groups, coords, entries,
        prefix="metro-dts-odh-", id_field="sidewalkId",
        extra={"objectType": "Примыкающий к ПЧ", "address": "Тест"},
    )
    p = feat["properties"]
    assert abs(merged.length - 100.0) < 0.1
    assert abs(p["lengthM"] - 100.0) < 0.1
    assert abs(sum(p["branchLengths"]) - p["lengthM"]) < 0.3
    for link in p["links"]:
        link_len = sum(p["branchLengths"][i] for i in link["lines"])
        assert abs(link_len - 80.0) < 0.3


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
    assert stats["limitM"] == 1000
    assert not stats["unassignedGates"]
    excluded_m = []
    boundaries_m = {}
    for slug in slugs:
        b = metro.read_features(DISTRICTS / "layers" / slug / "boundary.geojson")[0]
        boundaries_m[slug] = metro.clean_polygon(b["geometry"])
        for kind in ("odh", "dp", "sp"):
            excluded_m.extend(metro.clean_polygon(f["geometry"]) for f in metro.read_features(
                DISTRICTS / "layers" / slug / f"{kind}.geojson"))
    excluded_tree_m = geo.STRtree(excluded_m)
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
        boundary_m = boundaries_m[slug].buffer(0.15)
        geo.prepare(boundary_m)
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
            geom_ll = shape(feature["geometry"])
            assert area.buffer(0.0000002).covers(geom_ll)
            geom_m = geo.union_all(list(metro.project(feature["geometry"]).geoms))
            assert boundary_m.covers(geom_m)
            for idx in excluded_tree_m.query(geom_m, predicate="intersects"):
                assert geom_m.intersection(excluded_m[idx]).length <= 0.5
            lines = feature["geometry"]["coordinates"]
            assert lines and all(len(set(map(tuple, line))) >= 2 for line in lines)
            for raw_line in lines:
                branch_m = LineString([metro.TO_M(*xy) for xy in raw_line])
                assert branch_m.is_simple and not branch_m.is_ring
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


def test_clean_polygon_recovers_self_intersecting_bowtie():
    bowtie = {"type": "Polygon", "coordinates": [[
        [37.5000, 55.8000], [37.5010, 55.8010],
        [37.5010, 55.8000], [37.5000, 55.8010],
        [37.5000, 55.8000],
    ]]}
    cleaned = metro.clean_polygon(bowtie)
    assert cleaned.is_valid and cleaned.area > 0


def test_odh_sidewalks_exclude_yard_sidewalks_and_satisfy_spatial_rules():
    stats = load(ODH_OUT / "summary.json")
    slugs = {p.parent.name for p in (DISTRICTS / "layers").glob("*/boundary.geojson")}
    assert {p.stem for p in ODH_OUT.glob("*.geojson")} == slugs == set(stats["districts"])
    assert stats["inputPaths"] == 15282 and stats["inputEntrances"] == 10035
    assert stats["limitM"] == 1000
    assert not stats["unassignedGates"]
    assert stats["districts"]["molzhaninovskiy"]["count"] == 0
    assert stats["uniqueOdhIds"] > 0 and stats["totalLengthM"] > 0

    # Загружаем все контуры ОДХ, площадки ДП/СП и границы районов для строгой пространственной проверки.
    odh_by_id = {}
    odh_polys_ll = []
    dpsp_m = []
    boundaries_ll = {}
    for slug in slugs:
        b = metro.read_features(DISTRICTS / "layers" / slug / "boundary.geojson")[0]
        boundaries_ll[slug] = shape(b["geometry"]).buffer(0)
        for kind in ("dp", "sp"):
            dpsp_m.extend(metro.clean_polygon(f["geometry"]) for f in metro.read_features(
                DISTRICTS / "layers" / slug / f"{kind}.geojson"))
        for f in metro.read_features(DISTRICTS / "layers" / slug / "odh.geojson"):
            oid = str(f["properties"]["id"])
            poly_ll = shape(f["geometry"]).buffer(0)
            odh_by_id[oid] = metro.clean_polygon(f["geometry"])
            odh_polys_ll.append(poly_ll)
    odh_tree_ll = geo.STRtree(odh_polys_ll)
    dpsp_tree_m = geo.STRtree(dpsp_m)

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
            # 3. В пределах полигонов ОДХ и вне площадок ДП/СП.
            odh_idx = odh_tree_ll.query(geom_ll, predicate="intersects")
            assert len(odh_idx) > 0
            assert geo.union_all([odh_polys_ll[i] for i in odh_idx]).buffer(0.0000005).covers(geom_ll)
            for idx in dpsp_tree_m.query(geom_m, predicate="intersects"):
                assert geom_m.intersection(dpsp_m[idx]).length <= 0.5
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
            for raw_line in lines:
                branch_m = LineString([metro.TO_M(*xy) for xy in raw_line])
                assert branch_m.is_simple and not branch_m.is_ring
            assert len(p["branchLengths"]) == len(lines)
            assert geom_m.length >= 4.0 and abs(p["lengthM"] - geom_m.length) < 0.5
            assert abs(sum(p["branchLengths"]) - p["lengthM"]) <= 0.2 * len(p["branchLengths"]) + 0.5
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
    # В пределах 1 000 м есть маршруты через границу Головинского района.
    assert ("golovinskiy", "Водный стадион") in cross_district


def test_park_paths_satisfy_spatial_and_routing_rules():
    stats = load(PARKS_OUT / "summary.json")
    slugs = {p.parent.name for p in (DISTRICTS / "layers").glob("*/boundary.geojson")}
    assert {p.stem for p in PARKS_OUT.glob("*.geojson")} == slugs == set(stats["districts"])
    assert stats["inputPaths"] == 5067 and stats["inputEntrances"] == 10035
    assert stats["limitM"] == 1000
    assert not stats["unassignedGates"]
    assert stats["districts"]["molzhaninovskiy"]["count"] == 0
    assert stats["totalLengthM"] > 0

    excluded_m = []
    boundaries_m = {}
    for slug in slugs:
        b = metro.read_features(DISTRICTS / "layers" / slug / "boundary.geojson")[0]
        boundaries_m[slug] = metro.clean_polygon(b["geometry"])
        for kind in ("odh", "dp", "sp"):
            excluded_m.extend(metro.clean_polygon(f["geometry"]) for f in metro.read_features(
                DISTRICTS / "layers" / slug / f"{kind}.geojson"))
    excluded_tree_m = geo.STRtree(excluded_m)

    gates = {(name, g["id"]): g for name, row in stats["stations"].items() for g in row["gates"]}
    seen = set()
    for slug in sorted(slugs):
        fc = load(PARKS_OUT / (slug + ".geojson"))
        assert fc["limitM"] == stats["limitM"]
        expected = stats["districts"][slug]
        assert fc["district"] == expected["district"]
        assert len(fc["features"]) == expected["count"]
        paths_reg = {str(f["properties"]["id"]): f for f in metro.read_features(
            DISTRICTS / "layers" / slug / "paths.geojson")}
        sw_reg = {str(f["properties"]["id"]): f for f in metro.read_features(
            DISTRICTS / "layers" / slug / "sidewalks.geojson")}
        boundary_m = boundaries_m[slug].buffer(0.15)
        geo.prepare(boundary_m)

        for feature in fc["features"]:
            p = feature["properties"]
            pid = p["pathId"]
            assert pid not in seen and p["origins"] > 0
            seen.add(pid)
            assert p["sourceLayer"] in ("paths", "sidewalks")
            source = (paths_reg if p["sourceLayer"] == "paths" else sw_reg)[pid]
            sp = source["properties"]
            assert sp["source"] == "dts"
            assert sp["parent_type_id"] == 40
            assert sp["object_type_name"] in ("Пешеходная дорожка", "Тротуар")
            assert sp["district"] == fc["district"]
            assert p["objectType"] == sp["object_type_name"]

            geom_ll = shape(feature["geometry"])
            geom_m = geo.union_all(list(metro.project(feature["geometry"]).geoms))
            area = shape(source["geometry"]).buffer(0)
            assert area.buffer(0.0000002).covers(geom_ll)
            assert boundary_m.covers(geom_m)
            for idx in excluded_tree_m.query(geom_m, predicate="intersects"):
                assert geom_m.intersection(excluded_m[idx]).length <= 0.5

            lines = feature["geometry"]["coordinates"]
            assert lines and all(len(set(map(tuple, line))) >= 2 for line in lines)
            for raw_line in lines:
                branch_m = LineString([metro.TO_M(*xy) for xy in raw_line])
                assert branch_m.is_simple and not branch_m.is_ring
            assert len(p["branchLengths"]) == len(lines)
            assert geom_m.length >= 4.0 and abs(p["lengthM"] - geom_m.length) < 0.5
            assert abs(sum(p["branchLengths"]) - p["lengthM"]) <= 0.2 * len(p["branchLengths"]) + 0.5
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
