"""Рассчитать подходы ДТС и тротуаров ОДХ к метро по публичным данным районов и локальному PBF OSM."""
import argparse
import hashlib
import heapq
import json
import math
from collections import defaultdict
from itertools import pairwise
from pathlib import Path

import shapely as geo
from pyproj import Transformer
from shapely.geometry import LineString, Point, mapping, shape

ROOT = Path(__file__).resolve().parents[3]
LAYERS = ROOT / "districts" / "layers"
METRO = "Московский метрополитен"
WALK = {"footway", "path", "steps", "pedestrian", "living_street", "residential", "service",
        "unclassified", "track"}
FOOT = {"yes", "designated", "permissive", "official"}
ODH_SIDEWALK_TYPES = {
    "Примыкающий к ПЧ",
    "Не примыкающий к ПЧ",
    "Примыкающий к ПЧ.ТПУ",
    "Не примыкающий к ПЧ.ТПУ",
}
TO_M = Transformer.from_crs(4326, 32637, always_xy=True).transform
TO_LL = Transformer.from_crs(32637, 4326, always_xy=True).transform
SNAP_M = 15


def project(geometry):
    return geo.transform(shape(geometry), TO_M, interleaved=False)


def clean_polygon(geometry):
    poly = project(geometry)
    if not poly.is_valid:
        valid = geo.make_valid(poly)
        parts = [p for p in geo.get_parts(valid) if p.geom_type in ("Polygon", "MultiPolygon") and not p.is_empty]
        poly = geo.union_all(parts) if parts else poly.buffer(0)
    return poly


def read_features(path):
    data = json.loads(path.read_text(encoding="utf-8"))
    if data["type"] != "FeatureCollection" or not isinstance(data["features"], list):
        raise ValueError(f"Некорректный GeoJSON {path}")
    return data["features"]


def source_data():
    districts, paths, doors = {}, {}, []
    for path in sorted(LAYERS.glob("*/boundary.geojson")):
        folder = path.parent
        boundary, = read_features(path)
        district = boundary["properties"]["district"]
        districts[folder.name] = (district, project(boundary["geometry"]))
        for f in read_features(folder / "paths.geojson"):
            p = f["properties"]
            if p["object_type_name"] != "Пешеходная дорожка" or p["parent_type_id"] != 38:
                continue
            if p["district"] != district or p["id"] in paths or p["source"] != "dts":
                raise ValueError(f"Проверьте принадлежность {p['id']}")
            polygon = clean_polygon(f["geometry"])
            if polygon.is_empty:
                raise ValueError(f"Пустой контур {p['id']}")
            paths[p["id"]] = (folder.name, polygon)
        for f in read_features(folder / "entrances.geojson"):
            doors.append(project(f["geometry"]))
    if len(districts) != 16 or not doors or not paths:
        raise ValueError("Неполный комплект районов, дорожек или подъездов")
    return districts, paths, doors


def source_sidewalks(districts):
    """Загрузить пешеходные тротуары ОДХ (type_id=14, parent_type_id=1, source=sidewalk) из 16 районов."""
    sidewalks = {}
    for slug, (district, _) in districts.items():
        for f in read_features(LAYERS / slug / "sidewalks.geojson"):
            p = f["properties"]
            if (p.get("source") != "sidewalk" or p.get("type_id") != 14 or p.get("parent_type_id") != 1
                    or p.get("object_type_name") not in ODH_SIDEWALK_TYPES):
                continue
            if p["district"] != district or p["id"] in sidewalks:
                raise ValueError(f"Проверьте принадлежность тротуара ОДХ {p['id']}")
            polygon = clean_polygon(f["geometry"])
            if polygon.is_empty:
                raise ValueError(f"Пустой контур тротуара ОДХ {p['id']}")
            meta = {
                "objectType": p.get("object_type_name") or "",
                "address": p.get("parent_object_name") or "",
            }
            sidewalks[p["id"]] = (slug, polygon, meta)
    if not sidewalks:
        raise ValueError("Не найдены исходные тротуары ОДХ")
    return sidewalks


def odh_polygons(districts):
    """Загрузить все полигоны ОДХ (16 районов), чтобы дороги на границах районов не теряли контур."""
    items = []
    for slug in districts:
        for f in read_features(LAYERS / slug / "odh.geojson"):
            poly = clean_polygon(f["geometry"])
            if not poly.is_empty:
                items.append((slug, str(f["properties"]["id"]), poly))
    if not items:
        raise ValueError("Не найдены полигоны ОДХ")
    return items


def masked_odh_sidewalks(sidewalks, districts, odh_items):
    """Ограничить каждый тротуар ОДХ тремя условиями: сам тротуар, район, контур ОДХ (без ДП/СП)."""
    odh_tree = geo.STRtree([poly for _, _, poly in odh_items])
    dpsp = []
    for slug in districts:
        for kind in ("dp", "sp"):
            dpsp.extend(clean_polygon(f["geometry"])
                        for f in read_features(LAYERS / slug / f"{kind}.geojson"))
    dpsp_tree = geo.STRtree(dpsp)
    selected = {}
    outside_odh = []
    partial_odh = {}
    for key, (slug, poly, meta) in sidewalks.items():
        area = poly.intersection(districts[slug][1])
        oidx = odh_tree.query(area, predicate="intersects")
        odh_overlap = area.intersection(geo.union_all(odh_tree.geometries[oidx])) if len(oidx) else None
        if odh_overlap is None or odh_overlap.area <= 0:
            outside_odh.append({"district": districts[slug][0], "sidewalkId": str(key),
                                "address": meta["address"], "objectType": meta["objectType"]})
            continue
        ratio = odh_overlap.area / area.area if area.area > 0 else 0.0
        if ratio < 0.95:
            partial_odh[key] = round(ratio, 3)
        area = odh_overlap
        didx = dpsp_tree.query(area, predicate="intersects")
        if len(didx):
            area = area.difference(geo.union_all(dpsp_tree.geometries[didx]))
        if area.area > 0:
            selected[key] = area
    return selected, odh_tree, outside_odh, partial_odh


def match_odh_id(geom_m, odh_items, odh_tree):
    """Установить ID связанного ОДХ по пересечению выделенного участка в EPSG:32637.

    Если однозначно доминирует один полигон ОДХ (>=90% длины и ни один другой не покрывает >=50%),
    возвращает его ID. При двусмысленном перекрытии или стыке контуров ОДХ возвращает (None, [кандидаты]).
    """
    length = geom_m.length
    if length <= 0:
        return None, []
    hits = []
    parts = []
    for idx in odh_tree.query(geom_m, predicate="intersects"):
        _, oid, poly = odh_items[idx]
        cov = geom_m.intersection(poly.buffer(0.05)).length / length
        if cov >= 0.5:
            hits.append((cov, oid))
        if cov > 0.05:
            parts.append((cov, oid))
    hits.sort(reverse=True)
    if len(hits) == 1 and hits[0][0] >= 0.9:
        return hits[0][1], []
    if len(hits) > 1:
        return None, [oid for _, oid in hits]
    # Участок разбит между стыкующимися контурами ОДХ (нет одного полигона с покрытием >=90%).
    parts.sort(reverse=True)
    return None, [oid for _, oid in parts]


def closed(tags):
    access = tags.get("foot", tags.get("access"))
    return (access not in (None, "destination", *FOOT)
            or tags.get("locked") == "yes"
            or tags.get("barrier") in {"wall", "fence", "retaining_wall", "block", "hedge"}
            or tags.get("construction") not in (None, "no"))


def walkable(tags, at_gate=False):
    kind = tags.get("highway")
    return (kind in WALK or (kind == "cycleway" and tags.get("foot") in FOOT)) and not (
        closed(tags) or tags.get("area") == "yes"
        or (tags.get("indoor") == "yes" and not at_gate)
        or tags.get("service") == "drive-through" or tags.get("sidewalk") == "separate"
    )


def surface(tags):
    return (tags.get("layer", "0") == "0" and tags.get("bridge", "no") == "no"
            and tags.get("tunnel", "no") == "no" and tags.get("location") != "underground")


def osm_nodes(pbf, outline, limit):
    import osmium as osm

    entries, stations, blocked, buildings = {}, {}, set(), set()
    nodes = osm.FileProcessor(str(pbf), osm.osm.NODE).with_filter(
        osm.filter.KeyFilter("entrance", "railway", "access", "foot", "barrier", "locked"))
    for n in nodes:
        tags = n.tags
        if closed(tags):
            blocked.add(n.id)
            continue
        if tags.get("network") == METRO:
            if tags.get("railway") == "station" and tags.get("station") == "subway" and tags.get("name"):
                stations[n.id] = tags["name"]
            if tags.get("railway") == "subway_entrance":
                point = Point(*TO_M(n.location.lon, n.location.lat))
                if outline.distance(point) <= limit + SNAP_M:
                    entries[n.id] = (tags.get("ref", ""), tags.get("entrance"), point)
        elif tags.get("entrance") in {"staircase", "yes", "main"} and "railway" not in tags:
            buildings.add(n.id)

    # Связь со станцией устанавливает stop_area, а не ближайший центр станции.
    # За тот же проход собираем way IDs мультиполигонов зданий для фильтрации фасадов.
    stops = defaultdict(dict)
    building_ways = set()
    rels = osm.FileProcessor(str(pbf), osm.osm.RELATION)
    for rel in rels:
        tags = rel.tags
        if tags.get("public_transport") == "stop_area":
            ids = {m.ref for m in rel.members if m.type == "n"}
            for station in ids.intersection(stations):
                for entry in ids.intersection(entries):
                    stops[stations[station]][entry] = entries[entry]
        elif tags.get("type") == "multipolygon" and "building" in tags:
            for m in rel.members:
                if m.type == "w":
                    building_ways.add(m.ref)
    if not stops:
        raise ValueError("В PBF нет входов станций Московского метрополитена")
    return entries, stops, blocked, buildings, building_ways


def network(pbf, outline, limit):
    import osmium as osm

    entries, stops, blocked, buildings, building_ways = osm_nodes(pbf, outline, limit)
    entry_tree = geo.STRtree([entry[2] for entry in entries.values()])
    x0, y0, x1, y1 = geo.transform(outline.buffer(limit + 250), TO_LL, interleaved=False).bounds
    forward, reverse = defaultdict(dict), defaultdict(dict)
    indoor_fwd, indoor_rev = defaultdict(dict), defaultdict(dict)
    coords, ground, on_foot, on_foot_odh, walls, facades = {}, set(), set(), set(), [], []
    ways = osm.FileProcessor(str(pbf)).with_locations().with_filter(
        osm.filter.EntityFilter(osm.osm.WAY))
    for way in ways:
        if len(way.nodes) < 2:
            continue
        is_mp_building = way.id in building_ways
        if not is_mp_building and not any(k in way.tags for k in ("highway", "barrier", "building", "railway")):
            continue
        if not any(n.location.valid() and x0 <= n.lon <= x1 and y0 <= n.lat <= y1 for n in way.nodes):
            continue
        t = dict(way.tags)
        is_building = "building" in t or is_mp_building
        hard_barrier = (
            t.get("barrier") in {"fence", "wall", "retaining_wall", "hedge"}
            or t.get("highway") in {
                "motorway", "trunk", "primary", "secondary", "tertiary",
                "motorway_link", "trunk_link", "primary_link", "secondary_link", "tertiary_link",
            }
            or t.get("railway") in {"rail", "light_rail"}
            or is_building
        )
        if hard_barrier and surface(t):
            points = [TO_M(n.lon, n.lat) for n in way.nodes if n.location.valid()]
            if len(points) > 1:
                (facades if is_building else walls).append(LineString(points))
        indoor = t.get("indoor") == "yes"
        if indoor:
            near_gate = any(n.ref in entries for n in way.nodes) or any(
                n.location.valid() and len(entry_tree.query(Point(*TO_M(n.lon, n.lat)), predicate="dwithin", distance=80))
                for n in way.nodes
            )
            if not walkable(t, near_gate):
                continue
        elif not walkable(t, False):
            continue
        at_ground = surface(t) and not indoor
        one_way = t.get("oneway:foot", t.get("foot:oneway", t.get("oneway") if indoor else None))
        is_crossing = t.get("footway") == "crossing"
        target_fwd = indoor_fwd if indoor else forward
        target_rev = indoor_rev if indoor else reverse
        for a, b in pairwise(way.nodes):
            u, v = a.ref, b.ref
            if u in blocked or v in blocked or not a.location.valid() or not b.location.valid():
                continue
            if u not in coords:
                coords[u] = TO_M(a.lon, a.lat)
            if v not in coords:
                coords[v] = TO_M(b.lon, b.lat)
            length = math.dist(coords[u], coords[v])
            if not length:
                continue
            if one_way != "-1" and t.get("foot:forward") != "no":
                target_fwd[u][v] = target_rev[v][u] = length
            if one_way not in ("yes", "1", "true") and t.get("foot:backward") != "no":
                target_fwd[v][u] = target_rev[u][v] = length
            if at_ground:
                pair = tuple(sorted((u, v)))
                ground.add(pair)
                if t["highway"] in {"footway", "path", "pedestrian", "steps", "cycleway"}:
                    on_foot.add(pair)
                    # Для тротуаров ОДХ исключаем переходы (crossing) и лестницы (steps):
                    # они остаются в графе маршрутизации, но не дают ложной подсветки тротуара.
                    if t["highway"] != "steps" and not is_crossing:
                        on_foot_odh.add(pair)
    # Включаем только те indoor-сегменты вестибюлей/переходов, которые связно достигаются от subway_entrance.
    connect_indoor_vestibules(entries, indoor_fwd, indoor_rev, forward, reverse)
    obstacles = geo.STRtree(walls), geo.STRtree(facades)
    return entries, stops, buildings, forward, reverse, coords, ground, on_foot, on_foot_odh, obstacles


def connect_indoor_vestibules(entries, indoor_fwd, indoor_rev, forward, reverse, max_dist_m=80.0):
    """Присоединить многосегментные indoor=yes вестибюли метро в пределах max_dist_m от входов метро.

    Не добавляет ребра в ground/on_foot/on_foot_odh — только в граф маршрутизации,
    и не включает посторонние indoor-здания, не связанные со входами метро.
    """
    undirected = defaultdict(list)
    for u, nbrs in indoor_fwd.items():
        for v, w in nbrs.items():
            undirected[u].append((v, w))
            undirected[v].append((u, w))
    dist = {n: 0.0 for n in entries if n in undirected}
    queue = [(0.0, n) for n in sorted(dist)]
    while queue:
        d, u = heapq.heappop(queue)
        if d != dist[u]:
            continue
        for v, w in undirected.get(u, ()):
            nd = d + w
            if nd <= max_dist_m and nd < dist.get(v, math.inf):
                dist[v] = nd
                heapq.heappush(queue, (nd, v))
    for u, nbrs in indoor_fwd.items():
        if u not in dist:
            continue
        for v, w in nbrs.items():
            if v in dist:
                forward.setdefault(u, {})[v] = w
                reverse.setdefault(v, {})[u] = w


def origins(doors, buildings, coords, ground, obstacles, outline, forward, reverse, on_foot, on_foot_odh=None):
    """Только короткая привязка подъезда. Метро и пересечения соединяются строго по ID узла."""
    walls, facades = obstacles
    edges = sorted(ground)
    tree = geo.STRtree(geo.linestrings([[coords[a], coords[b]] for a, b in edges]))
    splits = defaultdict(dict)
    starts = []
    seen_doors = set()
    for door in doors:
        # Исключаем точные дубли координат в entrances.geojson, чтобы не удваивать origins.
        coord_key = (round(door.x, 3), round(door.y, 3))
        if coord_key in seen_doors:
            continue
        seen_doors.add(coord_key)
        nearby = tree.query(door, predicate="dwithin", distance=SNAP_M)
        for d, j in sorted((door.distance(tree.geometries[j]), j) for j in nearby):
            edge = tree.geometries[j]
            offset = edge.project(door)
            point = edge.interpolate(offset)
            if d > 0.01:
                line = LineString((door, point))
                if len(walls.query(line, predicate="crosses")):
                    continue
                # Допуск на несовпадение фасада и реестровых координат подъезда.
                if d > 3 and len(facades.query(LineString((line.interpolate(3), point)), predicate="crosses")):
                    continue
            u, v = edges[j]
            if offset < 0.01 or edge.length - offset < 0.01:
                node = u if offset < 0.01 else v
            else:
                node = splits[u, v].setdefault(offset, -len(starts) - 1)
                coords[node] = point.coords[0]
            starts.append((node, d))
            break
    # Делим ребро в проекциях подъездов. Направление движения и длина сохраняются.
    for (u, v), cuts in splits.items():
        chain = [u] + [cuts[x] for x in sorted(cuts)] + [v]
        for a, b, order in [(u, v, chain), (v, u, chain[::-1])]:
            if b not in forward[a]:
                continue
            del forward[a][b], reverse[b][a]
            for i, j in pairwise(order):
                w = math.dist(coords[i], coords[j])
                forward.setdefault(i, {})[j] = w
                reverse.setdefault(j, {})[i] = w
        if (u, v) in on_foot:
            on_foot.remove((u, v))
            on_foot.update(tuple(sorted(pair)) for pair in pairwise(chain))
        if on_foot_odh is not None and (u, v) in on_foot_odh:
            on_foot_odh.remove((u, v))
            on_foot_odh.update(tuple(sorted(pair)) for pair in pairwise(chain))
    registered = len(starts)
    # Дополняем реестр только фактическими входами на графе без близкого дубля.
    registry = geo.STRtree(doors)
    for node in sorted({i for pair in ground for i in pair if i in buildings}):
        p = Point(coords[node])
        if outline.covers(p) and not len(registry.query(p, predicate="dwithin", distance=12)):
            starts.append((node, 0))
    return starts, registered


def routes(graph, gates, limit, terminals=()):
    """Дейкстра сразу от всех дверей одной станции. Для движения к ней граф обратный."""
    distances = dict.fromkeys(gates, 0.0)
    queue = [(0.0, gate) for gate in sorted(gates)]
    parent = {}
    while queue:
        distance, u = heapq.heappop(queue)
        if distance != distances[u]:
            continue
        for v, weight in graph.get(u, {}).items():
            candidate = distance + weight
            if v not in terminals and candidate <= limit and candidate < distances.get(v, math.inf):
                parent[v] = u
                distances[v] = candidate
                heapq.heappush(queue, (candidate, v))
    return distances, parent


def journeys(stops, starts, forward, reverse, limit):
    terminals = {n for gates in stops.values() for n in gates}
    for station, doors in sorted(stops.items()):
        for direction, graph, skip in [("to", reverse, "exit"), ("from", forward, "entrance")]:
            gates = {n for n, (_, kind, _) in doors.items() if kind != skip and graph.get(n)}
            distances, parent = routes(graph, gates, limit, terminals)
            for origin, (start, offset) in enumerate(starts):
                if distances.get(start, math.inf) + offset > limit or start not in parent:
                    continue
                path = [start]
                while path[-1] in parent:
                    path.append(parent[path[-1]])
                yield origin, station, direction, path

def masked_paths(paths, districts):
    """Исключаем ОДХ, парки и площадки только из выделения ДТС, не из транзитного пути."""
    parks = Path(__file__).parent / "dts-preview" / "parks-osm.geojson"
    masks = [clean_polygon(f["geometry"]) for f in read_features(parks)]
    for slug in districts:
        for kind in ("odh", "dp", "sp"):
            masks.extend(clean_polygon(f["geometry"])
                         for f in read_features(LAYERS / slug / f"{kind}.geojson"))
    tree = geo.STRtree(masks)
    selected = {}
    for key, (slug, area) in paths.items():
        area = area.intersection(districts[slug][1])
        indexes = tree.query(area, predicate="intersects")
        if len(indexes):
            area = area.difference(geo.union_all(tree.geometries[indexes]))
        if area.area > 0:
            selected[key] = area
    return selected


def sections(path, coords, on_foot):
    """Наземные пешеходные участки. Проезд или тоннель может соединять их только в маршруте."""
    run = []
    for u, v in pairwise(path):
        if tuple(sorted((u, v))) in on_foot:
            if not run:
                run.append(coords[u])
            run.append(coords[v])
        elif run:
            yield LineString(run)
            run = []
    if run:
        yield LineString(run)


def matches(run, area, *, max_min_length=None):
    # Ширина длинного прямоугольника приблизительно равна 2S/P.
    # Одного поперечного пересечения узкой тропинки недостаточно; для широких
    # тротуаров ОДХ и площадок ТПУ верхний порог ограничивается max_min_length.
    for part in geo.get_parts(area):
        if part.geom_type != "Polygon" or part.length <= 0:
            continue
        min_length = max(4.0, 1.8 * 2 * part.area / part.length)
        if max_min_length is not None:
            min_length = min(max_min_length, min_length)
        for line in geo.get_parts(run.intersection(part)):
            if line.geom_type == "LineString" and line.length >= min_length:
                yield line


def find_paths(areas, trips, coords, on_foot, *, max_min_length=None):
    tree = geo.STRtree(list(areas.values()))
    keys = list(areas)
    found = defaultdict(dict)
    cache = {}
    for origin, name, direction, path in trips:
        path = tuple(path)
        if path not in cache:
            parts = []
            for run in sections(path, coords, on_foot):
                for i in tree.query(run, predicate="intersects"):
                    key = keys[i]
                    for line in matches(run, areas[key], max_min_length=max_min_length):
                        parts.append((key, line))
            cache[path] = parts
        for key, line in cache[path]:
            item = found[key].setdefault((name, direction, path[-1]),
                                         {"origins": set(), "parts": set(), "longest": 0})
            item["origins"].add(origin)
            item["parts"].add(line)
            if line.length > item["longest"]:
                item.update(longest=line.length, witness=path)
    return found


def _middle(edge):
    a, b = edge
    return ((a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5)


def polygon_axis_graph(poly):
    """Построить осевой граф (медиальную ось) строго внутри полигона АСУ ОДС.

    Использует ограниченную триангуляцию Делоне по уплотнённому контуру (шаг 4 м),
    отсекает короткие шумовые отростки в углах, сохраняя основные ветви.
    """
    if poly.geom_type != "Polygon" or poly.is_empty or poly.area <= 0:
        return {}
    dense = geo.segmentize(poly, max_segment_length=4.0)
    try:
        tris = list(geo.constrained_delaunay_triangles(dense).geoms)
    except Exception:
        tris = list(geo.constrained_delaunay_triangles(poly).geoms)
    if not tris:
        return {}
    edges_per_tri = []
    counts = defaultdict(int)
    for tri in tris:
        ring = list(tri.exterior.coords)
        sides = [tuple(sorted((a, b))) for a, b in zip(ring, ring[1:])]
        edges_per_tri.append(sides)
        for side in sides:
            counts[side] += 1
    graph = defaultdict(dict)

    def join(a, b):
        if a != b:
            w = math.dist(a, b)
            if w > 1e-6:
                graph[a][b] = graph[b][a] = w

    for tri, sides in zip(tris, edges_per_tri):
        inner = [_middle(e) for e in sides if counts[e] == 2]
        if len(inner) == 2:
            join(inner[0], inner[1])
        elif len(inner) == 3:
            c = tri.centroid.coords[0]
            if poly.covers(Point(c)):
                for m in inner:
                    join(m, c)
            else:
                join(inner[0], inner[1])
                join(inner[1], inner[2])
        elif len(inner) == 1:
            outer = sorted((e for e in sides if counts[e] == 1), key=lambda e: math.dist(*e))
            join(inner[0], _middle(outer[0]))
    if not graph:
        return {}

    width = 2.0 * poly.area / max(poly.length, 1e-6)
    prune_limit = max(2.5, min(6.0, 1.2 * width))
    changed = True
    while changed:
        changed = False
        for leaf in list(graph):
            if len(graph.get(leaf, {})) != 1:
                continue
            prev, cur, branch, length = None, leaf, [], 0.0
            while True:
                ahead = [v for v in graph[cur] if v != prev]
                if len(ahead) != 1:
                    break
                nxt = ahead[0]
                length += graph[cur][nxt]
                branch.append(cur)
                prev, cur = cur, nxt
            if len(graph.get(cur, {})) >= 3 and length < prune_limit:
                del graph[cur][prev]
                for v in branch:
                    graph.pop(v, None)
                changed = True
    return graph


def _dir_angle_diff(seg_a, seg_b):
    ax, ay = seg_a[1][0] - seg_a[0][0], seg_a[1][1] - seg_a[0][1]
    bx, by = seg_b[1][0] - seg_b[0][0], seg_b[1][1] - seg_b[0][1]
    la, lb = math.hypot(ax, ay), math.hypot(bx, by)
    if la < 1e-9 or lb < 1e-9:
        return 0.0
    cos_t = abs((ax * bx + ay * by) / (la * lb))
    return math.degrees(math.acos(min(1.0, max(0.0, cos_t))))


def smooth_line_in_polygon(line, area, iterations=3, simplify_tol=0.45):
    """Сгладить пилообразность триангуляции, сохраняя концы и строгое попадание в area."""
    coords = list(line.coords)
    if len(coords) <= 2 or area is None:
        return line
    cur = coords
    for _ in range(iterations):
        nxt = [cur[0]]
        for i in range(1, len(cur) - 1):
            px, py = cur[i - 1]
            cx, cy = cur[i]
            nx, ny = cur[i + 1]
            cand = (0.25 * px + 0.5 * cx + 0.25 * nx, 0.25 * py + 0.5 * cy + 0.25 * ny)
            nxt.append(cand)
        nxt.append(cur[-1])
        cand_line = LineString(nxt)
        if cand_line.is_simple and area.covers(cand_line):
            cur = nxt
        else:
            break
    smoothed = LineString(cur)
    simplified = smoothed.simplify(simplify_tol, preserve_topology=True)
    if len(set(simplified.coords)) >= 2 and simplified.is_simple and area.covers(simplified):
        return simplified
    if len(set(smoothed.coords)) >= 2 and smoothed.is_simple and area.covers(smoothed):
        return smoothed
    return line


def align_link_to_polygon(area, raw_parts, witness_route_m, axis_cache):
    """Привязать совпавшие OSM-отрезки к чистой осевой линии полигона АСУ ОДС.

    Убирает смещение OSM на газон, разрывы при выходе OSM за край узкой дорожки
    и короткие висящие обрубки на перекрёстках.
    """
    result = []
    for part_idx, part in enumerate(geo.get_parts(area)):
        if part.geom_type != "Polygon" or part.is_empty or part.area <= 0:
            continue
        matched_here = [p for p in raw_parts if p.intersects(part.buffer(0.05))]
        if not matched_here:
            continue
        width = 2.0 * part.area / max(part.length, 1e-6)
        if width > 12.0:
            merged_raw = geo.line_merge(geo.union_all(matched_here))
            for ln in geo.get_parts(merged_raw):
                if ln.geom_type == "LineString" and ln.length >= 4.0:
                    result.append(ln)
            continue
        if part_idx not in axis_cache:
            axis_cache[part_idx] = polygon_axis_graph(part)
        graph = axis_cache[part_idx]
        if not graph:
            merged_raw = geo.line_merge(geo.union_all(matched_here))
            for ln in geo.get_parts(merged_raw):
                if ln.geom_type == "LineString" and ln.length >= 4.0:
                    result.append(ln)
            continue

        ref_geoms = list(matched_here)
        if witness_route_m is not None:
            near_witness = witness_route_m.intersection(part.buffer(max(3.5, width)))
            for g in geo.get_parts(near_witness):
                if g.geom_type == "LineString" and g.length > 0.5:
                    ref_geoms.append(g)
        ref_union = geo.union_all(ref_geoms)
        route_segs = []
        for g in geo.get_parts(ref_union):
            if g.geom_type == "LineString":
                for a, b in pairwise(g.coords):
                    if math.dist(a, b) > 0.05:
                        route_segs.append((LineString((a, b)), (a, b)))
        if not route_segs:
            continue
        seg_tree = geo.STRtree([s[0] for s in route_segs])
        max_dist = max(2.8, 0.65 * width + 2.0)

        active_edges = set()
        for u, nbrs in graph.items():
            for v in nbrs:
                if u >= v:
                    continue
                mid = Point((u[0] + v[0]) * 0.5, (u[1] + v[1]) * 0.5)
                near_idx = seg_tree.query(mid, predicate="dwithin", distance=max_dist)
                if not len(near_idx):
                    continue
                best_d, best_pair = math.inf, None
                for idx in near_idx:
                    d = mid.distance(route_segs[idx][0])
                    if d < best_d:
                        best_d, best_pair = d, route_segs[idx][1]
                if best_pair is not None:
                    angle = _dir_angle_diff((u, v), best_pair)
                    if angle <= 58.0 or best_d <= max(0.8, 0.35 * width):
                        active_edges.add((u, v))
        if not active_edges:
            merged_raw = geo.line_merge(geo.union_all(matched_here))
            for ln in geo.get_parts(merged_raw):
                if ln.geom_type == "LineString" and ln.length >= 4.0:
                    result.append(ln)
            continue

        # Соединяем короткие разрывы (<= 10 м) вдоль осевого графа одного полигона.
        active_nodes = {n for e in active_edges for n in e}
        adj = defaultdict(set)
        for u, v in active_edges:
            adj[u].add(v)
            adj[v].add(u)
        comp_id = {}
        cid = 0
        for node in active_nodes:
            if node in comp_id:
                continue
            stack = [node]
            comp_id[node] = cid
            while stack:
                x = stack.pop()
                for y in adj[x]:
                    if y not in comp_id:
                        comp_id[y] = cid
                        stack.append(y)
            cid += 1
        if cid > 1:
            for src in sorted(active_nodes):
                dists = {src: 0.0}
                parent = {}
                q = [(0.0, src)]
                while q:
                    d, u = heapq.heappop(q)
                    if d != dists[u] or d > 10.0:
                        continue
                    if u != src and u in comp_id and comp_id[u] != comp_id[src]:
                        cur = u
                        while cur in parent:
                            p = parent[cur]
                            active_edges.add(tuple(sorted((p, cur))))
                            cur = p
                        break
                    for v, w in graph[u].items():
                        nd = d + w
                        if nd <= 10.0 and nd < dists.get(v, math.inf):
                            dists[v] = nd
                            parent[v] = u
                            heapq.heappush(q, (nd, v))

        # Срезаем короткие висящие Т-обрубки на развилках (< max(4.5, 1.8*width)).
        sub_adj = defaultdict(dict)
        for u, v in active_edges:
            w = math.dist(u, v)
            sub_adj[u][v] = sub_adj[v][u] = w
        stub_limit = max(4.5, min(7.5, 1.8 * width))
        changed = True
        while changed:
            changed = False
            for leaf in list(sub_adj):
                if len(sub_adj.get(leaf, {})) != 1:
                    continue
                prev, cur, branch, length = None, leaf, [], 0.0
                while True:
                    ahead = [v for v in sub_adj[cur] if v != prev]
                    if len(ahead) != 1:
                        break
                    nxt = ahead[0]
                    length += sub_adj[cur][nxt]
                    branch.append(cur)
                    prev, cur = cur, nxt
                if len(sub_adj.get(cur, {})) >= 3 and length < stub_limit:
                    del sub_adj[cur][prev]
                    for v in branch:
                        sub_adj.pop(v, None)
                    changed = True

        edge_lines = [LineString((u, v)) for u, nbrs in sub_adj.items() for v in nbrs if u < v]
        if not edge_lines:
            continue
        merged = geo.line_merge(geo.union_all(edge_lines))
        kept = [ln for ln in geo.get_parts(merged) if ln.geom_type == "LineString" and ln.length >= 4.0]
        if kept:
            result.extend(kept)
        else:
            merged_raw = geo.line_merge(geo.union_all(matched_here))
            for ln in geo.get_parts(merged_raw):
                if ln.geom_type == "LineString" and ln.length >= 4.0:
                    result.append(ln)
    return result


def to_wgs(line):
    return [[round(x, 7), round(y, 7)] for x, y in geo.transform(
        line, TO_LL, interleaved=False).coords]


def serialize(key, groups, coords, entries, *, prefix="metro-dts-", id_field="pathId", extra=None, area=None):
    # Разбиваем все совпавшие участки на непересекающиеся атомарные отрезки и склеиваем
    # обратно отрезки с одинаковым набором связок, чтобы sum(branchLengths) == lengthM
    # выполнялось и целиком, и при любом фильтре по станции/направлению.
    sorted_items = sorted(groups.items())
    axis_cache = {}
    link_unions = []
    link_buffers = []
    all_parts = []
    origins = set()
    for _, item in sorted_items:
        origins.update(item["origins"])
        parts_sorted = sorted(item["parts"], key=lambda line: line.wkb)
        if area is not None:
            witness = LineString([coords[n] for n in item["witness"]])
            aligned = align_link_to_polygon(area, parts_sorted, witness, axis_cache)
            if aligned:
                parts_sorted = aligned
        u = geo.union_all(parts_sorted)
        link_unions.append(u)
        link_buffers.append(u.buffer(0.05))
        all_parts.extend(parts_sorted)

    global_noded = geo.union_all(all_parts) if all_parts else None
    atomic = [g for g in geo.get_parts(global_noded) if g.geom_type == "LineString" and g.length > 0.01] if global_noded is not None else []
    by_membership = defaultdict(list)
    for seg in atomic:
        # Делим на элементарные рёбра, чтобы каждый отрезок целиком принадлежал подмножеству связок.
        for a, b in pairwise(seg.coords):
            edge = LineString((a, b))
            if edge.length <= 0.01:
                continue
            members = tuple(
                idx for idx, buf in enumerate(link_buffers)
                if edge.intersection(buf).length >= edge.length * 0.95
            )
            if members:
                by_membership[members].append(edge)

    branches, branch_lengths, geom_parts = [], [], []
    link_lines = [[] for _ in sorted_items]
    for members, segs in sorted(by_membership.items()):
        merged_group = geo.line_merge(geo.union_all(segs))
        for raw_line in geo.get_parts(merged_group):
            if raw_line.geom_type != "LineString" or len(set(raw_line.coords)) < 2:
                continue
            pieces = [raw_line] if raw_line.is_simple else [
                g for g in geo.get_parts(geo.line_merge(geo.union_all([raw_line])))
                if g.geom_type == "LineString" and len(set(g.coords)) >= 2
            ]
            for line in pieces:
                if area is not None:
                    line = smooth_line_in_polygon(line, area)
                branch_idx = len(branches)
                branches.append(to_wgs(line))
                branch_lengths.append(round(line.length, 1))
                geom_parts.append(line)
                for idx in members:
                    link_lines[idx].append(branch_idx)

    evidence = []
    for idx, ((name, direction, gate), item) in enumerate(sorted_items):
        witness = LineString([coords[n] for n in item["witness"]])
        evidence.append(dict(station=name, direction=direction, gate=gate, number=entries[gate][0],
                             origins=len(item["origins"]), lines=link_lines[idx],
                             route=to_wgs(witness)))
    merged = geo.union_all(geom_parts) if geom_parts else None
    props = {id_field: str(key), "origins": len(origins), "links": evidence}
    if extra:
        props.update(extra)
        props["lengthM"] = round(merged.length, 1) if merged is not None else 0.0
        props["branchLengths"] = branch_lengths
    return {"type": "Feature", "id": f"{prefix}{key}",
            "geometry": {"type": "MultiLineString", "coordinates": branches},
            "properties": props}, merged


def save_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
                    + "\n", encoding="utf-8", newline="\n")


def write_dataset(destination, districts, grouped, found, stops, entries, fwd, rev, used, meta, common_stats,
                  input_count, extra_stats=None):
    doors_used = {gate for values in found.values() for _, _, gate in values}
    stats = dict(**meta, **common_stats, inputPaths=input_count, total=len(found), districts={}, stations={})
    if extra_stats:
        stats.update(extra_stats)
    destination.mkdir(exist_ok=True, parents=True)
    for slug, (district, _) in districts.items():
        features = grouped[slug]
        data = dict(type="FeatureCollection", district=district, features=features, **meta)
        save_json(destination / (slug + ".geojson"), data)
        stats["districts"][slug] = dict(district=district, count=len(features))
        print(district, len(features))
    for station, gates in sorted(stops.items()):
        count = sum(any(name == station for name, _, _ in values) for values in found.values())
        stats["stations"][station] = dict(paths=count, gates=[
            dict(id=n, number=gate[0], kind=gate[1], coordinates=list(TO_LL(*gate[2].coords[0])),
                 connected=bool(fwd.get(n) or rev.get(n)), routed=n in used, matched=n in doors_used)
            for n, gate in sorted(gates.items())])
    stats["unassignedGates"] = sorted(set(entries).difference(*stops.values()))
    save_json(destination / "summary.json", stats)
    print(f"Итого {len(found)}, узлов входа/выхода {len(doors_used)}")


def build(pbf, limit, destination, odh_destination=None, kind="all"):
    import osmium as osm

    districts, paths, doors = source_data()
    outline = geo.union_all([a[1] for a in districts.values()])
    geo.prepare(outline)
    entries, stops, buildings, fwd, rev, coords, ground, walk, walk_odh, obstacles = network(pbf, outline, limit)
    starts, registered = origins(doors, buildings, coords, ground, obstacles, outline, fwd, rev, walk, walk_odh)
    trips = list(journeys(stops, starts, fwd, rev, limit))
    used = {path[-1] for _, _, _, path in trips}
    print(f"Привязано подъездов {registered}/{len(doors)}, дополнительных входов {len(starts)-registered}, "
          f"маршрутов {len(trips)}, входов метро в маршрутах {len(used)}")

    header = osm.io.Reader(str(pbf)).header()
    meta = dict(limitM=limit, osmTimestamp=header.get("osmosis_replication_timestamp"),
                attribution="© OpenStreetMap contributors · ODbL", license="https://www.openstreetmap.org/copyright")
    common_stats = dict(pbfSha256=hashlib.sha256(pbf.read_bytes()).hexdigest(),
                        inputEntrances=len(doors), matchedEntrances=registered,
                        extraEntrances=len(starts) - registered,
                        routedOrigins=len({t[0] for t in trips}), journeys=len(trips))

    if kind in ("all", "dts"):
        print("--- Расчёт ДТС ---")
        areas = masked_paths(paths, districts)
        found = find_paths(areas, trips, coords, walk)
        if not found:
            raise ValueError("Нет подтверждённых подходов ДТС. Проверьте географию и полноту PBF")
        grouped = defaultdict(list)
        for key, values in sorted(found.items()):
            feature, _ = serialize(key, values, coords, entries, area=areas[key])
            grouped[paths[key][0]].append(feature)
        write_dataset(destination, districts, grouped, found, stops, entries, fwd, rev, used,
                      meta, common_stats, len(paths))

    if kind in ("all", "odh"):
        print("--- Расчёт тротуаров ОДХ ---")
        odh_dest = odh_destination or (ROOT / "districts" / "metro-odh")
        sidewalks = source_sidewalks(districts)
        odh_items = odh_polygons(districts)
        areas, odh_tree, outside_odh, partial_odh = masked_odh_sidewalks(sidewalks, districts, odh_items)
        # Для широких тротуаров ОДХ и площадок ТПУ ограничиваем порог ширины 8 м,
        # сохраняя отсечение коротких поперечных пересечений (<4 м и узких <1.8*2S/P).
        found = find_paths(areas, trips, coords, walk_odh, max_min_length=8.0)
        if not found:
            raise ValueError("Нет подтверждённых подходов тротуаров ОДХ. Проверьте географию и полноту PBF")
        grouped = defaultdict(list)
        unique_odh_ids = set()
        total_length_m = 0.0
        ambiguous_odh = []
        partial_selected = []
        for key, values in sorted(found.items()):
            slug, _, sw_meta = sidewalks[key]
            feature, geom_m = serialize(
                key, values, coords, entries,
                prefix="metro-dts-odh-", id_field="sidewalkId",
                extra={"objectType": sw_meta["objectType"], "address": sw_meta["address"]},
                area=areas[key],
            )
            odh_id, candidates = match_odh_id(geom_m, odh_items, odh_tree)
            if odh_id is not None:
                feature["properties"]["odhId"] = odh_id
                unique_odh_ids.add(odh_id)
            else:
                ambiguous_odh.append({
                    "district": districts[slug][0], "sidewalkId": str(key),
                    "address": sw_meta["address"], "odhCandidates": candidates,
                })
            if key in partial_odh:
                partial_selected.append({
                    "district": districts[slug][0], "sidewalkId": str(key),
                    "address": sw_meta["address"], "odhAreaRatio": partial_odh[key],
                })
            total_length_m += geom_m.length
            grouped[slug].append(feature)
        extra_stats = {
            "uniqueOdhIds": len(unique_odh_ids),
            "totalLengthM": round(total_length_m, 1),
            "disputed": {
                "outsideOdhCount": len(outside_odh),
                "outsideOdh": outside_odh,
                "ambiguousOdhCount": len(ambiguous_odh),
                "ambiguousOdh": ambiguous_odh,
                "partialOdhSelectedCount": len(partial_selected),
                "partialOdhSelected": partial_selected,
            },
        }
        write_dataset(odh_dest, districts, grouped, found, stops, entries, fwd, rev, used,
                      meta, common_stats, len(sidewalks), extra_stats=extra_stats)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("pbf", type=Path)
    cli.add_argument("--limit", type=int, default=1000, help="Максимальный путь от подъезда до метро в метрах")
    cli.add_argument("--out", type=Path, default=ROOT / "districts" / "metro-dts")
    cli.add_argument("--odh-out", type=Path, default=ROOT / "districts" / "metro-odh")
    cli.add_argument("--kind", choices=("all", "dts", "odh"), default="all")
    args = cli.parse_args()
    if args.limit <= 0:
        cli.error("--limit должен быть положительным")
    build(args.pbf, args.limit, args.out, args.odh_out, args.kind)
